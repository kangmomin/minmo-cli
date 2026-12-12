// 작업 탭·준비 로그 접근성 — AX-02(터미널 탈출), AX-07(tabpanel 연결), AX-08(준비 로그 live region),
// AX-19(보이지 않는 Tab 정지점), AX-20/31(live region 패턴·접기 버튼), CR-12/13(로그 key·접힘 상태)
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../../components/ui/tooltip'
import { worktreeId } from '@minmo/core'
import type { GitHubClient, IssueTarget } from '@minmo/core'
import { HostScope } from '../../app/host'
import { DEFAULT_TARGET } from '../../lib/defaultWorkspace'
import { useHostsStore } from '../../store/hosts'
import { useSessionStore } from '../../store/session'
import { MAX_LOG_LINES, useSetupStore } from '../../store/setup'
import type { SetupLogEntry } from '../../store/setup'
import { useUiStore } from '../../store/ui'
import { createFakeApi, createFakeGitHub, createFakeTauri, flush } from '../../test/fakes'
import { makeDeps, renderWithDeps } from '../../test/render'
import { WorkTabs } from './WorkTabs'
import { WorktreeSetupLog } from './WorktreeSetupLog'
import { WorktreeProvider } from './useWorktree'

const xterm = vi.hoisted(() => ({ handlers: [] as ((e: KeyboardEvent) => boolean)[] }))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static strings = { promptLabel: '', tooMuchOutput: '' }
    options: Record<string, unknown> = {}
    cols = 80
    rows = 24
    unicode = { activeVersion: '6' }
    parser = { registerOscHandler: () => ({ dispose() {} }) }
    loadAddon() {}
    open() {}
    write() {}
    focus() {}
    onData() {
      return { dispose() {} }
    }
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) {
      xterm.handlers.push(h)
    }
    dispose() {}
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))

const T: IssueTarget = { owner: 'o', repo: 'r', key: '42', number: 42, title: 'X' }
const ID = worktreeId('o', 'r', '42')
const entry = (seq: number, e: Omit<SetupLogEntry, 'issueId' | 'seq'>): SetupLogEntry => ({ issueId: ID, seq, ...e })

beforeEach(() => {
  xterm.handlers.length = 0
  useSessionStore.setState(useSessionStore.getInitialState(), true)
  useSessionStore.setState({ token: 'tok', status: 'online' })
  useUiStore.setState({ tab: 'terminal', terminalIds: {}, panes: {}, startedTerminals: {}, focusRequest: null })
  useSetupStore.setState({
    targets: {},
    open: { [ID]: { phase: 'ready', path: '/w/42', branch: 'b', pathChanged: false } },
    script: {},
    logs: {},
  })
})

function renderTabs() {
  const api = createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) })
  return renderWithDeps(
    <TooltipProvider>
      <WorktreeProvider>
        <WorkTabs target={T} state={useSetupStore.getState().open[ID]} />
      </WorktreeProvider>
    </TooltipProvider>,
    makeDeps({ api }),
  )
}

describe('AX-07 WorkTabs 패널은 tabpanel 로 탭과 연결된다', () => {
  it('터미널 탭 → tabpanel 이름 "터미널", 메모 탭으로 바꾸면 tabpanel "메모" + 터미널 패널은 숨김(마운트 유지)', async () => {
    const user = userEvent.setup()
    renderTabs()
    const term = screen.getByRole('tabpanel', { name: '터미널' })
    expect(within(term).getByTestId('terminal-tab')).toBeInTheDocument()
    const notesTab = screen.getByRole('tab', { name: '메모' })
    await user.click(notesTab)
    const notesPanel = screen.getByRole('tabpanel', { name: '메모' })
    expect(notesTab.getAttribute('aria-controls')).toBe(notesPanel.id)
    expect(within(notesPanel).getByLabelText('메모')).toBeInTheDocument()
    // 터미널 세션 유지: DOM 에 남아 있고 hidden
    expect(screen.getByTestId('terminal-tab').closest('[role="tabpanel"]')).toHaveAttribute('hidden')
  })
})

describe('AX-19 포커스 가능한 내용이 있는 패널은 Tab 정지점이 아니다', () => {
  it('터미널·메모 패널은 tabIndex=-1, 변경 패널은 준비되면 -1 (내용이 포커스 가능)', async () => {
    const user = userEvent.setup()
    renderTabs()
    expect(screen.getByTestId('terminal-tab').closest('[role="tabpanel"]')).toHaveAttribute('tabindex', '-1')
    await user.click(screen.getByRole('tab', { name: '변경' }))
    expect(screen.getByRole('tabpanel', { name: '변경' })).toHaveAttribute('tabindex', '-1')
    await user.click(screen.getByRole('tab', { name: '메모' }))
    expect(screen.getByRole('tabpanel', { name: '메모' })).toHaveAttribute('tabindex', '-1')
  })

  it('변경 패널이 안내 문구뿐이면(worktree 준비 전) tabIndex=0 을 유지하고 포커스 링 클래스를 가진다', async () => {
    const user = userEvent.setup()
    useSetupStore.setState({ open: { [ID]: { phase: 'opening' } } })
    renderWithDeps(
      <TooltipProvider>
        <WorktreeProvider>
          <WorkTabs target={T} state={useSetupStore.getState().open[ID]} />
        </WorktreeProvider>
      </TooltipProvider>,
      makeDeps({ api: createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) }) }),
    )
    await user.click(screen.getByRole('tab', { name: '변경' }))
    const panel = screen.getByRole('tabpanel', { name: '변경' })
    expect(panel).toHaveAttribute('tabindex', '0')
    expect(panel.className).toContain('focus-visible:ring-ring')
  })
})

describe('AX-37 세션이 없으면 터미널 패널은 Tab 정지점(tabIndex=0)을 유지한다', () => {
  it('worktree 준비 전(세션 없음) 0 + 포커스 링 오버레이 클래스, 준비되면 -1', () => {
    useSetupStore.setState({ open: { [ID]: { phase: 'opening' } } })
    renderWithDeps(
      <TooltipProvider>
        <WorktreeProvider>
          <WorkTabs target={T} state={useSetupStore.getState().open[ID]} />
        </WorktreeProvider>
      </TooltipProvider>,
      makeDeps({ api: createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) }) }),
    )
    const panel = screen.getByRole('tabpanel', { name: '터미널' })
    expect(within(panel).getByText(/worktree 가 준비되면 터미널을/)).toBeInTheDocument()
    expect(panel).toHaveAttribute('tabindex', '0')
    // 터미널 배경이 패널의 inset ring 을 덮으므로 ::after 오버레이로 링을 그린다
    expect(panel.className).toContain('focus-visible:after:ring-ring')

    act(() => {
      useSetupStore.setState({ open: { [ID]: { phase: 'ready', path: '/w/42', branch: 'b', pathChanged: false } } })
    })
    expect(screen.getByRole('tabpanel', { name: '터미널' })).toHaveAttribute('tabindex', '-1')
  })
})

describe('AX-02 터미널에서 Ctrl+Shift+M → 탭 목록으로 포커스 이동', () => {
  it('xterm 키 핸들러 → 현재 "터미널" 탭 버튼에 포커스', async () => {
    renderTabs()
    // 터미널은 사용자가 열 때 만든다
    fireEvent.click(screen.getByRole('button', { name: '터미널 열기' }))
    await vi.waitFor(() => expect(xterm.handlers.length).toBeGreaterThan(0))
    act(() => {
      xterm.handlers[0](new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true }))
    })
    expect(screen.getByRole('tab', { name: '터미널' })).toHaveFocus()
  })
})

// #120 기본·★기타 — 터미널 탭 줄이 있다. 기본은 작업 탭 줄을 감추므로 Ctrl+Shift+M 은 고른 터미널 탭 버튼으로 간다(AX)
describe('기본·★기타의 터미널 탭 (#120)', () => {
  const ETC: IssueTarget = { owner: 'o', repo: 'r', key: 'etc', number: null, title: '' }

  function renderFor(target: IssueTarget, path: string) {
    const id = worktreeId(target.owner, target.repo, target.key)
    useSetupStore.setState({ open: { [id]: { phase: 'ready', path, branch: '', pathChanged: false } } })
    return renderWithDeps(
      <TooltipProvider>
        <WorktreeProvider>
          <WorkTabs target={target} state={useSetupStore.getState().open[id]} />
        </WorktreeProvider>
      </TooltipProvider>,
      makeDeps({ api: createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) }) }),
    )
  }

  it.each([
    ['★기타', ETC, '/w/etc'],
    ['기본', DEFAULT_TARGET, '/home/u'],
  ])('AX %s: 터미널에서 Ctrl+Shift+M → 고른 터미널 탭 버튼으로 포커스', async (_, target, path) => {
    renderFor(target, path)
    fireEvent.click(screen.getByRole('button', { name: '터미널 열기' }))
    await vi.waitFor(() => expect(xterm.handlers.length).toBeGreaterThan(0))
    act(() => {
      xterm.handlers[0](new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true }))
    })
    expect(screen.getByRole('tab', { name: '터미널 1' })).toHaveFocus()
  })

  it('AC-02 기본은 작업 탭 줄(터미널·변경·파일·메모)을 감추고, 저장된 작업 탭과 관계없이 터미널만 보인다', () => {
    useUiStore.setState({ tab: 'files' })
    renderFor(DEFAULT_TARGET, '/home/u')
    expect(screen.queryByRole('tab', { name: '변경' })).toBeNull()
    expect(screen.queryByRole('tab', { name: '메모' })).toBeNull()
    expect(screen.getByTestId('terminal-tab').closest('[role="tabpanel"]')).not.toHaveAttribute('hidden')
    expect(screen.getByRole('button', { name: '터미널 열기' })).toBeInTheDocument()
  })
})

describe('AX-08 WorktreeSetupLog live region', () => {
  function renderLog() {
    return renderWithDeps(
      <WorktreeProvider>
        <WorktreeSetupLog target={T} />
      </WorktreeProvider>,
      makeDeps(),
    )
  }

  it('스크립트 없는 복사 실패도 완료 후 접힌 로그로 확인한다', async () => {
    useSetupStore.setState({ logs: { [ID]: [entry(1, { step: 'ignored', status: 'error', message: '복사 오류 상세' })] } })
    renderLog()
    expect(screen.getByRole('alert')).toHaveTextContent('복사하지 못했습니다')
    const button = screen.getByRole('button', { name: '준비 로그' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(button)
    expect(screen.getByText(/복사 오류 상세/)).toBeVisible()
  })

  it('진행 요약은 role=status, 접기 버튼은 aria-expanded', async () => {
    const user = userEvent.setup()
    useSetupStore.setState({ open: { [ID]: { phase: 'opening' } }, logs: { [ID]: [entry(1, { step: 'clone', status: 'start' })] } })
    renderLog()
    expect(screen.getByRole('status')).toHaveTextContent('worktree 준비 중')
    const toggle = screen.getByRole('button', { name: '준비 로그' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(toggle)
    // AX-31: 이름은 고정, 상태는 aria-expanded 로만
    expect(screen.getByRole('button', { name: '준비 로그' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: '접기' })).toBeNull()
    expect(screen.queryByRole('button', { name: '로그 보기' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '준비 로그' }))
    expect(screen.getByRole('button', { name: '준비 로그' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('준비 실패는 role=alert', () => {
    useSetupStore.setState({
      open: { [ID]: { phase: 'error', code: 'git_failed', message: 'fatal: boom' } },
      logs: { [ID]: [entry(1, { step: 'clone', status: 'error', message: 'fatal: boom' })] },
    })
    renderLog()
    expect(screen.getByRole('alert')).toHaveTextContent('준비 실패')
  })

  it('로그 없이 실패만 있어도 role=alert', () => {
    useSetupStore.setState({ open: { [ID]: { phase: 'error', code: 'git_failed', message: 'fatal: boom' } }, logs: {} })
    renderLog()
    expect(screen.getByRole('alert')).toHaveTextContent('fatal: boom')
  })

  it('스크립트 실패 요약은 role=alert', () => {
    useSetupStore.setState({
      script: { [ID]: { status: 'failed', exitCode: 3 } },
      logs: { [ID]: [entry(1, { step: 'script', status: 'error' })] },
    })
    renderLog()
    expect(screen.getByRole('alert')).toHaveTextContent('생성 후 스크립트 실패')
  })

  it('AX-20 요약 status 컨테이너는 role 이 바뀌지 않고, 실패하면 별도 alert 노드가 삽입된다', () => {
    useSetupStore.setState({ script: { [ID]: { status: 'running' } }, logs: { [ID]: [entry(1, { step: 'script', status: 'start' })] } })
    renderLog()
    const live = screen.getByRole('status')
    expect(live).toHaveTextContent('생성 후 스크립트 실행 중')
    expect(screen.queryByRole('alert')).toBeNull()

    act(() => {
      useSetupStore.setState({
        script: { [ID]: { status: 'failed', exitCode: 3 } },
        logs: { [ID]: [entry(1, { step: 'script', status: 'start' }), entry(2, { step: 'script', status: 'error' })] },
      })
    })
    // 같은 status 요소가 그대로 남고(role 불변) 비워지며, 실패 문구는 새 alert 노드에 있다
    expect(screen.getByRole('status')).toBe(live)
    expect(live).toBeEmptyDOMElement()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('생성 후 스크립트 실패(종료 코드 3)')
    expect(live).not.toContainElement(alert)

    act(() => {
      useSetupStore.setState({ script: { [ID]: { status: 'running' } } })
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toBe(live)
    expect(live).toHaveTextContent('생성 후 스크립트 실행 중')
  })
})

describe('CR-12 로그 줄 key 는 seq — 상한 slice 후에도 기존 줄 DOM 이 유지된다', () => {
  it(`${MAX_LOG_LINES}줄이 찬 뒤 한 줄이 더 와도 남은 줄의 DOM 노드를 재사용한다(인덱스 key 였다면 내용이 밀린다)`, () => {
    useSetupStore.setState({ open: { [ID]: { phase: 'opening' } }, logs: {} })
    const log = (message: string) => useSetupStore.getState().appendLog({ issueId: ID, step: 'clone', status: 'log', message })
    for (let i = 0; i < MAX_LOG_LINES; i++) log(`line-${i}`)
    renderWithDeps(
      <WorktreeProvider>
        <WorktreeSetupLog target={T} />
      </WorktreeProvider>,
      makeDeps(),
    )
    const last = screen.getByText(`line-${MAX_LOG_LINES - 1}`)
    const second = screen.getByText('line-1')

    act(() => log('line-new'))

    expect(screen.queryByText('line-0')).toBeNull()
    expect(screen.getByText('line-new')).toBeInTheDocument()
    // 같은 노드가 같은 내용으로 남아 있다
    expect(second).toBeInTheDocument()
    expect(second).toHaveTextContent(/^line-1$/)
    expect(last).toBeInTheDocument()
    expect(last).toHaveTextContent(new RegExp(`^line-${MAX_LOG_LINES - 1}$`))
  })
})

describe('CR-13(b) 접었다 다시 펼치면 맨 아래로 스크롤', () => {
  it('로그 패널만 맨 아래로 이동하고, 접힌 동안에는 작업 화면을 움직이지 않는다', async () => {
    const user = userEvent.setup()
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(480)
    useSetupStore.setState({ open: { [ID]: { phase: 'opening' } }, logs: { [ID]: [entry(1, { step: 'clone', status: 'start' })] } })
    renderWithDeps(
      <WorktreeProvider>
        <WorktreeSetupLog target={T} />
      </WorktreeProvider>,
      makeDeps(),
    )
    const toggle = screen.getByRole('button', { name: '준비 로그' })
    const panel = () => document.getElementById(toggle.getAttribute('aria-controls')!)
    try {
      expect(panel()?.scrollTop).toBe(480)
      await user.click(toggle)
      expect(panel()).toBeNull()
      height.mockReturnValue(840)
      await user.click(toggle)
      expect(panel()?.scrollTop).toBe(840)
      expect(panel()?.parentElement?.scrollTop).toBe(0)
    } finally {
      height.mockRestore()
    }
  })
})

describe('원격 터미널 방식(원격 호스트 대화상자의 "원격 터미널에 tmux 사용")', () => {
  const REMOTE_ID = `ssh:srv|${ID}`

  async function spawnRemote(useTmux: boolean, tmuxOnHost = true) {
    useHostsStore.setState({ probes: { srv: { platform: 'linux', home: '/home/dev', git: 'git', tmux: tmuxOnHost } }, useTmux })
    useSetupStore.setState({ open: { [REMOTE_ID]: { phase: 'ready', path: '/home/dev/w/42', branch: 'b', pathChanged: false } } })
    // 한 테스트에서 두 번 열 때 앞에서 연 터미널이 남지 않게
    useUiStore.setState({ panes: {}, startedTerminals: {}, terminalIds: {}, focusRequest: null })
    const fake = createFakeTauri()
    const r = renderWithDeps(
      <TooltipProvider>
        <HostScope alias="srv">
          <WorktreeProvider>
            <WorkTabs target={T} state={useSetupStore.getState().open[REMOTE_ID]} />
          </WorktreeProvider>
        </HostScope>
      </TooltipProvider>,
      makeDeps({ api: createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) }), tauri: fake.tauri }),
    )
    // 터미널은 사용자가 열 때 만든다
    fireEvent.click(screen.getByRole('button', { name: '터미널 열기' }))
    await vi.waitFor(() => expect(fake.tauri.ptySpawn).toHaveBeenCalledTimes(1))
    const remote = fake.tauri.ptySpawn.mock.calls[0][0].remote
    r.unmount()
    return remote
  }

  afterEach(() => useHostsStore.setState({ probes: {}, useTmux: false }))

  it('기본(꺼짐)은 원격에 tmux 가 있어도 일반 로그인 셸로 연다', async () => {
    expect(await spawnRemote(false)).toEqual({ host: 'srv', session: null, ephemeral: false })
  })

  it('켜면 전용 tmux 세션에 붙는다 — 원격에 tmux 가 없으면 로그인 셸', async () => {
    expect((await spawnRemote(true))?.session).toMatch(/^minmo-[0-9a-f]{10}$/)
    expect(await spawnRemote(true, false)).toEqual({ host: 'srv', session: null, ephemeral: false })
  })
})

describe('#116 [이슈] 탭', () => {
  const DETAIL = { number: 42, title: 'X', state: 'open' as const, htmlUrl: '', assignees: [], body: '' }

  /** 작업 탭을 GitHub fake 와 함께 렌더한다 — getIssue 는 이슈 번호별 본문을 돌려준다 */
  function renderIssueTabs(getIssue: GitHubClient['getIssue'] = async (_o, _r, number) => ({ ...DETAIL, number, body: `본문 ${number}` })) {
    const github = createFakeGitHub({ getIssue })
    const api = createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) })
    const ui = (target: IssueTarget) => (
      <TooltipProvider>
        <WorktreeProvider>
          <WorkTabs target={target} state={useSetupStore.getState().open[ID]} />
        </WorktreeProvider>
      </TooltipProvider>
    )
    const r = renderWithDeps(ui(T), makeDeps({ api, github }))
    return { github, ...r, rerenderWith: (target: IssueTarget) => r.rerender(ui(target)) }
  }

  it('EC-10 다른 탭을 보고 있으면 본문을 조회하지 않고, [이슈] 탭을 열 때 조회한다', async () => {
    const user = userEvent.setup()
    const { github } = renderIssueTabs()
    await flush()
    expect(github.getIssue).not.toHaveBeenCalled()
    await user.click(screen.getByRole('tab', { name: '이슈' }))
    await vi.waitFor(() => expect(github.getIssue).toHaveBeenCalledWith('o', 'r', 42))
  })

  it('EC-11 [이슈] 탭은 tabpanel "이슈" 와 연결되고 패널 tabIndex=-1, 내용 영역 tabIndex=0 + 포커스 링, 표는 포커스 가능한 가로 스크롤 영역', async () => {
    const user = userEvent.setup()
    renderIssueTabs(async () => ({ ...DETAIL, body: '| a | b |\n| --- | --- |\n| 1 | 2 |' }))
    const issueTab = screen.getByRole('tab', { name: '이슈' })
    await user.click(issueTab)
    const panel = screen.getByRole('tabpanel', { name: '이슈' })
    expect(issueTab.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel).toHaveAttribute('tabindex', '-1')
    const table = await within(panel).findByRole('table')
    const content = panel.querySelector('[tabindex="0"]')
    expect(content).not.toBeNull()
    expect(content?.className).toContain('focus-visible:outline-ring')
    const scroller = within(panel).getByRole('group', { name: '표: a, b' })
    expect(scroller).toHaveAttribute('tabindex', '0')
    expect(scroller).toContainElement(table)
    expect(content).toContainElement(scroller)
  })

  it('EC-12 다른 이슈로 바꾸면 바꾼 이슈의 본문을 보이고 이전 본문은 남지 않는다', async () => {
    const user = userEvent.setup()
    const { rerenderWith } = renderIssueTabs()
    await user.click(screen.getByRole('tab', { name: '이슈' }))
    expect(await screen.findByText('본문 42')).toBeInTheDocument()
    rerenderWith({ owner: 'o', repo: 'r', key: '43', number: 43, title: 'Y' })
    expect(await screen.findByText('본문 43')).toBeInTheDocument()
    expect(screen.queryByText('본문 42')).toBeNull()
  })
})

// #122 답변 모드의 터미널 패널(AX-A5) — 탭 목록 없이 터미널만, 이름 없는 tabpanel·끊긴 idref 가 없다
describe('#122 WorkTabs terminalOnly (답변 모드)', () => {
  function renderTerminalOnly(onExit = vi.fn()) {
    const api = createFakeApi({ getNotes: async () => ({ body: '', updatedAt: null }) })
    renderWithDeps(
      <TooltipProvider>
        <WorktreeProvider>
          <WorkTabs target={T} state={useSetupStore.getState().open[ID]} terminalOnly onExit={onExit} describedBy="answer-where" />
        </WorktreeProvider>
      </TooltipProvider>,
      makeDeps({ api }),
    )
    return { onExit }
  }

  it('AC-02 탭 목록이 없고 터미널만 보인다 — 터미널 영역은 tabpanel 이 아니다(이름 없는 tabpanel 없음, Tab 정지점 아님)', () => {
    renderTerminalOnly()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.queryAllByRole('tabpanel', { hidden: true })).toHaveLength(0)
    const panel = screen.getByTestId('terminal-tab').closest('[data-slot="tabs-content"]')
    expect(panel).not.toBeNull()
    expect(panel).not.toHaveAttribute('aria-labelledby')
    expect(panel).toHaveAttribute('tabindex', '-1')
  })

  it('EC-15 답변 모드에는 끊긴 idref 가 없다 — aria-labelledby·aria-controls 가 가리키는 요소가 모두 있다', () => {
    renderTerminalOnly()
    const refs = [...document.querySelectorAll('[aria-labelledby],[aria-controls]')].flatMap((el) => [el.getAttribute('aria-labelledby'), el.getAttribute('aria-controls')]).flatMap((v) => (v ? v.split(' ') : []))
    for (const id of refs) expect(document.getElementById(id), id).not.toBeNull()
    expect(screen.queryAllByRole('tabpanel', { hidden: true })).toHaveLength(0)
  })

  it('EC-15 터미널에서 Ctrl+Shift+M 은 탭 목록이 아니라 onExit(요약 카드 제목)으로 포커스를 옮긴다', async () => {
    const { onExit } = renderTerminalOnly()
    fireEvent.click(screen.getByRole('button', { name: '터미널 열기' }))
    await vi.waitFor(() => expect(xterm.handlers.length).toBeGreaterThan(0))
    act(() => {
      xterm.handlers[0](new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true }))
    })
    expect(onExit).toHaveBeenCalledTimes(1)
  })
})
