// 설정 다이얼로그 (F-07) — 근거: CT-08, CT-09, CT-12, CT-22, CT-28, AC-13, AC-15, EC-17,
// UI State Contract("settings 400" 인라인 오류·저장 버튼 활성 유지, placeholder = 상위 scope 값, postCreateScript 3상태)
//
// 접근성 계약(6.2 구현이 유지): 입력 라벨 "브랜치 템플릿" "기타 브랜치명" "worktree 경로" "메인 clone 경로",
// 라디오 그룹 "생성 후 스크립트"(라디오 "상속"/"없음"/"직접 입력"), 텍스트영역 "스크립트 내용", 버튼 "저장",
// 라디오 그룹 "체크아웃 범위"(라디오 "상속"/"전체"/"지정한 폴더만"), 텍스트영역 "폴더 목록",
// 미리보기 data-testid "preview-branch" / "preview-path", 필드 오류는 aria-invalid="true".
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'

import type { SettingsInput, SettingsRecord, SettingsScope } from '@minmo/api-client'

import { useHostsStore } from '../../store/hosts'
import { LOCAL_OWNER, NICKNAME_MAX, useReposStore } from '../../store/repos'
import { useSessionStore } from '../../store/session'
import { apiError, createFakeApi, createFakeTauri } from '../../test/fakes'
import { makeDeps, renderWithDeps } from '../../test/render'
import { ScopeSettings } from './ScopeSettings'
import type { PreviewIssue } from './ScopeSettings'

const GLOBAL: SettingsRecord = {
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
const EMPTY: SettingsRecord = {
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
const PROJECT: SettingsScope = { kind: 'project', owner: 'MyOrg', repo: 'Repo-A' }
const ORG: SettingsScope = { kind: 'org', owner: 'MyOrg' }
const ISSUE: PreviewIssue = { owner: 'MyOrg', repo: 'Repo-A', key: '42', number: 42, title: 'Add login' }

function setup(o: { scope: SettingsScope; org?: SettingsRecord; project?: SettingsRecord; global?: SettingsRecord; put?: (s: SettingsScope, i: SettingsInput) => Promise<SettingsRecord> }) {
  const api = createFakeApi({
    getSettings: async (s) => (s.kind === 'global' ? (o.global ?? GLOBAL) : s.kind === 'org' ? (o.org ?? EMPTY) : (o.project ?? EMPTY)),
    putSettings: o.put ?? (async () => EMPTY),
  })
  const user = userEvent.setup()
  renderWithDeps(<ScopeSettings scope={o.scope} previewIssue={ISSUE} />, makeDeps({ api, home: '/home/u', platform: 'linux' }))
  return { api, user }
}

const field = (label: string) => screen.findByLabelText(label)

async function replace(user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) {
  await user.clear(el)
  await user.click(el)
  if (text) await user.paste(text)
}

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true)
  useSessionStore.setState({ token: 'tok', status: 'online' })
  useHostsStore.setState({ baseRepos: {}, baseDirs: {} })
  useReposStore.setState({ local: {}, nicknames: {} })
})

it('다른 저장소의 설정을 검토 후 저장한다. 대상의 원본 경로와 별칭을 유지한다', async () => {
  useReposStore.setState({ added: ['Other/template'], nicknames: { 'myorg/repo-a': 'work' } })
  const source = {
    ...EMPTY,
    mainClonePath: '/wrong/source',
    branchTemplate: 'new/{number}',
    worktreePath: '../{key}',
    postCreateScript: 'npm ci',
    postCreateScriptPosix: '',
    sparsePaths: 'src',
    ignoredCopyExclude: 'tmp',
  }
  const api = createFakeApi({
    getSettings: async (s) => s.kind === 'global' ? GLOBAL : s.kind === 'org' ? EMPTY :
      s.owner === 'Other' ? source : { ...EMPTY, mainClonePath: '/real/path', etcBranchName: 'old' },
    putSettings: async () => EMPTY,
  })
  const user = userEvent.setup()
  renderWithDeps(<ScopeSettings scope={PROJECT} previewIssue={ISSUE} />, makeDeps({ api }))
  await user.click(await screen.findByRole('button', { name: '다른 저장소 설정 가져오기' }))
  const dialog = within(screen.getByRole('dialog'))
  await user.click(dialog.getByLabelText('Other/template'))
  await user.click(dialog.getByRole('button', { name: '가져오기' }))
  expect(api.putSettings).not.toHaveBeenCalled()
  expect(await field('브랜치 템플릿')).toHaveValue('new/{number}')
  expect(await field('메인 clone 경로')).toHaveValue('/real/path')
  expect(await field('기타 브랜치명')).toHaveValue('')
  expect(await field('별칭')).toHaveValue('work')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(api.putSettings).toHaveBeenCalledWith(PROJECT, {
    mainClonePath: '/real/path', branchTemplate: 'new/{number}', etcBranchName: null,
    worktreePath: '../{key}', postCreateScript: 'npm ci', postCreateScriptPosix: '',
    sparsePaths: 'src', ignoredCopyExclude: 'tmp',
  }))
})

describe('저장소 별칭(#73, 이 PC 에 저장)', () => {
  const ALIAS_ORG: SettingsRecord = { ...EMPTY, worktreePath: '~/w/{alias}/{key}', updatedAt: '2026-11-09T00:00:00.000Z' }

  it('입력하면 [저장] 없이 바로 저장되고, 제목·미리보기 경로({alias})에 반영된다', async () => {
    const { api, user } = setup({ scope: PROJECT, org: ALIAS_ORG })
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/w/Repo-A/42'))
    const input = await field('별칭')
    expect(input).toHaveAttribute('placeholder', 'Repo-A')
    await user.type(input, 'my app ')
    // 입력란은 친 그대로(끝 공백 포함), 저장값은 정리한 값
    expect(input).toHaveValue('my app ')
    expect(useReposStore.getState().nicknames).toEqual({ 'myorg/repo-a': 'my app' })
    expect(screen.getByRole('heading', { name: '프로젝트 설정 — my app' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/w/my app/42'))
    expect(api.putSettings).not.toHaveBeenCalled()
    // 비우면 원래 이름
    await user.clear(input)
    expect(useReposStore.getState().nicknames).toEqual({})
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/w/Repo-A/42'))
  })

  it('이 PC 의 다른 저장소와 이름이 같으면 경고만 한다(대소문자 무시)', async () => {
    useReposStore.setState({ nicknames: { 'myorg/repo-b': 'ra' } })
    const { user } = setup({ scope: PROJECT })
    const status = within(screen.getByTestId('repo-nickname-section')).getByRole('status')
    await user.type(await field('별칭'), 'RA')
    expect(useReposStore.getState().nicknames['myorg/repo-a']).toBe('RA')
    expect(status).toHaveTextContent('이름(별칭)이 같습니다')
    await user.type(await field('별칭'), 'x')
    expect(status).toHaveTextContent('')
  })

  it('다른 화면에서 별칭이 바뀌면 입력란도 바뀐다 · 입력 중인 끝 공백은 그대로', async () => {
    const { user } = setup({ scope: PROJECT })
    const input = await field('별칭')
    await user.type(input, 'my ')
    expect(input).toHaveValue('my ')
    act(() => useReposStore.getState().setNickname('MyOrg', 'Repo-A', 'theirs'))
    expect(input).toHaveValue('theirs')
  })

  it(`${NICKNAME_MAX}글자(코드 포인트)까지 받는다`, async () => {
    const { user } = setup({ scope: PROJECT })
    const input = await field('별칭')
    await user.click(input)
    await user.paste('😀'.repeat(NICKNAME_MAX + 5))
    expect(Array.from((input as HTMLInputElement).value)).toHaveLength(NICKNAME_MAX)
    expect(Array.from(useReposStore.getState().nicknames['myorg/repo-a'])).toHaveLength(NICKNAME_MAX)
  })

  it('로컬 저장소 프로젝트 설정에도 있다(기본 이름 = 폴더명)', async () => {
    useReposStore.setState({ local: { 'app-0001': { hostId: 'local', path: '/src/app', displayName: 'app', tasks: [] } } })
    setup({ scope: { kind: 'project', owner: LOCAL_OWNER, repo: 'app-0001' } })
    expect(await field('별칭')).toHaveAttribute('placeholder', 'app')
  })

  it('조직 설정에는 별칭 칸이 없다', async () => {
    setup({ scope: ORG })
    await field('브랜치 템플릿')
    expect(screen.queryByTestId('repo-nickname-section')).toBeNull()
  })
})

describe('호스트별 값(이 PC 에 저장) — 원본 위치·기본 폴더', () => {
  it('프로젝트 설정에 원본 위치가 보이고 [변경…] 으로 기준 저장소 폴더를 연다', async () => {
    useHostsStore.setState({ baseRepos: { local: { 'myorg/repo-a': '/src/repo-a' } } })
    const { user } = setup({ scope: PROJECT })
    const section = within(await screen.findByTestId('base-repo-section'))
    expect(section.getByText('원본 위치 (이 PC)')).toBeInTheDocument()
    expect(section.getByTestId('base-repo-current')).toHaveTextContent('/src/repo-a')
    await user.click(section.getByRole('button', { name: '변경…' }))
    expect(await screen.findByRole('dialog', { name: '기준 저장소 폴더 — MyOrg/Repo-A' })).toBeInTheDocument()
    expect(screen.getByLabelText('저장소 폴더')).toHaveValue('/src/repo-a')
  })

  it('원본 위치를 정하지 않은 저장소는 메인 clone 경로를 쓴다고 알린다', async () => {
    setup({ scope: PROJECT })
    expect(await screen.findByTestId('base-repo-current')).toHaveTextContent('지정 안 함')
  })

  it('조직 설정에는 원본 위치 구역이 없다', async () => {
    setup({ scope: ORG })
    await field('브랜치 템플릿')
    expect(screen.queryByTestId('base-repo-section')).not.toBeInTheDocument()
  })

  it('미리보기 경로는 이 호스트의 기본 폴더를 쓴다 — 뿌리를 바꾼 경로 설정에는 쓰지 않는다', async () => {
    useHostsStore.setState({ baseDirs: { local: '/workspace' } })
    const { user } = setup({ scope: PROJECT })
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/workspace/MyOrg/Repo-A/issue--42-add-login'))
    await replace(user, await field('worktree 경로'), '~/work/{repo}/{key}')
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/work/Repo-A/42'))
  })

  it('#66 원본 기준 상대 경로(.): 메인 clone 경로 기준으로 미리보인다', async () => {
    const { user } = setup({ scope: PROJECT })
    await replace(user, await field('worktree 경로'), '../wt/{key}')
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/minmo-workspaces/MyOrg/Repo-A/wt/42'))
  })

  it('#66 원본 기준 상대 경로(.): 이 호스트의 기준 저장소 폴더가 있으면 그 폴더 기준', async () => {
    useHostsStore.setState({ baseRepos: { local: { 'myorg/repo-a': '/src/repo-a' } } })
    const { user } = setup({ scope: PROJECT })
    await replace(user, await field('worktree 경로'), '../repo-a-wt/{key}')
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/src/repo-a-wt/42'))
  })
})

describe('CT-22 행 없는 org/project → 모든 필드 "상속"', () => {
  it('프로젝트 폼: 값은 비어 있고 placeholder = "상속: <전역 값>", 스크립트는 "상속"', async () => {
    const { api } = setup({ scope: PROJECT })
    const branch = await field('브랜치 템플릿')
    await waitFor(() => expect(branch).toHaveAttribute('placeholder', '상속: issue/{number}-{slug}'))
    expect(branch).toHaveValue('')
    expect(await field('기타 브랜치명')).toHaveAttribute('placeholder', '상속: etc')
    expect(await field('worktree 경로')).toHaveAttribute('placeholder', '상속: ~/minmo-workspaces/{owner}/{repo}/{branch}')
    expect(await field('메인 clone 경로')).toHaveAttribute('placeholder', '상속: ~/minmo-workspaces/{owner}/{repo}/_main')
    expect(within(group('생성 후 스크립트')).getByRole('radio', { name: '상속' })).toBeChecked()
    expect(within(group('체크아웃 범위')).getByRole('radio', { name: '상속' })).toBeChecked()
    // placeholder 출처: E6 + E8 + E10
    expect(api.getSettings).toHaveBeenCalledWith({ kind: 'global' })
    expect(api.getSettings).toHaveBeenCalledWith(ORG)
    expect(api.getSettings).toHaveBeenCalledWith(PROJECT)
  })

  it('조직 폼: placeholder 는 전역 값, 프로젝트 레코드는 조회하지 않음', async () => {
    const { api } = setup({ scope: ORG })
    const etc = await field('기타 브랜치명')
    await waitFor(() => expect(etc).toHaveAttribute('placeholder', '상속: etc'))
    expect(api.getSettings).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'project' }))
  })
})

describe('CT-12 / AC-15 조직 값 상속 표시', () => {
  it('조직 worktreePath 가 있으면 프로젝트 폼 placeholder "상속: ~/work/{owner}/{repo}/{key}", 미리보기 경로 반영', async () => {
    setup({ scope: PROJECT, org: { ...EMPTY, worktreePath: '~/work/{owner}/{repo}/{key}', updatedAt: '2026-11-09T00:00:01.000Z' } })
    const wt = await field('worktree 경로')
    await waitFor(() => expect(wt).toHaveAttribute('placeholder', '상속: ~/work/{owner}/{repo}/{key}'))
    expect(await field('브랜치 템플릿')).toHaveAttribute('placeholder', '상속: issue/{number}-{slug}')
    await waitFor(() => expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/work/MyOrg/Repo-A/42'))
  })
})

describe('CT-09 / AC-13 프로젝트 브랜치 템플릿 override', () => {
  it('feat/{number} 입력 → 미리보기 feat/42, 저장 시 나머지 필드는 null(상속)', async () => {
    const { api, user } = setup({ scope: PROJECT, put: async (_s, i) => ({ ...EMPTY, ...i, updatedAt: '2026-11-09T00:00:02.000Z' }) as SettingsRecord })
    const branch = await field('브랜치 템플릿')
    await waitFor(() => expect(branch).toHaveAttribute('placeholder', '상속: issue/{number}-{slug}'))
    await replace(user, branch, 'feat/{number}')
    await waitFor(() => expect(screen.getByTestId('preview-branch')).toHaveTextContent('feat/42'))
    expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/minmo-workspaces/MyOrg/Repo-A/feat--42')

    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    const [scope, input] = api.putSettings.mock.calls[0]
    expect(scope).toEqual(PROJECT)
    expect(input.branchTemplate).toBe('feat/{number}')
    expect(input.etcBranchName ?? null).toBeNull()
    expect(input.worktreePath ?? null).toBeNull()
    expect(input.mainClonePath ?? null).toBeNull()
    expect(input.postCreateScript ?? null).toBeNull()
  })

  it('미리보기 기본값: 상속 값으로 issue/42-add-login', async () => {
    setup({ scope: PROJECT })
    await waitFor(() => expect(screen.getByTestId('preview-branch')).toHaveTextContent('issue/42-add-login'))
    expect(screen.getByTestId('preview-path')).toHaveTextContent('/home/u/minmo-workspaces/MyOrg/Repo-A/issue--42-add-login')
  })
})

describe('CT-08 전역 400 global_requires_all_fields → 인라인 오류', () => {
  it('field 위치에 aria-invalid, 저장 버튼은 활성 유지', async () => {
    const { api, user } = setup({
      scope: { kind: 'global' },
      put: async () => {
        throw apiError(400, 'global_requires_all_fields', { field: 'worktreePath' })
      },
    })
    const wt = await field('worktree 경로')
    await waitFor(() => expect(wt).toHaveValue('~/minmo-workspaces/{owner}/{repo}/{branch}'))
    const save = screen.getByRole('button', { name: '저장' })
    await user.click(save)
    await waitFor(() => expect(api.putSettings).toHaveBeenCalled())
    await waitFor(() => expect(wt).toHaveAttribute('aria-invalid', 'true'))
    expect(await field('브랜치 템플릿')).not.toHaveAttribute('aria-invalid', 'true')
    expect(save).toBeEnabled()
  })

  it('전역 폼에는 "상속" 선택지가 없다 (전역은 모든 필드 non-null)', async () => {
    setup({ scope: { kind: 'global' } })
    await field('브랜치 템플릿')
    expect(screen.queryByRole('radio', { name: '상속' })).toBeNull()
    await waitFor(() => expect(within(group('생성 후 스크립트')).getByRole('radio', { name: '없음' })).toBeChecked())
  })
})

const group = (name: string) => screen.getByRole('radiogroup', { name })

describe('v2.7 생성 후 스크립트 OS 분리', () => {
  it('Linux/macOS(sh) 스크립트는 별도 그룹 — 직접 입력하면 postCreateScriptPosix 로 저장, Windows 쪽은 그대로 상속', async () => {
    const { api, user } = setup({ scope: ORG })
    await field('브랜치 템플릿')
    await user.click(within(group('생성 후 스크립트 (Linux/macOS)')).getByRole('radio', { name: '직접 입력' }))
    await replace(user, await field('스크립트 내용 (Linux/macOS)'), 'npm ci')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    const sent = api.putSettings.mock.calls[0][1]
    expect(sent.postCreateScriptPosix).toBe('npm ci')
    expect(sent.postCreateScript ?? null).toBeNull()
  })

  it('400 script_too_large field=postCreateScriptPosix → Linux/macOS 칸에 인라인 오류', async () => {
    const { api, user } = setup({ scope: ORG })
    await field('브랜치 템플릿')
    await user.click(within(group('생성 후 스크립트 (Linux/macOS)')).getByRole('radio', { name: '직접 입력' }))
    const posix = await field('스크립트 내용 (Linux/macOS)')
    api.putSettings.mockImplementation(async () => {
      throw apiError(400, 'script_too_large', { field: 'postCreateScriptPosix' })
    })
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(posix).toHaveAttribute('aria-invalid', 'true'))
  })
})

describe('무시된 파일 가져오기(ignoredCopyExclude)', () => {
  const G = '무시된 파일 가져오기'

  it('전역: 저장된 목록으로 "가져오기" — 상속 선택지 없음, 고친 목록 그대로 저장', async () => {
    const { api, user } = setup({ scope: { kind: 'global' } })
    await field('브랜치 템플릿')
    expect(within(group(G)).queryByRole('radio', { name: '상속' })).toBeNull()
    expect(within(group(G)).getByRole('radio', { name: '가져오기' })).toBeChecked()
    const list = await field('가져오지 않을 폴더·파일 이름')
    expect(list).toHaveValue('node_modules')
    await replace(user, list, 'node_modules\ndata')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].ignoredCopyExclude).toBe('node_modules\ndata')
  })

  it('"가져오지 않음" → "off" 로 저장, 다시 열면 그 상태 · 켜면 기본 제외 목록이 채워져 있다', async () => {
    const { api, user } = setup({ scope: { kind: 'global' }, global: { ...GLOBAL, ignoredCopyExclude: 'off' } })
    await waitFor(() => expect(within(group(G)).getByRole('radio', { name: '가져오지 않음' })).toBeChecked())
    expect(screen.queryByLabelText('가져오지 않을 폴더·파일 이름')).toBeNull()
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].ignoredCopyExclude).toBe('off')

    await user.click(within(group(G)).getByRole('radio', { name: '가져오기' }))
    expect((await field('가져오지 않을 폴더·파일 이름') as HTMLTextAreaElement).value).toContain('node_modules\ntarget')
  })

  it('프로젝트: 기본은 상속(null) + 상속값 요약, 400 → 인라인 오류', async () => {
    const { api, user } = setup({ scope: PROJECT })
    await waitFor(() => expect(within(group(G)).getByRole('radio', { name: '상속' })).toBeChecked())
    expect(await screen.findByText('상속: 가져옴 · 제외: node_modules')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].ignoredCopyExclude).toBeNull()

    api.putSettings.mockImplementation(async () => {
      throw apiError(400, 'invalid_ignored_copy_exclude', { field: 'ignoredCopyExclude' })
    })
    await user.click(within(group(G)).getByRole('radio', { name: '가져오기' }))
    const list = await field('가져오지 않을 폴더·파일 이름')
    await replace(user, list, 'a/b')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(list).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByRole('alert')).toHaveTextContent('폴더·파일 이름만')
  })
})

describe('CT-40 sparsePaths 3상태', () => {
  it('전역 기본은 "전체" — 상속 선택지 없음, "" 로 저장', async () => {
    const { api, user } = setup({ scope: { kind: 'global' } })
    await field('브랜치 템플릿')
    expect(within(group('체크아웃 범위')).queryByRole('radio', { name: '상속' })).toBeNull()
    expect(within(group('체크아웃 범위')).getByRole('radio', { name: '전체' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].sparsePaths).toBe('')
  })

  it('"지정한 폴더만" → 폴더 목록 그대로 저장, "상속" 유지 → null', async () => {
    const { api, user } = setup({ scope: PROJECT })
    await field('브랜치 템플릿')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].sparsePaths ?? null).toBeNull()

    await user.click(within(group('체크아웃 범위')).getByRole('radio', { name: '지정한 폴더만' }))
    await replace(user, await field('폴더 목록'), 'desktop')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(2))
    expect(api.putSettings.mock.calls[1][1].sparsePaths).toBe('desktop')
  })

  it('저장된 목록 → "지정한 폴더만" + 내용, 400 invalid_sparse_paths → 인라인 오류', async () => {
    const { api, user } = setup({ scope: PROJECT, project: { ...EMPTY, sparsePaths: 'desktop', updatedAt: '2026-11-09T00:00:01.000Z' } })
    await waitFor(() => expect(within(group('체크아웃 범위')).getByRole('radio', { name: '지정한 폴더만' })).toBeChecked())
    const list = await field('폴더 목록')
    expect(list).toHaveValue('desktop')
    api.putSettings.mockImplementation(async () => {
      throw apiError(400, 'invalid_sparse_paths', { field: 'sparsePaths' })
    })
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(list).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByRole('alert')).toHaveTextContent('상대 폴더만')
  })
})

describe('CT-28 postCreateScript 3상태 · etcBranchName 오류', () => {
  it('"없음" 선택 → postCreateScript "" 로 저장(override)', async () => {
    const { api, user } = setup({ scope: ORG })
    await field('브랜치 템플릿')
    await user.click(within(group('생성 후 스크립트')).getByRole('radio', { name: '없음' }))
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].postCreateScript).toBe('')
  })

  it('"직접 입력" 선택 → 스크립트 내용으로 저장', async () => {
    const { api, user } = setup({ scope: ORG })
    await field('브랜치 템플릿')
    await user.click(within(group('생성 후 스크립트')).getByRole('radio', { name: '직접 입력' }))
    await replace(user, await field('스크립트 내용'), 'npm ci')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].postCreateScript).toBe('npm ci')
  })

  it('"상속" 유지 → postCreateScript null', async () => {
    const { api, user } = setup({ scope: ORG })
    await field('브랜치 템플릿')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    expect(api.putSettings.mock.calls[0][1].postCreateScript ?? null).toBeNull()
  })

  it('저장된 "" 은 "없음", 저장된 본문은 "직접 입력" 으로 표시', async () => {
    setup({ scope: ORG, org: { ...EMPTY, postCreateScript: '', updatedAt: '2026-11-09T00:00:01.000Z' } })
    await waitFor(() => expect(within(group('생성 후 스크립트')).getByRole('radio', { name: '없음' })).toBeChecked())
  })

  it('저장된 스크립트 본문 → "직접 입력" + 내용 표시', async () => {
    setup({ scope: PROJECT, project: { ...EMPTY, postCreateScript: 'npm ci', updatedAt: '2026-11-09T00:00:01.000Z' } })
    await waitFor(() => expect(within(group('생성 후 스크립트')).getByRole('radio', { name: '직접 입력' })).toBeChecked())
    expect(await field('스크립트 내용')).toHaveValue('npm ci')
  })

  it('400 invalid_template field=etcBranchName → 기타 브랜치명 인라인 오류', async () => {
    const { user } = setup({
      scope: ORG,
      put: async () => {
        throw apiError(400, 'invalid_template', { field: 'etcBranchName' })
      },
    })
    const etc = await field('기타 브랜치명')
    await replace(user, etc, 'a b')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(etc).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled()
  })
})

describe('EC-17 서버 미연결 → 설정 편집 비활성', () => {
  it('status offline 이면 저장 비활성', async () => {
    useSessionStore.setState({ status: 'offline' })
    setup({ scope: PROJECT })
    await field('브랜치 템플릿')
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
  })
})

describe('AX 오류 안내 연결', () => {
  it('스크립트 내용 textarea 는 안내 문단과 aria-describedby 로 연결, 오류는 role=alert', async () => {
    const { user } = setup({
      scope: ORG,
      put: async () => {
        throw apiError(400, 'script_too_large', { field: 'postCreateScript' })
      },
    })
    await field('브랜치 템플릿')
    await user.click(within(group('생성 후 스크립트')).getByRole('radio', { name: '직접 입력' }))
    const script = await field('스크립트 내용')
    expect(script).toHaveAccessibleDescription(/worktree 생성 직후 1회 실행/)
    await replace(user, script, 'echo hi')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(script).toHaveAttribute('aria-invalid', 'true'))
    const alert = screen.getByRole('alert')
    expect(script.getAttribute('aria-describedby')).toContain(alert.id)
  })

  it('field 없는 저장 실패(formError) 는 role=alert', async () => {
    const { user } = setup({
      scope: ORG,
      put: async () => {
        throw apiError(429, 'http_error')
      },
    })
    await field('브랜치 템플릿')
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('저장 실패(http_error)')
  })

  it('텍스트 필드 오류도 role=alert 로 알린다', async () => {
    const { user } = setup({
      scope: ORG,
      put: async () => {
        throw apiError(400, 'invalid_template', { field: 'etcBranchName' })
      },
    })
    const etc = await field('기타 브랜치명')
    await replace(user, etc, 'a b')
    await user.click(screen.getByRole('button', { name: '저장' }))
    const alert = await screen.findByRole('alert')
    expect(etc.getAttribute('aria-describedby')).toContain(alert.id)
  })

  it('AX-20 오류가 나도 힌트 <p> 는 그대로(role 없음), 오류는 별도 alert 노드, aria-describedby 는 힌트+오류 둘 다', async () => {
    const { user } = setup({
      scope: ORG,
      put: async () => {
        throw apiError(400, 'invalid_template', { field: 'etcBranchName' })
      },
    })
    const etc = await field('기타 브랜치명')
    const hintId = etc.getAttribute('aria-describedby')!
    const hint = document.getElementById(hintId)!
    expect(hint).toHaveTextContent('★기타 이슈의 브랜치')
    expect(screen.queryByRole('alert')).toBeNull()

    await replace(user, etc, 'a b')
    await user.click(screen.getByRole('button', { name: '저장' }))
    const alert = await screen.findByRole('alert')
    // 힌트는 같은 요소·같은 내용·role 없음 — role 을 status↔alert 로 바꾸지 않는다
    expect(document.getElementById(hintId)).toBe(hint)
    expect(hint).toHaveTextContent('★기타 이슈의 브랜치')
    expect(hint).not.toHaveAttribute('role')
    expect(alert).toHaveTextContent('템플릿 형식이 올바르지 않습니다')
    expect(alert).not.toBe(hint)
    expect(etc.getAttribute('aria-describedby')?.split(' ')).toEqual([hintId, alert.id])
    expect(etc).toHaveAccessibleDescription(/★기타 이슈의 브랜치.*템플릿 형식이 올바르지 않습니다/)
  })

  it('AX-20 스크립트 필드도 힌트 유지 + 별도 alert, describedby 둘 다', async () => {
    const { user } = setup({
      scope: ORG,
      put: async () => {
        throw apiError(400, 'script_too_large', { field: 'postCreateScript' })
      },
    })
    await field('브랜치 템플릿')
    await user.click(within(group('생성 후 스크립트')).getByRole('radio', { name: '직접 입력' }))
    const script = await field('스크립트 내용')
    const hintId = script.getAttribute('aria-describedby')!
    await replace(user, script, 'echo hi')
    await user.click(screen.getByRole('button', { name: '저장' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('스크립트가 64 KiB 를 넘습니다')
    expect(document.getElementById(hintId)).toHaveTextContent(/worktree 생성 직후 1회 실행/)
    expect(document.getElementById(hintId)).not.toHaveAttribute('role')
    expect(script.getAttribute('aria-describedby')?.split(' ')).toEqual([hintId, alert.id])
  })
})

describe('설정 화면 작업 공간 분류(#115)', () => {
  it('AC-10 [저장] 에 성공하면 폼은 그대로 있고 미리 그려 둔 status 에 저장했습니다, 폼은 저장 값으로 다시 채우고 포커스는 새 [저장] 버튼', async () => {
    const { api, user } = setup({
      scope: ORG,
      put: async (_s, i) => ({ ...EMPTY, ...i, etcBranchName: 'saved-etc', updatedAt: '2026-11-09T00:00:03.000Z' }) as SettingsRecord,
    })
    const branch = await field('브랜치 템플릿')
    await waitFor(() => expect(branch).toHaveAttribute('placeholder', '상속: issue/{number}-{slug}'))
    // live region 은 저장 전부터 있어야 변화가 읽힌다
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('')
    await replace(user, branch, 'feat/{number}')
    // 입력란에서 Enter 로 제출한다 — 클릭과 달리 [저장] 에 포커스를 두지 않는다
    await user.keyboard('{Enter}')
    await waitFor(() => expect(api.putSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(status).toHaveTextContent('저장했습니다'))
    expect(status).toBeInTheDocument()
    // 저장 응답 값으로 다시 채운다(서버가 돌려준 값이 보인다)
    expect(await field('브랜치 템플릿')).toHaveValue('feat/{number}')
    expect(await field('기타 브랜치명')).toHaveValue('saved-etc')
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toHaveFocus())
  })

  it('AC-09 전역 범위에는 페어링 동기화가 없다(동기화 분류로 옮김)', async () => {
    const api = createFakeApi({ getSettings: async () => GLOBAL })
    // 페어링 동기화는 이 PC(native)에서만 그린다 — 기본 fake(mock)로는 원래부터 보이지 않는다
    const { tauri } = createFakeTauri({ runtime: 'native' })
    renderWithDeps(<ScopeSettings scope={{ kind: 'global' }} previewIssue={ISSUE} />, makeDeps({ api, tauri, home: '/home/u', platform: 'linux' }))
    await waitFor(() => expect(screen.getByLabelText('브랜치 템플릿')).toHaveValue('issue/{number}-{slug}'))
    expect(screen.queryByTestId('pair-sync-section')).toBeNull()
    expect(screen.queryByText('설정 동기화 (페어링 코드)')).toBeNull()
  })
})
