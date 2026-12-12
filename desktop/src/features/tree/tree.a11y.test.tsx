// 트리 접근성(AX-01·03·04~06) + 삭제 확인의 "개수 불명" 표시(F-4/EC-15)
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'

import { Workspace } from '../../app/Workspace'
import { TooltipProvider } from '../../components/ui/tooltip'
import type { TauriApi } from '../../lib/tauri'
import { worktreeId } from '@minmo/core'
import { useHostsStore } from '../../store/hosts'
import { LOCAL_OWNER, useReposStore } from '../../store/repos'
import { useSessionStore } from '../../store/session'
import { useSettingsPageStore } from '../../store/settingsPage'
import { useSetupStore } from '../../store/setup'
import { useUiStore } from '../../store/ui'
import { createFakeApi, createFakeGitHub, createFakeTauri, fail, ok } from '../../test/fakes'
import { makeDeps, renderWithDeps } from '../../test/render'
import { fileDrafts } from '../files/fileDrafts'
import { WorktreeProvider } from '../issue/useWorktree'
import { IssueRow } from './IssueRow'
import { registerLocalRepo } from './localRepos'
import type { TreeIssue } from './useTree'

const ORG = { login: 'my-org', kind: 'org' as const, avatarUrl: null }
const REPO = { owner: 'my-org', name: 'widgets', defaultBranch: 'main' }
const SCOPE_EMPTY = {
  branchTemplate: null,
  etcBranchName: null,
  worktreePath: null,
  mainClonePath: null,
  postCreateScript: null,
  sparsePaths: null,
  postCreateScriptPosix: null,
  ignoredCopyExclude: null,
  updatedAt: null,
}
const GLOBAL = {
  branchTemplate: 'issue/{number}-{slug}',
  etcBranchName: 'etc',
  worktreePath: '~/minmo-workspaces/{owner}/{repo}/{branch}',
  mainClonePath: '~/minmo-workspaces/{owner}/{repo}/_main',
  postCreateScript: '',
  sparsePaths: '',
  postCreateScriptPosix: '',
  ignoredCopyExclude: 'node_modules',
  updatedAt: '2026-11-09T00:00:00.000Z',
}

beforeEach(() => {
  useSettingsPageStore.setState(useSettingsPageStore.getInitialState(), true)
  useSessionStore.setState(useSessionStore.getInitialState(), true)
  useSessionStore.setState({ token: 'tok', status: 'online', me: { id: 'usr_x', githubLogin: 'octocat', avatarUrl: null } })
  useUiStore.setState({ expanded: {}, selectedIssueId: null, tab: 'terminal', worktreePathMap: {}, terminalIds: {} })
  useSetupStore.setState({ targets: {}, open: {}, script: {}, logs: {} })
})

const wrap = (ui: ReactNode) => (
  <TooltipProvider>
    <WorktreeProvider>{ui}</WorktreeProvider>
  </TooltipProvider>
)

function renderWorkspace() {
  const api = createFakeApi({ getSettings: async (s) => (s.kind === 'global' ? GLOBAL : SCOPE_EMPTY) })
  const github = createFakeGitHub({
    listOwners: async () => [ORG],
    listRepos: async () => [REPO],
    listIssues: async () => [{ number: 42, title: 'Add login', state: 'open', htmlUrl: 'https://github.com/my-org/widgets/issues/42', assignees: [] }],
  })
  return renderWithDeps(wrap(<Workspace />), makeDeps({ api, github }))
}

describe('AX-01 조직·프로젝트 설정을 키보드로 연다(⚙ 버튼)', () => {
  it('"my-org 조직 설정" 버튼에 포커스 + Enter → 설정 다이얼로그', async () => {
    const user = userEvent.setup()
    renderWorkspace()
    const btn = await screen.findByRole('button', { name: 'my-org 조직 설정' })
    btn.focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('tab', { name: '작업 공간' })).toHaveAttribute('aria-selected', 'true')
    expect(await within(dialog).findByRole('radio', { name: '조직: my-org' })).toBeChecked()
    expect(await within(dialog).findByLabelText('브랜치 템플릿')).toBeInTheDocument()
  })

  it('"widgets 프로젝트 설정" 버튼에 포커스 + Enter → 설정 다이얼로그', async () => {
    const user = userEvent.setup()
    renderWorkspace()
    await user.click(await screen.findByTestId('org-node-my-org'))
    const btn = await screen.findByRole('button', { name: 'widgets 프로젝트 설정' })
    btn.focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByLabelText('브랜치 템플릿')).toBeInTheDocument()
  })
})

describe('AX-21 ⚙ 버튼 이름에 대상이 들어간다', () => {
  it('조직·저장소가 여럿이어도 버튼 이름으로 구분된다(일반 이름 "조직 설정" 단독 버튼은 없다)', async () => {
    const user = userEvent.setup()
    const github = createFakeGitHub({
      listOwners: async () => [ORG, { login: 'other-org', kind: 'org' as const, avatarUrl: null }],
      listRepos: async (o) =>
        o.login === 'my-org'
          ? [REPO, { owner: 'my-org', name: 'gadgets', defaultBranch: 'main' }]
          : [{ owner: 'other-org', name: 'tools', defaultBranch: 'main' }],
    })
    const api = createFakeApi({ getSettings: async (s) => (s.kind === 'global' ? GLOBAL : SCOPE_EMPTY) })
    renderWithDeps(wrap(<Workspace />), makeDeps({ api, github }))
    expect(await screen.findByRole('button', { name: 'my-org 조직 설정' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'other-org 조직 설정' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '조직 설정' })).toBeNull()

    await user.click(screen.getByTestId('org-node-my-org'))
    expect(await screen.findByRole('button', { name: 'widgets 프로젝트 설정' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'gadgets 프로젝트 설정' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '프로젝트 설정' })).toBeNull()
  })
})

describe('AX-03 disclosure 토글 aria-controls', () => {
  it('조직·저장소 토글 버튼의 aria-controls 가 펼친 자식 목록 id 를 가리킨다', async () => {
    const user = userEvent.setup()
    renderWorkspace()
    const org = await screen.findByTestId('org-node-my-org')
    const orgControls = org.getAttribute('aria-controls')
    expect(orgControls).toBeTruthy()
    await user.click(org)
    await waitFor(() => expect(document.getElementById(orgControls!)).not.toBeNull())
    const repo = await screen.findByTestId('repo-node-my-org/widgets')
    const repoControls = repo.getAttribute('aria-controls')
    expect(repoControls).toBeTruthy()
    await user.click(repo)
    await waitFor(() => expect(document.getElementById(repoControls!)).not.toBeNull())
    expect(document.getElementById(repoControls!)).toContainElement(await screen.findByTestId('issue-row-42'))
  })
})

const ISSUE: TreeIssue = { key: '42', number: 42, title: 'Add login', state: 'open', htmlUrl: null, assignees: [] }
const ETC: TreeIssue = { key: 'etc', number: null, title: '기타', state: 'open', htmlUrl: null, assignees: [] }

function renderRow(issue: TreeIssue, o: { hasWorktree?: boolean; pathChanged?: boolean; gitRun?: TauriApi['gitRun'] } = {}) {
  const fake = createFakeTauri(o.gitRun ? { gitRun: o.gitRun } : {})
  return renderWithDeps(
    wrap(
      <IssueRow
        owner="my-org"
        repo="widgets"
        issueId={worktreeId('my-org', 'widgets', issue.key)}
        issue={issue}
        hasWorktree={o.hasWorktree ?? false}
        pathChanged={o.pathChanged ?? false}
        selected={false}
      />,
    ),
    makeDeps({ tauri: fake.tauri }),
  )
}

describe('AX-05 worktree 표시 · 경로 변경 배지 설명', () => {
  it('#95 worktree 가 있으면 번호 글자색만 바뀌고(title 로 뜻을 보임), 스크린 리더는 이름 끝에서 "worktree 있음" 을 읽는다', () => {
    renderRow(ISSUE, { hasWorktree: true })
    const row = screen.getByTestId('issue-row-42')
    expect(row).toHaveAttribute('data-worktree', 'true')
    const number = within(row).getByText('#42', { exact: true })
    expect(number).toHaveClass('text-emerald-700')
    expect(number).not.toHaveClass('text-muted-foreground')
    expect(number).toHaveAttribute('title', 'worktree 있음')
    // 제목은 그대로, 왼쪽 칸은 에이전트 점만(예전 ● 는 없다)
    expect(within(row).getByText('Add login', { exact: true })).not.toHaveClass('text-emerald-700')
    expect(within(row).queryByRole('img')).not.toBeInTheDocument()
    expect(row).toHaveAccessibleName('#42 Add login worktree 있음')
  })

  it('#95 worktree 가 없으면 번호는 기본색이고 표시가 없다', () => {
    renderRow(ISSUE)
    const row = screen.getByTestId('issue-row-42')
    expect(row).not.toHaveAttribute('data-worktree')
    const number = within(row).getByText('#42', { exact: true })
    expect(number).toHaveClass('text-muted-foreground')
    expect(number).not.toHaveClass('text-emerald-700')
    expect(number).not.toHaveAttribute('title')
    expect(row).toHaveAccessibleName('#42 Add login')
  })

  it('#95 ★기타는 번호가 없어 "기타" 글자에 같은 표시를 한다', () => {
    renderRow(ETC, { hasWorktree: true })
    const row = screen.getByTestId('issue-row-etc')
    const label = within(row).getByText('기타', { exact: true })
    expect(label).toHaveClass('text-emerald-700')
    expect(label).toHaveAttribute('title', 'worktree 있음')
    expect(row).toHaveAccessibleName('기타 worktree 있음')
  })

  it('"경로 변경됨" 설명을 스크린 리더도 받는다(aria-describedby)', () => {
    renderRow(ISSUE, { hasWorktree: true, pathChanged: true })
    expect(screen.getByTestId('issue-row-42')).toHaveAccessibleDescription(/worktree 경로가 바뀌었습니다/)
  })
})

describe('AX-04 비활성 "worktree 삭제" 의 사유를 항목에서 읽을 수 있다 (EC-16)', () => {
  it('#119 ★기타도 worktree 가 있으면 삭제할 수 있다', async () => {
    renderRow(ETC, { hasWorktree: true })
    fireEvent.contextMenu(screen.getByTestId('issue-row-etc'))
    const item = await screen.findByRole('menuitem', { name: 'worktree 삭제' })
    expect(item).not.toHaveAttribute('aria-disabled')
    expect(item).not.toHaveAccessibleDescription()
  })

  it('#119 ★기타도 worktree 가 없으면 비활성 + 사유', async () => {
    renderRow(ETC, { hasWorktree: false })
    fireEvent.contextMenu(screen.getByTestId('issue-row-etc'))
    const item = await screen.findByRole('menuitem', { name: 'worktree 삭제' })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveAccessibleDescription('worktree 가 없습니다')
  })

  it('#119 ★기타 삭제 확인 대화상자는 "기타" 로 보인다(번호 없음)', async () => {
    const id = worktreeId('my-org', 'widgets', 'etc')
    useUiStore.setState({ worktreePathMap: { [id]: { path: '/w/etc', main: '/w/main', branch: 'etc' } } })
    renderRow(ETC, {
      hasWorktree: true,
      gitRun: async (args) => {
        if (args.includes('--show-toplevel')) return ok(`/w/etc\n/w/main/.git\n${'a'.repeat(40)}\n`)
        if (args.includes('list')) return ok(`worktree /w/etc\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/etc\n`)
        return args.includes('status') ? ok(' M a.ts\0') : args.includes('rev-list') ? ok('0\n') : ok()
      },
    })
    fireEvent.contextMenu(screen.getByTestId('issue-row-etc'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'worktree 삭제' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(/^my-org\/widgets 기타\s*미커밋 변경 1\s*개/)
    expect(dialog).not.toHaveAccessibleDescription(/#/)
  })

  it('worktree 없는 이슈: 비활성 항목 + 사유', async () => {
    renderRow(ISSUE, { hasWorktree: false })
    fireEvent.contextMenu(screen.getByTestId('issue-row-42'))
    const item = await screen.findByRole('menuitem', { name: 'worktree 삭제' })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveAccessibleDescription(/worktree 가 없습니다/)
  })
})

describe('저장 안 한 편집 내용도 삭제 전 확인한다', () => {
  const id = worktreeId('my-org', 'widgets', '42')
  const draft = { text: 'updated', saved: 'original', version: 'v1' }
  beforeEach(() => {
    fileDrafts.clear()
    useUiStore.setState({ worktreePathMap: { [id]: { path: '/w/42', main: '/w/main', branch: 'feature' } } })
    fileDrafts.set(id, 'README.md', draft)
  })

  async function prompt() {
    const calls: string[][] = []
    renderRow(ISSUE, {
      hasWorktree: true,
      gitRun: async (args) => {
        calls.push(args)
        if (args.includes('--show-toplevel')) return ok(`/w/42\n/w/main/.git\n${'a'.repeat(40)}\n`)
        if (args.includes('list')) return ok(`worktree /w/42\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/feature\n`)
        return args.includes('rev-list') ? ok('0\n') : ok()
      },
    })
    fireEvent.contextMenu(screen.getByTestId('issue-row-42'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'worktree 삭제' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(/저장하지 않은 파일 1개.*README.md/)
    expect(calls.some((a) => a.includes('remove'))).toBe(false)
    return { dialog: within(dialog), calls }
  }

  it('취소하면 편집 내용을 유지한다', async () => {
    const { dialog } = await prompt()
    fireEvent.click(dialog.getByRole('button', { name: '취소' }))
    expect(fileDrafts.get(id, 'README.md')).toBe(draft)
    fileDrafts.clear()
  })

  it('저장 후 닫기는 작업 폴더와 새 본문을 유지한다', async () => {
    const { dialog, calls } = await prompt()
    fireEvent.click(dialog.getByRole('button', { name: '저장 후 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fileDrafts.get(id, 'README.md')?.saved).toBe('updated')
    expect(calls.some((a) => a.includes('remove'))).toBe(false)
    fileDrafts.clear()
  })

  it('확인 도중 편집한 내용은 앞선 승인으로 버리지 않는다', async () => {
    const { dialog, calls } = await prompt()
    fileDrafts.set(id, 'README.md', { ...draft, text: 'newer' })
    fireEvent.click(dialog.getByRole('button', { name: '변경 버리고 삭제' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('달라졌습니다')
    expect(calls.some((a) => a.includes('remove'))).toBe(false)
    expect(fileDrafts.get(id, 'README.md')?.text).toBe('newer')
    fileDrafts.clear()
  })
})

describe('F-4 삭제 전 검사 실패 → 확인 대화상자에 "개수 확인 불가" 표시', () => {
  it('git status 실패 → 미커밋 개수 불명 문구 + 삭제 버튼(확인 필요)', async () => {
    const id = worktreeId('my-org', 'widgets', '42')
    useUiStore.setState({ worktreePathMap: { [id]: { path: '/w/42', main: '/w/main', branch: 'issue/42-add-login' } } })
    renderRow(ISSUE, {
      hasWorktree: true,
      gitRun: async (args) => (args.includes('status') ? fail('fatal: index locked', 128) : args.includes('rev-list') ? ok('0\n') : ok()),
    })
    fireEvent.contextMenu(screen.getByTestId('issue-row-42'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'worktree 삭제' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(/미커밋 변경 확인 불가/)
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeInTheDocument()
  })
})

describe('AX-23 삭제 확인 대화상자: 데이터 손실 경고는 설명, 삭제 실패는 role=alert (CR-14a)', () => {
  it('미커밋·미push 경고 문구가 대화상자의 접근 가능한 설명에 들어 있다', async () => {
    const id = worktreeId('my-org', 'widgets', '42')
    useUiStore.setState({ worktreePathMap: { [id]: { path: '/w/42', main: '/w/main', branch: 'issue/42-add-login' } } })
    renderRow(ISSUE, {
      hasWorktree: true,
      gitRun: async (args) => (args.includes('status') ? ok(' M a.ts\n M b.ts\n') : args.includes('rev-list') ? ok('3\n') : ok()),
    })
    fireEvent.contextMenu(screen.getByTestId('issue-row-42'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'worktree 삭제' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(/미커밋 변경 2\s*개, 미push 커밋 3\s*개\. 폴더를 삭제하면 커밋하지 않은 변경/)
    // 경고는 본문 별도 문단이 아니라 설명(DialogDescription) 안에 있다
    const describedBy = dialog.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy!)).toHaveTextContent(/Git에서 무시한 파일을 잃게 됩니다/)
  })

  it('"개수 확인 불가" 경고도 설명에 들어 있다', async () => {
    const id = worktreeId('my-org', 'widgets', '42')
    useUiStore.setState({ worktreePathMap: { [id]: { path: '/w/42', main: '/w/main', branch: 'issue/42-add-login' } } })
    renderRow(ISSUE, {
      hasWorktree: true,
      gitRun: async (args) => (args.includes('status') ? fail('fatal: index locked', 128) : args.includes('rev-list') ? ok('0\n') : ok()),
    })
    fireEvent.contextMenu(screen.getByTestId('issue-row-42'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'worktree 삭제' }))
    expect(await screen.findByRole('dialog')).toHaveAccessibleDescription(/미커밋 변경 확인 불가\s*\(git 검사 실패\)/)
  })

  it('삭제 실패 오류(<pre>)는 role=alert', async () => {
    // worktree 경로 기록이 없으면 삭제가 not_found 로 실패한다
    renderRow(ISSUE, { hasWorktree: true })
    fireEvent.contextMenu(screen.getByTestId('issue-row-42'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'worktree 삭제' }))
    const alert = await screen.findByRole('alert')
    expect(alert.tagName).toBe('PRE')
    expect(alert).toHaveTextContent('worktree 가 없습니다')
    expect(screen.getByRole('dialog')).toContainElement(alert)
  })
})

describe('AC-07 전체 이름 title', () => {
  beforeEach(() => {
    localStorage.clear()
    useHostsStore.setState({ aliases: ['srv'], selected: null, probes: {}, connecting: {}, errors: {}, baseRepos: {}, baseDirs: {}, repoHosts: {} })
    useReposStore.setState({ added: [], local: {}, lastParent: {} })
  })

  /** renderWorkspace 와 같되, 연결 확인(sshProbe)이 끝나지 않는다 — 연결 대기 행을 보기 위해 */
  function renderPendingWorkspace() {
    const api = createFakeApi({ getSettings: async (s) => (s.kind === 'global' ? GLOBAL : SCOPE_EMPTY) })
    const github = createFakeGitHub({ listOwners: async () => [ORG], listRepos: async () => [REPO] })
    const { tauri } = createFakeTauri({ sshProbe: () => new Promise(() => {}) })
    return renderWithDeps(wrap(<Workspace />), makeDeps({ api, github, tauri }))
  }

  it('조직: label', async () => {
    renderWorkspace()
    const org = await screen.findByTestId('org-node-my-org')
    expect(within(org).getByText('my-org', { exact: true })).toHaveAttribute('title', 'my-org')
    expect(org).toHaveAccessibleName('my-org')
  })

  it('GitHub 저장소: 이름', async () => {
    const user = userEvent.setup()
    renderWorkspace()
    await user.click(await screen.findByTestId('org-node-my-org'))
    const repo = await screen.findByTestId('repo-node-my-org/widgets')
    expect(within(repo).getByText('widgets', { exact: true })).toHaveAttribute('title', 'widgets')
    expect(repo).toHaveAccessibleName('widgets')
  })

  it('로컬 저장소: 폴더 경로', async () => {
    const id = registerLocalRepo('local', '/src/my-app')
    renderWorkspace()
    const repo = await screen.findByTestId(`repo-node-${LOCAL_OWNER}/${id}`)
    expect(within(repo).getByText('my-app', { exact: true })).toHaveAttribute('title', '/src/my-app')
    expect(repo).toHaveAccessibleName('my-app')
  })

  it('연결 대기 저장소: 이름', async () => {
    useHostsStore.getState().setRepoHost('my-org', 'widgets', 'ssh:srv')
    const user = userEvent.setup()
    renderPendingWorkspace()
    await user.click(await screen.findByTestId('org-node-my-org'))
    const pending = await screen.findByTestId('repo-pending-my-org/widgets')
    expect(within(pending).getByText('widgets', { exact: true })).toHaveAttribute('title', 'widgets')
  })

  it('이슈: 제목', () => {
    renderRow(ISSUE)
    const row = screen.getByTestId('issue-row-42')
    expect(within(row).getByText('Add login', { exact: true })).toHaveAttribute('title', 'Add login')
    expect(row).toHaveAccessibleName('#42 Add login')
  })
})

describe('#78 이슈 행을 누르면(마우스·Enter·터치) 떠 있는 그 이슈의 터미널로 포커스를 요청한다', () => {
  const id = worktreeId('my-org', 'widgets', '42')
  const pane = `${id}::1`

  beforeEach(() => {
    useUiStore.setState({ panes: { [id]: { tree: { kind: 'leaf', id: pane }, focused: null, seq: 1 } }, startedTerminals: { [id]: true }, focusRequest: null })
  })

  it('작업 폴더가 준비된 이슈: 클릭과 Enter 모두 요청한다', async () => {
    useSetupStore.setState({ open: { [id]: { phase: 'ready', path: '/w/42', branch: 'issue/42', pathChanged: false } } })
    renderRow(ISSUE, { hasWorktree: true })
    const row = screen.getByTestId('issue-row-42')
    fireEvent.click(row)
    expect(useUiStore.getState()).toMatchObject({ selectedIssueId: id, focusRequest: { paneId: pane, token: 1 } })

    const user = userEvent.setup()
    row.focus()
    await user.keyboard('{Enter}')
    expect(useUiStore.getState().focusRequest).toEqual({ paneId: pane, token: 2 })
  })

  it('준비 중인 이슈에는 요청하지 않는다(터미널이 없다)', () => {
    useSetupStore.setState({ open: { [id]: { phase: 'opening' } } })
    renderRow(ISSUE, { hasWorktree: true })
    fireEvent.click(screen.getByTestId('issue-row-42'))
    expect(useUiStore.getState().selectedIssueId).toBe(id)
    expect(useUiStore.getState().focusRequest).toBeNull()
  })
})
