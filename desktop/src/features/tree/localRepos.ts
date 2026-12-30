// 직접 추가한 저장소(store/repos.ts)를 트리·기준 저장소 기록과 함께 다루는 동작.
import { normalizePath } from '@minmo/api-client'
import type { Platform } from '@minmo/api-client'
import { isDirectSession } from '@minmo/core'

import { aliasOfIssue, coreIdOf } from '../../app/host'
import type { TauriApi } from '../../lib/tauri'
import { useHostsStore } from '../../store/hosts'
import { LOCAL_OWNER, useReposStore } from '../../store/repos'
import { useSetupStore } from '../../store/setup'
import { useUiStore } from '../../store/ui'
import { fileDrafts, withDraftGuards } from '../files/fileDrafts'
import { endPanes } from '../terminal/endPanes'
import { leafIds } from '../terminal/panes'
import { baseName } from './verifyRepoFolder'

export const orgNodeId = (owner: string) => `org:${owner}`
export const repoNodeId = (owner: string, name: string) => `repo:${owner}/${name}`

/** 트리에서 그 저장소가 보이게 소유자·저장소 노드를 펼친다 */
export function revealRepo(owner: string, name: string) {
  const ui = useUiStore.getState()
  ui.setExpanded(orgNodeId(owner), true)
  ui.setExpanded(repoNodeId(owner, name), true)
}

/** 이 호스트에서 이미 로컬 저장소로 열어 둔 폴더면 그 id */
export function findLocalByPath(hostId: string, path: string, platform: Platform): string | undefined {
  const want = normalizePath(path, platform)
  return Object.entries(useReposStore.getState().local).find(([, r]) => r.hostId === hostId && normalizePath(r.path, platform) === want)?.[0]
}

/** 폴더를 로컬 저장소로 등록한다 — worktree 는 그 폴더(기준 저장소)에서 만든다 */
export function registerLocalRepo(hostId: string, top: string, plain = false): string {
  const id = useReposStore.getState().addLocal({ hostId, path: top, displayName: baseName(top) || top, ...(plain ? { plain } : {}) })
  if (!plain) useHostsStore.getState().setBaseRepo(hostId, LOCAL_OWNER, id, top)
  revealRepo(LOCAL_OWNER, id)
  return id
}

type Terminals = Pick<TauriApi, 'ptyFind' | 'ptyKill' | 'sshExec'>

function localScopes(id: string) {
  const ui = useUiStore.getState()
  const setup = useSetupStore.getState()
  const scopes = new Set([
    ...Object.keys(ui.worktreePathMap), ...Object.keys(ui.panes), ...Object.keys(setup.targets),
    ...Object.keys(setup.open), ...Object.keys(useReposStore.getState().sessionNames),
    ...(ui.selectedIssueId ? [ui.selectedIssueId] : []),
  ])
  return [...scopes].filter((key) => coreIdOf(key).startsWith(`${LOCAL_OWNER}/${id}#`))
}

// Why: 저장소 단위 변경은 모든 창의 초안을 확인한 다음 한 번에 끝낸다.
export async function withCleanScopes(ids: string[], apply: () => void) {
  const check = () => {
    const setup = useSetupStore.getState()
    for (const id of ids) {
      if (fileDrafts.snapshot(id).size > 0) throw new Error('저장하지 않은 파일이 있습니다. 파일 탭에서 저장하거나 변경을 취소한 뒤 다시 시도하세요.')
      if (setup.open[id]?.phase === 'opening' || setup.script[id]?.status === 'running') throw new Error('작업 폴더 준비가 끝난 뒤 다시 시도하세요.')
    }
  }
  check()
  await withDraftGuards(ids, async () => {
    check()
    apply()
  })
}

export function withLocalScopes(id: string, apply: (ids: string[]) => void) {
  const ids = localScopes(id)
  return withCleanScopes(ids, () => {
    if (localScopes(id).some((key) => !ids.includes(key))) throw new Error('열린 세션이 바뀌었습니다. 다시 시도하세요.')
    apply(ids)
  })
}

/**
 * 더 쓰지 않는 이슈 id 의 화면 상태를 정리한다 — 열린 터미널을 끝내고, 저장 안 한 편집 내용·열기 상태를 지우고, 선택을 푼다.
 * (작업 폴더 기록은 호출하는 쪽이 지우거나 옮긴다)
 */
export function forgetIssues(ids: string[], terminals?: Terminals) {
  const gone = new Set(ids)
  const ui = useUiStore.getState()
  for (const [pane, pty] of Object.entries(ui.terminalIds)) {
    if (gone.has(pane.slice(0, pane.lastIndexOf('::')))) void terminals?.ptyKill(pty).catch(() => undefined)
  }
  for (const id of ids) {
    fileDrafts.clearScope(id, new Map())
    const host = aliasOfIssue(id)
    const panes = ui.panes[id]
    if (!terminals || !host || !panes || !isDirectSession(id.split('#').at(-1)!)) continue
    const tmux = useHostsStore.getState().probes[host]?.tmux === true
    // Why: 앱 재시작 이후 화면에 열지 않은 원본 세션도 세션 키로 종료할 수 있다.
    void endPanes(terminals, { issueId: id, cwd: '', remote: { host, tmux } }, leafIds(panes.tree), panes.first, tmux)
  }
  useSetupStore.setState((s) => {
    const drop = <T>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).filter(([id]) => !gone.has(id)))
    return { targets: drop(s.targets), open: drop(s.open), script: drop(s.script), logs: drop(s.logs) }
  })
  if (ui.selectedIssueId !== null && gone.has(ui.selectedIssueId)) ui.selectIssue(null)
}

/** 목록에서만 뺀다 — 폴더·브랜치·작업 폴더·서버의 메모는 그대로 둔다. 열려 있던 그 저장소의 작업은 닫는다 */
export function unregisterLocalRepo(id: string, terminals?: Terminals) {
  return withLocalScopes(id, (ids) => {
    const repo = useReposStore.getState().local[id]
    if (!repo) return
    useHostsStore.getState().setBaseRepo(repo.hostId, LOCAL_OWNER, id, null)
    useReposStore.getState().setNickname(LOCAL_OWNER, id, null)
    forgetIssues(ids, terminals)
    const ui = useUiStore.getState()
    for (const key of ids) ui.removeWorktree(key)
    useReposStore.getState().removeLocal(id)
  })
}

/** GitHub 저장소를 목록에 더하고, 폴더를 알면 기준 저장소로 지정한다 */
export function registerGitHubRepo(owner: string, name: string, base?: { hostId: string; path: string }) {
  useReposStore.getState().addGitHub(owner, name)
  if (base) useHostsStore.getState().setBaseRepo(base.hostId, owner, name, base.path)
  revealRepo(owner, name)
}
