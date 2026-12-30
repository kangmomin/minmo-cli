// worktree 서비스 (F-03·F-08·F-09) — fake tauri 위의 git 시뮬레이터로 검증
// 근거: AC-05~07, AC-14, AC-16, EC-08~10, EC-15, EC-16, EC-19, EC-21, EC-23, EC-24,
//       Frontend Plan worktree.ts 규칙(로컬 브랜치 재사용·prune·repo mutex·중복 요청·etc 충돌·_main 비repo 중단·PTY 선종료)
import { describe, expect, it, vi } from 'vitest'

import type { Effective, SettingsValues } from '@minmo/api-client'

import { createFakeHost, deferred, fail, flush, ok } from './testing'
import type { CmdResult, RunOptions, ScriptRunResult } from './host'
import {
  applyBaseDir,
  createWorktreeService,
  ignoredCopyNames,
  ignoredPathsToCopy,
  isAbsoluteFor,
  issuePaths,
  localFilesDir,
  resolveFromMain,
  scriptFor,
  sparseDirs,
  worktreeId,
} from './worktree'
import type { IssueTarget, SetupLogEvent, WorktreeEntry } from './worktree'

const HOME = '/home/u'
const MAIN = '/home/u/minmo-workspaces/MyOrg/Repo-A/_main'
const WT42 = '/home/u/minmo-workspaces/MyOrg/Repo-A/issue--42-add-login'
const BR42 = 'issue/42-add-login'

const ISSUE42: IssueTarget = { owner: 'MyOrg', repo: 'Repo-A', key: '42', number: 42, title: 'Add login' }
const ISSUE43: IssueTarget = { owner: 'MyOrg', repo: 'Repo-A', key: '43', number: 43, title: 'Fix bug' }
const ETC: IssueTarget = { owner: 'MyOrg', repo: 'Repo-A', key: 'etc', number: null, title: '' }
const ID42 = worktreeId('MyOrg', 'Repo-A', '42')

const DEFAULTS: SettingsValues = {
  branchTemplate: 'issue/{number}-{slug}',
  etcBranchName: 'etc',
  worktreePath: '~/minmo-workspaces/{owner}/{repo}/{branch}',
  mainClonePath: '~/minmo-workspaces/{owner}/{repo}/_main',
  postCreateScript: '',
  sparsePaths: '',
  postCreateScriptPosix: '',
  ignoredCopyExclude: 'off',
}

const effective = (v: Partial<SettingsValues> = {}): Effective => ({
  values: { ...DEFAULTS, ...v },
  sources: { branchTemplate: 'global', etcBranchName: 'global', worktreePath: 'global', mainClonePath: 'global', postCreateScript: 'global', sparsePaths: 'global', postCreateScriptPosix: 'global', ignoredCopyExclude: 'global' },
})

// ── git 시뮬레이터 ───────────────────────────────────────────────
type Sim = {
  existing: Set<string>
  mainIsRepo: boolean
  local: Set<string>
  remote: Set<string>
  worktrees: Map<string, string>
  dirty: string[]
  unpushed: number
  failClone?: string
  failFetch?: string
  failWorktreeAdd?: string
  failSparse?: string
  holdFetch?: Promise<void>
  /** origin 원격이 없는 저장소(새 로컬 프로젝트) */
  noOrigin?: boolean
  /** 메인 저장소가 체크아웃한 브랜치 */
  head?: string
  /** origin/HEAD 가 없는 저장소 */
  noOriginHead?: boolean
  /** 메인 저장소가 체크아웃된 일반 저장소(로컬·기준 저장소). 기본은 bare(_main) */
  mainCheckedOut?: boolean
  /** 폴더별 `ls-files --others --ignored --directory -z` 출력 */
  ignored?: Record<string, string>
  /** worktree 경로별 HEAD 와 그 커밋 시각 */
  heads?: Record<string, [string, number]>
  failLsFiles?: string
  /** 새 worktree 의 .gitignore 로는 무시되지 않는 경로(브랜치마다 규칙이 다른 경우) */
  notIgnoredInNew?: string[]
  failCheckIgnore?: string
  /** `rev-parse --is-bare-repository` 실패 stderr */
  failBare?: string
}

const HASH = 'abc1234def5678abc1234def5678abc1234def56'

/** `-C <path>` 를 제거하고 [args, cwd] 반환 */
function normalize(args: string[], opts?: RunOptions): [string[], string | undefined] {
  const a = [...args]
  let cwd = opts?.cwd
  const i = a.indexOf('-C')
  if (i >= 0) {
    cwd = a[i + 1]
    a.splice(i, 2)
  }
  return [a, cwd]
}

function refExists(sim: Sim, a: string[]): boolean | undefined {
  for (const x of a) {
    let m = /^refs\/heads\/(.+)$/.exec(x)
    if (m) return sim.local.has(m[1])
    m = /^refs\/remotes\/origin\/(.+)$/.exec(x)
    if (m) return sim.remote.has(m[1])
    m = /^origin\/(.+)$/.exec(x)
    if (m) return sim.remote.has(m[1])
  }
  return undefined
}

async function simGit(sim: Sim, args: string[], opts?: RunOptions): Promise<CmdResult> {
  const [a, cwd] = normalize(args, opts)
  if (a[0] === '-c') a.splice(0, 2) // git -c key=value <명령>
  const positional = (from: number) => a.slice(from).filter((x) => !x.startsWith('-'))
  switch (a[0]) {
    case 'clone': {
      const target = a[a.length - 1]
      sim.existing.add(target) // 실패해도 부분 디렉터리가 남는 상황을 재현
      if (sim.failClone) return fail(sim.failClone, 128)
      if (target === MAIN) sim.mainIsRepo = true
      return ok()
    }
    case 'rev-parse': {
      if (a.includes('--show-toplevel') && a.includes('HEAD') && cwd) return ok(`${cwd}\n${MAIN}/.git\n${sim.heads?.[cwd]?.[0] ?? HASH}\n`)
      if (a.includes('--is-bare-repository')) return sim.failBare ? fail(sim.failBare, 128) : ok(sim.mainCheckedOut ? 'false\n' : 'true\n')
      if (a.includes('--git-dir')) {
        return cwd === MAIN && sim.existing.has(MAIN) && sim.mainIsRepo ? ok('.git\n') : fail('fatal: not a git repository', 128)
      }
      const r = refExists(sim, a)
      if (r !== undefined) return r ? ok(HASH + '\n') : fail('', 1)
      if (a.includes('--verify')) {
        const name = positional(1)[0]
        if (name && name !== 'HEAD') return sim.local.has(name) ? ok(HASH + '\n') : fail('', 1)
      }
      return ok(HASH + '\n')
    }
    case 'show-ref': {
      const r = refExists(sim, a)
      return r ? ok(`${HASH} x\n`) : fail('', 1)
    }
    case 'ls-remote': {
      const pats = positional(1).filter((x) => x !== 'origin')
      const lines = [...sim.remote]
        .filter((b) => pats.length === 0 || pats.some((p) => p === b || p === `refs/heads/${b}`))
        .map((b) => `${HASH}\trefs/heads/${b}`)
      return ok(lines.join('\n'))
    }
    case 'update-ref': {
      if (a.includes('-d') && a.at(-1) === HASH) sim.local.delete(a.at(-2)!.slice('refs/heads/'.length))
      return ok()
    }
    case 'branch': {
      if (a.includes('-d') || a.includes('-D')) {
        for (const b of positional(1)) sim.local.delete(b)
        return ok()
      }
      if (a.includes('--list') || a.includes('-l')) {
        const remote = a.includes('-r')
        const pats = positional(1)
        const src = remote ? [...sim.remote].map((b) => `origin/${b}`) : [...sim.local]
        return ok(src.filter((b) => pats.length === 0 || pats.includes(b)).map((b) => `  ${b}`).join('\n'))
      }
      const [name] = positional(1)
      if (name) sim.local.add(name)
      return ok()
    }
    case 'fetch': {
      if (sim.holdFetch) {
        const h = sim.holdFetch
        sim.holdFetch = undefined
        await h
      }
      return sim.failFetch ? fail(sim.failFetch, 128) : ok()
    }
    case 'worktree': {
      const sub = a[1]
      if (sub === 'prune') return ok()
      if (sub === 'list') {
        const main = sim.mainIsRepo && sim.existing.has(MAIN) ? (sim.mainCheckedOut ? `worktree ${MAIN}\nHEAD ${HASH}\nbranch refs/heads/main\n` : `worktree ${MAIN}\nbare\n`) : ''
        const rest = [...sim.worktrees.entries()].map(([p, b]) => `worktree ${p}\nHEAD ${sim.heads?.[p]?.[0] ?? HASH}\nbranch refs/heads/${b}\n`)
        return ok([main, ...rest].filter(Boolean).join('\n'))
      }
      if (sub === 'add') {
        const rest = a.slice(2)
        let newBranch: string | undefined
        const pos: string[] = []
        for (let i = 0; i < rest.length; i++) {
          const x = rest[i]
          if (x === '-b' || x === '-B') newBranch = rest[++i]
          else if (!x.startsWith('-')) pos.push(x)
        }
        const [path, commitish] = pos
        sim.existing.add(path)
        if (sim.failWorktreeAdd) return fail(sim.failWorktreeAdd, 128)
        const branch = newBranch ?? commitish
        sim.worktrees.set(path, branch)
        if (newBranch) sim.local.add(newBranch)
        return ok()
      }
      if (sub === 'remove') {
        const path = positional(2).at(-1)!
        sim.worktrees.delete(path)
        sim.existing.delete(path)
        return ok()
      }
      return ok()
    }
    case 'remote':
      return sim.noOrigin ? fail("error: No such remote 'origin'", 2) : ok('https://github.com/MyOrg/Repo-A.git\n')
    case 'symbolic-ref':
      if (a.includes('HEAD')) return ok(`${a.includes('--short') ? '' : 'refs/heads/'}${sim.head ?? 'main'}\n`)
      return sim.noOrigin || sim.noOriginHead ? fail('fatal: ref refs/remotes/origin/HEAD is not a symbolic ref', 128) : ok('origin/main\n')
    case 'sparse-checkout':
      return sim.failSparse ? fail(sim.failSparse, 128) : ok()
    case 'status': {
      if (a.some((x) => x === '--porcelain=v2' || x === '--porcelain=2')) {
        return ok(
          sim.dirty.map((l) => (l.startsWith('??') ? `? ${l.slice(3)}` : `1 ${l.slice(0, 2).replace(/ /g, '.')} N... 100644 100644 100644 ${HASH} ${HASH} ${l.slice(3)}`)).join('\n'),
        )
      }
      return ok(sim.dirty.join('\n'))
    }
    case 'rev-list':
      return ok(`${sim.unpushed}\n`)
    case 'ls-files':
      return sim.failLsFiles ? fail(sim.failLsFiles, 128) : ok(sim.ignored?.[cwd ?? ''] ?? '')
    case 'check-ignore': {
      if (sim.failCheckIgnore) return fail(sim.failCheckIgnore, 128)
      const hit = a.slice(a.indexOf('--') + 1).filter((x) => !sim.notIgnoredInNew?.includes(x))
      return hit.length > 0 ? ok(hit.join('\n') + '\n') : fail('', 1)
    }
    case 'log':
      return ok(Object.values(sim.heads ?? {}).map(([h, t]) => `${h} ${t}`).join('\n'))
    default:
      return ok()
  }
}

// ── 조립 ─────────────────────────────────────────────────────────
type SetupOpts = {
  sim?: Partial<Sim>
  mainExists?: boolean
  original?: string
  values?: Partial<SettingsValues>
  home?: string
  platform?: 'linux' | 'win32' | 'darwin'
  scriptRun?: (req: { runId: string; cwd: string; script: string; env: Record<string, string> }) => Promise<ScriptRunResult>
  scriptCancel?: (runId: string) => Promise<void>
  entries?: [string, WorktreeEntry][]
  onReady?: (issueId: string, entry: WorktreeEntry) => void
  copyTree?: (src: string, dst: string) => Promise<number>
  copyPaths?: (src: string, dst: string, rels: string[], skipNames: string[]) => Promise<number>
  localDirFor?: (main: string) => string | undefined
  defaultBranch?: (owner: string, repo: string) => Promise<string>
  baseDir?: string
  repoNickname?: (owner: string, repo: string) => string | undefined
}

function setup(o: SetupOpts = {}) {
  const sim: Sim = {
    existing: new Set(),
    mainIsRepo: false,
    local: new Set(),
    remote: new Set(['main']),
    worktrees: new Map(),
    dirty: [],
    unpushed: 0,
    ...o.sim,
  }
  if (o.mainExists) {
    sim.existing.add(MAIN)
    sim.mainIsRepo = o.sim?.mainIsRepo ?? true
  }
  const tauri = createFakeHost({
    gitRun: (args, opts) => simGit(sim, args, opts),
    pathExists: async (p) => sim.existing.has(p),
    removeDir: async (p) => {
      sim.existing.delete(p)
    },
    ...(o.scriptRun ? { scriptRun: o.scriptRun } : {}),
    ...(o.scriptCancel ? { scriptCancel: o.scriptCancel } : {}),
    ...(o.copyTree ? { copyTree: o.copyTree } : {}),
    ...(o.copyPaths ? { copyPaths: o.copyPaths } : {}),
  })
  const store = new Map<string, WorktreeEntry>(o.entries ?? [])
  const pathStore = {
    get: vi.fn((id: string) => store.get(id)),
    set: vi.fn((id: string, e: WorktreeEntry) => {
      store.set(id, e)
    }),
    delete: vi.fn((id: string) => {
      store.delete(id)
    }),
  }
  const getEffective = vi.fn(async (_o: string, _r: string) => effective(o.values))
  const defaultBranch = vi.fn(o.defaultBranch ?? (async (_o: string, _r: string) => 'main'))
  const logs: SetupLogEvent[] = []
  let n = 0
  const svc = createWorktreeService({
    tauri,
    getEffective,
    originalFolder: async () => o.original,
    defaultBranch,
    pathStore,
    home: o.home ?? HOME,
    platform: o.platform ?? 'linux',
    onLog: (e) => logs.push(e),
    onReady: o.onReady,
    newRunId: () => `run-${++n}`,
    ...(o.localDirFor ? { localDirFor: o.localDirFor } : {}),
    ...(o.baseDir ? { baseDir: () => o.baseDir } : {}),
    ...(o.repoNickname ? { repoNickname: o.repoNickname } : {}),
  })
  const cmds = () => tauri.gitRun.mock.calls.map(([args, opts]) => normalize(args, opts)[0])
  const find = (pred: (a: string[]) => boolean) => cmds().filter(pred)
  const isAdd = (a: string[]) => a[0] === 'worktree' && a[1] === 'add'
  const isRemove = (a: string[]) => a[0] === 'worktree' && a[1] === 'remove'
  const indexOf = (pred: (a: string[]) => boolean) => cmds().findIndex(pred)
  /** gitRun 호출 중 pred 를 만족하는 첫 호출의 전역 호출 순서 */
  const callOrder = (pred: (a: string[]) => boolean) => {
    const i = indexOf(pred)
    return i < 0 ? Infinity : tauri.gitRun.mock.invocationCallOrder[i]
  }
  /** 브랜치 b 를 새로 만든 호출의 시작점 (worktree add -b / branch b <start>) */
  const creation = (b: string): { start?: string } | null => {
    for (const a of cmds()) {
      if (isAdd(a)) {
        const i = a.findIndex((x) => x === '-b' || x === '-B')
        if (i >= 0 && a[i + 1] === b) {
          const pos = a.slice(2).filter((x, j, arr) => !x.startsWith('-') && arr[j - 1] !== '-b' && arr[j - 1] !== '-B')
          return { start: pos[1] }
        }
      }
      if (a[0] === 'branch' && !a.some((x) => ['-d', '-D', '--list', '-l'].includes(x))) {
        const pos = a.slice(1).filter((x) => !x.startsWith('-'))
        if (pos[0] === b) return { start: pos[1] }
      }
    }
    return null
  }
  return { sim, tauri, svc, store, pathStore, getEffective, defaultBranch, logs, cmds, find, isAdd, isRemove, indexOf, callOrder, creation }
}

describe('원본과 이슈 없는 세션', () => {
  const original = { ...ETC, key: 'original-abcdef012345', title: '실험 1' }

  it('첫 원본 세션만 bare의 기본 브랜치를 체크아웃하고 다음 세션에 같은 폴더를 제공한다', async () => {
    const t = setup({ values: { postCreateScriptPosix: 'do-not-run' }, sim: { local: new Set(['main']) } })
    const [first, second] = await Promise.all([t.svc.openIssue(original), t.svc.openIssue({ ...original, key: 'original-abcdef012346' })])
    expect(first).toMatchObject({ created: true, path: MAIN.replace('_main', '_original'), branch: 'main' })
    expect(second).toMatchObject({ created: false, path: first.path, branch: first.branch })
    expect(t.find(t.isAdd)).toHaveLength(1)
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
    expect(t.pathStore.set).not.toHaveBeenCalled()
    await expect(t.svc.deleteWorktree(original, { confirmed: true })).rejects.toThrow('원본 폴더')
    expect(t.find(t.isRemove)).toEqual([])
  })

  it('기존 원본의 현재 브랜치를 전환하지 않고 서버와 연결되지 않아도 연다', async () => {
    const t = setup({ mainExists: true, original: MAIN, sim: { mainCheckedOut: true, head: 'my-work' } })
    expect(await t.svc.openIssue(original)).toMatchObject({ created: false, path: MAIN, branch: 'my-work' })
    expect(t.getEffective).not.toHaveBeenCalled()
    expect(t.find((a) => !['rev-parse', 'symbolic-ref'].includes(a[0]))).toEqual([])
  })

  it('일반 폴더를 사용할 때 Git 명령과 스크립트를 실행하지 않는다', async () => {
    const t = setup({ original: '/abc' })
    for (const key of ['folder-abcdef012345', 'folder-original-abcdef012346']) {
      const target = { ...original, key }
      expect(await t.svc.openIssue(target)).toMatchObject({ created: false, path: '/abc', branch: '' })
      await expect(t.svc.rerunScript(target)).rejects.toThrow('원본 폴더')
      await expect(t.svc.deleteWorktree(target)).rejects.toThrow('원본 폴더')
    }
    expect(t.cmds()).toEqual([])
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
  })

  it('같은 제목, 브랜치·키가 없는 템플릿에서도 각 세션을 별도 작업 폴더에 연다', async () => {
    const t = setup({ values: { worktreePath: '~/projects/{repo}/scratch' } })
    const target = { ...original, key: 'session-abcdef012345', title: '../제목 @{}' }
    const a = await t.svc.openIssue(target)
    const b = await t.svc.openIssue({ ...target, key: 'session-abcdef012346' })
    expect(a.branch).toBe('minmo/session-abcdef012345')
    expect(a.path).toBe('/home/u/projects/Repo-A/scratch/session-abcdef012345')
    expect(b.branch).not.toBe(a.branch)
    expect(b.path).not.toBe(a.path)
    expect(t.find(t.isAdd)).toHaveLength(2)
  })
})

// ── 이슈 열기 ────────────────────────────────────────────────────
describe('openIssue — AC-05 전역 기본 설정, 미clone 저장소', () => {
  it('_main clone → 브랜치 issue/42-add-login 생성(default_branch 기준) → worktree issue--42-add-login', async () => {
    const t = setup()
    const res = await t.svc.openIssue(ISSUE42)

    expect(t.getEffective).toHaveBeenCalledWith('MyOrg', 'Repo-A')
    const clone = t.find((a) => a[0] === 'clone')
    expect(clone).toHaveLength(1)
    expect(clone[0].at(-1)).toBe(MAIN)

    const adds = t.find(t.isAdd)
    expect(adds).toHaveLength(1)
    expect(adds[0]).toContain(WT42)
    expect(t.creation(BR42)?.start).toMatch(/^(origin\/)?main$/)

    expect(res).toMatchObject({ issueId: ID42, path: WT42, branch: BR42, created: true, pathChanged: false })
    expect(res.script.status).toBe('skipped')
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
    expect(t.pathStore.set).toHaveBeenCalledWith(ID42, { path: WT42, branch: BR42, main: MAIN })
  })

  it('순서: clone → fetch → worktree prune → worktree add', async () => {
    const t = setup()
    await t.svc.openIssue(ISSUE42)
    const iClone = t.indexOf((a) => a[0] === 'clone')
    const iFetch = t.indexOf((a) => a[0] === 'fetch')
    const iPrune = t.indexOf((a) => a[0] === 'worktree' && a[1] === 'prune')
    const iAdd = t.indexOf(t.isAdd)
    expect(iClone).toBeGreaterThanOrEqual(0)
    expect(iClone).toBeLessThan(iFetch)
    expect(iFetch).toBeLessThan(iPrune)
    expect(iPrune).toBeLessThan(iAdd)
  })

  it('setup 로그에 단계 이벤트를 남긴다', async () => {
    const t = setup()
    await t.svc.openIssue(ISSUE42)
    const steps = new Set(t.logs.map((l) => l.step))
    expect(steps).toContain('clone')
    expect(steps).toContain('worktree')
    expect(t.logs.every((l) => l.issueId === ID42)).toBe(true)
  })
})

describe('openIssue — 브랜치 결정 (로컬 → 원격 추적 → default_branch)', () => {
  it('EC-08 원격에 같은 브랜치 있으면 새로 만들지 않고 origin/<branch> 를 추적', async () => {
    const t = setup({ mainExists: true, sim: { remote: new Set(['main', BR42]) } })
    await t.svc.openIssue(ISSUE42)
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
    expect(t.creation(BR42)?.start).toMatch(new RegExp(`^(refs/remotes/)?origin/${BR42}$`))
    expect(t.find(t.isAdd)[0]).toContain(WT42)
  })

  it('로컬 브랜치가 있으면(원격에도 있어도) 재사용 — 새 브랜치 생성 없음', async () => {
    const t = setup({ mainExists: true, sim: { local: new Set([BR42]), remote: new Set(['main', BR42]) } })
    const res = await t.svc.openIssue(ISSUE42)
    expect(t.creation(BR42)).toBeNull()
    const add = t.find(t.isAdd)[0]
    expect(add).toContain(WT42)
    expect(add).toContain(BR42)
    expect(res.branch).toBe(BR42)
  })

  it('etc 브랜치 충돌: 렌더 결과가 etcBranchName 과 같으면 열기 중단', async () => {
    const t = setup({ mainExists: true, values: { branchTemplate: 'feat/{number}', etcBranchName: 'feat/42' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'branch_conflicts_etc' })
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('AC-13 연계: effective branchTemplate feat/{number} → 브랜치 feat/42', async () => {
    const t = setup({ mainExists: true, values: { branchTemplate: 'feat/{number}' } })
    const res = await t.svc.openIssue(ISSUE42)
    expect(res.branch).toBe('feat/42')
    expect(res.path).toBe('/home/u/minmo-workspaces/MyOrg/Repo-A/feat--42')
  })
})

describe('openIssue — AC-06 기존 worktree 전환 / EC-24 경로 변경', () => {
  it('AC-06 이미 worktree 가 있으면 생성·스크립트 없이 전환', async () => {
    const t = setup({
      mainExists: true,
      values: { postCreateScriptPosix: 'npm ci' },
      sim: { worktrees: new Map([[WT42, BR42]]), local: new Set([BR42]) },
      entries: [[ID42, { path: WT42, branch: BR42 }]],
    })
    t.sim.existing.add(WT42)
    const res = await t.svc.openIssue(ISSUE42)
    expect(res).toMatchObject({ path: WT42, branch: BR42, created: false, pathChanged: false })
    expect(res.script.status).toBe('skipped')
    expect(t.find(t.isAdd)).toHaveLength(0)
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
  })

  it('EC-24 설정 경로가 바뀌어도 기존 worktree 는 이동하지 않고 "경로 변경됨" 표시', async () => {
    const OLD = '/home/u/old-place/MyOrg/Repo-A/issue--42-add-login'
    const t = setup({
      mainExists: true,
      sim: { worktrees: new Map([[OLD, BR42]]), local: new Set([BR42]) },
      entries: [[ID42, { path: OLD, branch: BR42 }]],
    })
    t.sim.existing.add(OLD)
    const res = await t.svc.openIssue(ISSUE42)
    expect(res).toMatchObject({ path: OLD, created: false, pathChanged: true })
    expect(t.find(t.isAdd)).toHaveLength(0)
    expect(t.find(t.isRemove)).toHaveLength(0)
  })
})

describe('openIssue — AC-07 ★기타', () => {
  it('브랜치 = etcBranchName, 경로 {branch}=etc', async () => {
    const t = setup({ mainExists: true })
    const res = await t.svc.openIssue(ETC)
    expect(res.branch).toBe('etc')
    expect(res.path).toBe('/home/u/minmo-workspaces/MyOrg/Repo-A/etc')
    expect(t.find(t.isAdd)[0]).toContain('/home/u/minmo-workspaces/MyOrg/Repo-A/etc')
    expect(t.pathStore.set).toHaveBeenCalledWith(worktreeId('MyOrg', 'Repo-A', 'etc'), { path: res.path, branch: 'etc', main: MAIN })
  })

  it('etcBranchName 설정값을 따른다', async () => {
    const t = setup({ mainExists: true, values: { etcBranchName: 'scratch' } })
    const res = await t.svc.openIssue(ETC)
    expect(res.branch).toBe('scratch')
  })
})

describe('openIssue — 중단 조건', () => {
  it('EC-09 경로가 이미 있지만 git 에 등록되지 않음 → 생성 중단, 경로 표시, 아무것도 지우지 않음', async () => {
    const t = setup({ mainExists: true })
    t.sim.existing.add(WT42)
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'path_exists_unregistered', path: WT42 })
    expect(t.find(t.isAdd)).toHaveLength(0)
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
    expect(t.sim.existing.has(WT42)).toBe(true)
  })

  it('_main 경로가 있는데 git repo 가 아님 → 삭제 없이 중단·안내 (clone 하지 않음)', async () => {
    const t = setup({ mainExists: true, sim: { mainIsRepo: false } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'main_not_repo' })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
    expect(t.find(t.isAdd)).toHaveLength(0)
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
  })

  it('EC-23 해석된 worktree 경로가 메인 clone 하위(Windows 대소문자 무시) → 중단', async () => {
    const t = setup({
      home: 'C:\\Users\\X',
      platform: 'win32',
      values: { mainClonePath: '~/ws/{owner}/{repo}/_main', worktreePath: '~/WS/{owner}/{repo}/_MAIN/{key}' },
    })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'overlaps_main_clone' })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('EC-23 worktree 경로 == 메인 clone 경로 → 중단', async () => {
    const t = setup({ values: { worktreePath: '~/minmo-workspaces/{owner}/{repo}/_main', mainClonePath: '~/minmo-workspaces/{owner}/{repo}/_main' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'overlaps_main_clone' })
    expect(t.find(t.isAdd)).toHaveLength(0)
  })
})

describe('openIssue — EC-10 부분 실패 정리: 이번 실행이 새로 만든 경로만', () => {
  it('clone 네트워크 실패 → stderr 로그, 소유권이 불명확한 폴더 유지, worktree·스크립트 없음', async () => {
    const stderr = "fatal: unable to access 'https://github.com/MyOrg/Repo-A.git/': Could not resolve host: github.com"
    const t = setup({ sim: { failClone: stderr }, values: { postCreateScriptPosix: 'npm ci' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'git_failed' })
    expect(t.logs.some((l) => l.status === 'error' && (l.message ?? '').includes('Could not resolve host'))).toBe(true)
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
    expect(t.find(t.isAdd)).toHaveLength(0)
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
    expect(t.pathStore.set).not.toHaveBeenCalled()
  })

  it('기존 _main 에서 fetch 실패 → 기존 경로는 지우지 않음', async () => {
    const t = setup({ mainExists: true, sim: { failFetch: 'fatal: unable to access: Could not resolve host' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'git_failed' })
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
    expect(t.sim.existing.has(MAIN)).toBe(true)
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('worktree add 실패 → 다른 창에서 만들었을 수 있는 경로와 기존 _main 보존', async () => {
    const t = setup({ mainExists: true, sim: { failWorktreeAdd: 'fatal: could not create leading directories' }, values: { postCreateScriptPosix: 'npm ci' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'git_failed' })
    expect(t.tauri.removeDir).not.toHaveBeenCalledWith(WT42)
    expect(t.tauri.removeDir).not.toHaveBeenCalledWith(MAIN)
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
    expect(t.pathStore.set).not.toHaveBeenCalled()
  })
})

describe('openIssue — 동시성 (repo mutex · 이슈별 중복 제거)', () => {
  it('같은 이슈 동시 요청 → 한 번만 생성하고 같은 결과', async () => {
    const t = setup({ mainExists: true })
    const [a, b] = await Promise.all([t.svc.openIssue(ISSUE42), t.svc.openIssue(ISSUE42)])
    expect(a).toEqual(b)
    expect(t.find(t.isAdd)).toHaveLength(1)
    expect(t.getEffective).toHaveBeenCalledTimes(1)
  })

  it('같은 저장소의 다른 이슈는 직렬화 — 앞 작업의 git 이 끝나기 전 다음 이슈는 fetch 하지 않음', async () => {
    const hold = deferred<void>()
    const t = setup({ mainExists: true, sim: { holdFetch: hold.promise } })
    const p1 = t.svc.openIssue(ISSUE42)
    const p2 = t.svc.openIssue(ISSUE43)
    await flush(10)
    expect(t.find((a) => a[0] === 'fetch')).toHaveLength(1)
    expect(t.find(t.isAdd)).toHaveLength(0)
    hold.resolve()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.branch).toBe(BR42)
    expect(r2.branch).toBe('issue/43-fix-bug')
    expect(t.find(t.isAdd)).toHaveLength(2)
  })
})

describe('openIssue — 생성 후 스크립트 OS 분리 (v2.7)', () => {
  it('Windows 는 postCreateScript(PowerShell), 그 외는 postCreateScriptPosix(sh) 를 실행한다', async () => {
    const values = { postCreateScript: 'npm.cmd ci', postCreateScriptPosix: 'npm ci' }
    const linux = setup({ values })
    await linux.svc.openIssue(ISSUE42)
    expect(linux.tauri.scriptRun.mock.calls[0][0].script).toBe('npm ci')
    expect(scriptFor(values, 'darwin')).toBe('npm ci')
    expect(scriptFor(values, 'win32')).toBe('npm.cmd ci')
  })

  it('이 OS 용 스크립트가 비어 있으면 다른 OS 스크립트를 대신 돌리지 않는다', async () => {
    const t = setup({ values: { postCreateScript: 'npm.cmd ci', postCreateScriptPosix: '' } })
    const res = await t.svc.openIssue(ISSUE42)
    expect(res.script.status).toBe('skipped')
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
  })
})

describe('openIssue — 생성 후 스크립트 (AC-16, EC-19, EC-21)', () => {
  it('AC-16 worktree add 뒤 worktree cwd 에서 1회 실행, MINMO_* env 주입, 성공 → succeeded', async () => {
    const t = setup({ mainExists: true, values: { postCreateScriptPosix: 'npm ci' } })
    const res = await t.svc.openIssue(ISSUE42)
    expect(t.tauri.scriptRun).toHaveBeenCalledTimes(1)
    expect(t.tauri.scriptRun.mock.calls[0][0]).toMatchObject({
      cwd: WT42,
      script: 'npm ci',
      env: expect.objectContaining({
        MINMO_OWNER: 'MyOrg',
        MINMO_REPO: 'Repo-A',
        MINMO_BRANCH: BR42,
        MINMO_ISSUE_KEY: '42',
        MINMO_ISSUE_NUMBER: '42',
        MINMO_WORKTREE: WT42,
        MINMO_MAIN_CLONE: MAIN,
        MINMO_DEFAULT_BRANCH: 'main',
      }),
    })
    expect(t.tauri.scriptRun.mock.invocationCallOrder[0]).toBeGreaterThan(t.callOrder(t.isAdd))
    expect(res.script).toEqual({ status: 'succeeded', exitCode: 0 })
  })

  it('EC-19 종료 코드 ≠ 0 → worktree 유지, failed + exitCode, 이슈는 열림', async () => {
    const t = setup({ mainExists: true, values: { postCreateScriptPosix: 'exit 3' }, scriptRun: async () => ({ exitCode: 3, cancelled: false }) })
    const res = await t.svc.openIssue(ISSUE42)
    expect(res).toMatchObject({ path: WT42, created: true, script: { status: 'failed', exitCode: 3 } })
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
    expect(t.pathStore.set).toHaveBeenCalledWith(ID42, { path: WT42, branch: BR42, main: MAIN })
  })

  it('EC-21 실행 중 취소 → scriptCancel(runId), cancelled, worktree 유지', async () => {
    const run = deferred<ScriptRunResult>()
    const t = setup({
      mainExists: true,
      values: { postCreateScriptPosix: 'sleep 100' },
      scriptRun: () => run.promise,
      scriptCancel: async () => run.resolve({ exitCode: null, cancelled: true }),
    })
    const p = t.svc.openIssue(ISSUE42)
    await vi.waitFor(() => expect(t.tauri.scriptRun).toHaveBeenCalled())
    await t.svc.cancelSetup(ISSUE42)
    const res = await p
    expect(t.tauri.scriptCancel).toHaveBeenCalledWith(t.tauri.scriptRun.mock.calls[0][0].runId)
    expect(res.script.status).toBe('cancelled')
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
  })

  it('A-14 스크립트는 생성 시 1회만 — 기존 worktree 재열기는 실행하지 않음, [다시 실행]은 수동', async () => {
    const t = setup({ mainExists: true, values: { postCreateScriptPosix: 'npm ci' } })
    await t.svc.openIssue(ISSUE42)
    await t.svc.openIssue(ISSUE42)
    expect(t.tauri.scriptRun).toHaveBeenCalledTimes(1)
    const again = await t.svc.rerunScript(ISSUE42)
    expect(t.tauri.scriptRun).toHaveBeenCalledTimes(2)
    expect(t.tauri.scriptRun.mock.calls[1][0]).toMatchObject({ cwd: WT42, script: 'npm ci' })
    expect(again).toEqual({ status: 'succeeded', exitCode: 0 })
  })

  it('[다시 실행]은 지금 설정이 아니라 그 worktree 가 딸린 메인 clone 을 넘긴다(만든 뒤 경로 설정·기본 폴더가 바뀌어도)', async () => {
    const t = setup({ mainExists: true, values: { postCreateScriptPosix: 'npm ci' } })
    await t.svc.openIssue(ISSUE42)
    // 만든 뒤에 메인 clone 위치가 바뀌었다 — git 은 이 worktree 의 실제 저장소를 알려 준다
    t.getEffective.mockResolvedValue(effective({ postCreateScriptPosix: 'npm ci', mainClonePath: '~/moved/{repo}/_main' }))
    const real = t.tauri.gitRun.getMockImplementation()!
    t.tauri.gitRun.mockImplementation(async (args, opts) => (args.includes('--git-common-dir') ? ok(`${MAIN}/.git\n`) : real(args, opts)))
    await t.svc.rerunScript(ISSUE42)
    expect(t.tauri.scriptRun.mock.calls[1][0].env).toMatchObject({ MINMO_MAIN_CLONE: MAIN })
  })
})

// ── 삭제 ─────────────────────────────────────────────────────────
const LOCAL = '/home/u/minmo-workspaces/MyOrg/Repo-A/_local'

describe('openIssue — 부분 clone · sparse 체크아웃', () => {
  it('메인 clone 은 --filter=blob:none --no-checkout 으로 받고 bare 로 표시한다(작업 트리 명령 차단)', async () => {
    const t = setup()
    await t.svc.openIssue(ISSUE42)
    const calls = t.tauri.gitRun.mock.calls.map(([args]) => args)
    const i = calls.findIndex((a) => a[0] === 'clone')
    expect(calls[i]).toEqual(['clone', '--filter=blob:none', '--no-checkout', '--config', 'core.bare=true', 'https://github.com/MyOrg/Repo-A.git', MAIN])
  })

  it('다른 창에서 같은 경로를 먼저 복제한 경우에도 그 창의 원본을 지우지 않는다', async () => {
    const t = setup({ sim: { failClone: 'fatal: destination path already exists and is not an empty directory' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'git_failed' })
    expect(t.sim.existing.has(MAIN)).toBe(true)
    expect(t.tauri.removeDir).not.toHaveBeenCalled()
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('sparsePaths 가 비어 있으면 일반 worktree add, sparse 명령 없음', async () => {
    const t = setup({ values: { sparsePaths: '  \n' } })
    await t.svc.openIssue(ISSUE42)
    expect(t.find(t.isAdd)[0]).not.toContain('--no-checkout')
    expect(t.find((a) => a[0] === 'sparse-checkout' || a[0] === 'read-tree')).toHaveLength(0)
  })

  it('sparsePaths 지정 → add --no-checkout → (worktree 안에서) sparse-checkout set --cone → read-tree -mu HEAD', async () => {
    const t = setup({ values: { sparsePaths: 'desktop/\n\n packages/api-client ' } })
    const res = await t.svc.openIssue(ISSUE42)
    const add = t.find(t.isAdd)[0]
    expect(add.slice(0, 3)).toEqual(['worktree', 'add', '--no-checkout'])
    const calls = t.tauri.gitRun.mock.calls.map(([args]) => args)
    const iSet = calls.findIndex((a) => a.includes('sparse-checkout'))
    // --end-of-options: 폴더 이름이 '-' 로 시작해도 옵션으로 해석되지 않게
    expect(calls[iSet]).toEqual(['-C', WT42, 'sparse-checkout', 'set', '--cone', '--end-of-options', 'desktop', 'packages/api-client'])
    expect(calls[iSet + 1]).toEqual(['-C', WT42, 'read-tree', '-mu', 'HEAD'])
    expect(t.indexOf(t.isAdd)).toBeLessThan(iSet)
    expect(res.created).toBe(true)
    expect(t.logs.filter((l) => l.step === 'sparse').map((l) => l.status)).toEqual(['start', 'ok'])
  })

  it('sparse 실패 → 빈 worktree 를 지우고 실패, 경로는 저장하지 않는다', async () => {
    const t = setup({ values: { sparsePaths: 'desktop' }, sim: { failSparse: 'fatal: sparse' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'git_failed' })
    expect(t.find(t.isRemove)[0]).toContain(WT42)
    expect(t.sim.existing.has(WT42)).toBe(false)
    expect(t.pathStore.set).not.toHaveBeenCalled()
  })

  it('sparseDirs: 빈 줄·공백·끝 / 제거, CRLF 허용', () => {
    expect(sparseDirs('')).toEqual([])
    expect(sparseDirs('a/\r\n\n  b/c  ')).toEqual(['a', 'b/c'])
  })
})

describe('openIssue — 레포별 로컬 파일 보관 폴더(_local)', () => {
  it('보관 폴더는 메인 clone 의 형제 _local (Windows 구분자 포함)', () => {
    expect(localFilesDir(MAIN, 'linux')).toBe(LOCAL)
    expect(localFilesDir('C:/Users/u/ws/o/r/_main/', 'win32')).toBe(['C:', 'Users', 'u', 'ws', 'o', 'r', '_local'].join(String.fromCharCode(92)))
  })

  it('localDirFor 가 정한 폴더를 보관 폴더로 쓴다(가져온 기존 저장소) — undefined 면 형제 _local', async () => {
    const copied: string[] = []
    const t = setup({
      localDirFor: (main) => `${main}/.git/minmo-local`,
      copyTree: async (src) => {
        copied.push(src)
        return 0
      },
    })
    await t.svc.openIssue(ISSUE42)
    expect(copied).toEqual([`${MAIN}/.git/minmo-local`])
    expect(await t.svc.localFilesDirFor(ISSUE42)).toMatch(/\.git\/minmo-local$/)

    const fallback = setup({ localDirFor: () => undefined, copyTree: async (src) => (copied.push(src), 0) })
    await fallback.svc.openIssue(ISSUE42)
    expect(copied[1]).toBe(LOCAL)
  })

  it('새 worktree 에 _local 을 복사한 뒤 생성 후 스크립트를 실행한다', async () => {
    const order: string[] = []
    const t = setup({
      values: { postCreateScriptPosix: 'npm ci' },
      copyTree: async (src, dst) => {
        order.push(`copy ${src} -> ${dst}`)
        return 2
      },
      scriptRun: async () => {
        order.push('script')
        return { exitCode: 0, cancelled: false }
      },
    })
    await t.svc.openIssue(ISSUE42)
    expect(order).toEqual([`copy ${LOCAL} -> ${WT42}`, 'script'])
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'localfiles', status: 'ok', message: '로컬 파일 2개 복사' })
  })

  it('복사 실패는 경고만 남기고 이슈는 열린다 · 기존 worktree 전환에는 복사하지 않는다', async () => {
    const t = setup({ copyTree: async () => Promise.reject(new Error('EACCES')) })
    const res = await t.svc.openIssue(ISSUE42)
    expect(res.created).toBe(true)
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'localfiles', status: 'error', message: 'EACCES' })

    t.tauri.copyTree.mockClear()
    await t.svc.openIssue(ISSUE42)
    expect(t.tauri.copyTree).not.toHaveBeenCalled()
  })

  it('worktree 경로가 _local 과 겹치면 중단', async () => {
    const t = setup({ values: { worktreePath: '~/minmo-workspaces/{owner}/{repo}/_local/{branch}' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'overlaps_main_clone' })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
  })
})

describe('openIssue — 무시된 파일(.env 등) 가져오기', () => {
  const ETC_WT = '/home/u/minmo-workspaces/MyOrg/Repo-A/etc'
  const WT43 = '/home/u/minmo-workspaces/MyOrg/Repo-A/issue--43-fix-bug'
  const ON = { ignoredCopyExclude: 'node_modules\ntarget' }
  const LS = ['.env', 'node_modules/', 'apps/web/.env.local', 'apps/web/node_modules/', '.venv/', 'logs/a.log'].join('\0') + '\0'
  const isLs = (a: string[]) => a[0] === 'ls-files'

  it('ignoredCopyNames: 줄 목록 → 이름 집합, "off" 는 null, 값이 없으면(이전 서버) 기본 목록', () => {
    expect(ignoredCopyNames('off')).toBeNull()
    expect(ignoredCopyNames(' off \n')).toBeNull()
    expect([...ignoredCopyNames('a\r\n\n  b  ')!]).toEqual(['a', 'b'])
    expect(ignoredCopyNames('')!.size).toBe(0)
    expect(ignoredCopyNames(undefined)!.has('node_modules')).toBe(true)
  })

  it('ignoredPathsToCopy: 제외 이름이 경로 어디에든 있으면 뺀다 · 폴더는 끝 / 제거 · 이상한 경로는 버린다', () => {
    const ex = new Set(['node_modules', 'target'])
    expect(ignoredPathsToCopy(LS, ex, [])).toEqual(['.env', 'apps/web/.env.local', '.venv/', 'logs/a.log'])
    expect(ignoredPathsToCopy(['../x', '/abs', 'a//b', '.git/config', 'bad\uFFFDname', 'back\\slash', 'new\nline', 'ok'].join('\0'), ex, [])).toEqual(['ok'])
    // Windows·macOS 는 이름의 대소문자를 가리지 않는다
    expect(ignoredPathsToCopy('Node_Modules/\0.env\0', ex, [], 'win32')).toEqual(['.env'])
    expect(ignoredPathsToCopy('Node_Modules/\0', ex, [], 'linux')).toEqual(['Node_Modules/'])
    expect(ignoredPathsToCopy('', ex, [])).toEqual([])
  })

  it('ignoredPathsToCopy: sparse 면 그 폴더 안과, 최상위·상위 폴더의 직속 파일만(cone)', () => {
    expect(ignoredPathsToCopy(LS, new Set(['node_modules']), ['apps/web'])).toEqual(['.env', 'apps/web/.env.local'])
    expect(ignoredPathsToCopy('apps/.env\0apps/other/.env\0apps/cache/\0', new Set(), ['apps/web'])).toEqual(['apps/.env'])
    // 이름이 앞부분만 같은 폴더는 다른 폴더다
    expect(ignoredPathsToCopy('apps/web2/.env\0', new Set(), ['apps/web'])).toEqual([])
  })

  it('원본 ①: 메인 저장소가 체크아웃된 저장소(로컬·기준 저장소)면 그 폴더에서', async () => {
    const copyPaths = vi.fn(async () => 3)
    const t = setup({ mainExists: true, values: ON, sim: { mainCheckedOut: true, ignored: { [MAIN]: LS } }, copyPaths })
    await t.svc.openIssue(ISSUE42)
    expect(copyPaths).toHaveBeenCalledWith(MAIN, WT42, ['.env', 'apps/web/.env.local', '.venv', 'logs/a.log'], ['node_modules', 'target'])
    expect(t.find(isLs)[0]).toEqual(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
    // AC-01·AC-03: 발견(ls-files 항목)·제외(필터로 빠진 항목) 수를 함께 남긴다
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'ignored', status: 'ok', message: '무시된 파일 3개 복사 (발견 6항목 · 제외 2항목)' })
  })

  it('AC-02·EC-01 원본은 메인 저장소만: bare(_main)면 ★기타·최근 worktree 가 있어도 가져오지 않고 로그를 남긴다 (#110)', async () => {
    const copyPaths = vi.fn(async () => 1)
    const t = setup({
      mainExists: true,
      values: ON,
      sim: {
        existing: new Set([ETC_WT, WT43]),
        worktrees: new Map([[ETC_WT, 'etc'], [WT43, 'issue/43-fix-bug']]),
        heads: { [WT43]: ['b'.repeat(40), 200] },
        ignored: { [ETC_WT]: '.env\0', [WT43]: '.env\0' },
      },
      entries: [[worktreeId('MyOrg', 'Repo-A', 'etc'), { path: ETC_WT, branch: 'etc' }]],
      copyPaths,
    })
    expect((await t.svc.openIssue(ISSUE42)).created).toBe(true)
    expect(copyPaths).not.toHaveBeenCalled()
    expect(t.find(isLs)).toHaveLength(0)
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'ignored', status: 'ok', message: '원본 폴더가 bare 저장소라 건너뜁니다' })
  })

  it('원본 폴더를 확인하지 못하면 bare 로 오인하지 않고 오류로 남긴다 · 이슈는 열린다', async () => {
    const copyPaths = vi.fn(async () => 1)
    const t = setup({ mainExists: true, values: ON, sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0' }, failBare: 'fatal: boom' }, copyPaths })
    expect((await t.svc.openIssue(ISSUE42)).created).toBe(true)
    expect(copyPaths).not.toHaveBeenCalled()
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'ignored', status: 'error', message: 'fatal: boom' })
  })

  it('원본 ④: 메인이 bare 면 첫 worktree·★기타 자신을 만들 때도 ls-files 를 돌리지 않는다', async () => {
    const copyPaths = vi.fn(async () => 1)
    const t = setup({ mainExists: true, values: ON, copyPaths })
    await t.svc.openIssue(ISSUE42)
    expect(copyPaths).not.toHaveBeenCalled()
    expect(t.find(isLs)).toHaveLength(0)

    const e = setup({ mainExists: true, values: ON, copyPaths })
    await e.svc.openIssue(ETC)
    expect(copyPaths).not.toHaveBeenCalled()
  })

  it('"off" 면 원본을 찾지도 않는다 · 가져올 것이 없으면 복사하지 않는다', async () => {
    const copyPaths = vi.fn(async () => 1)
    const off = setup({ mainExists: true, values: { ignoredCopyExclude: 'off' }, sim: { mainCheckedOut: true, ignored: { [MAIN]: LS } }, copyPaths })
    await off.svc.openIssue(ISSUE42)
    expect(off.find((a) => a.includes('--is-bare-repository'))).toHaveLength(0)

    const none = setup({ mainExists: true, values: ON, sim: { mainCheckedOut: true, ignored: { [MAIN]: 'node_modules/\0' } }, copyPaths })
    await none.svc.openIssue(ISSUE42)
    expect(copyPaths).not.toHaveBeenCalled()
  })

  it('순서: 보관한 로컬 파일 → 무시된 파일 → 생성 후 스크립트', async () => {
    const order: string[] = []
    const t = setup({
      mainExists: true,
      values: { ...ON, postCreateScriptPosix: 'npm ci' },
      sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0' } },
      copyTree: async () => (order.push('local'), 1),
      copyPaths: async () => (order.push('ignored'), 1),
      scriptRun: async () => (order.push('script'), { exitCode: 0, cancelled: false }),
    })
    await t.svc.openIssue(ISSUE42)
    expect(order).toEqual(['local', 'ignored', 'script'])
  })

  it('실패해도 이슈는 열리고 스크립트는 실행된다 · 기존 worktree 전환에는 가져오지 않는다', async () => {
    const scriptRun = vi.fn(async () => ({ exitCode: 0, cancelled: false }))
    const t = setup({
      mainExists: true,
      values: { ...ON, postCreateScriptPosix: 'npm ci' },
      sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0' } },
      copyPaths: async () => Promise.reject(new Error('1개 복사, 1개 실패 — a: EACCES')),
      scriptRun,
    })
    const res = await t.svc.openIssue(ISSUE42)
    expect(res.created).toBe(true)
    expect(scriptRun).toHaveBeenCalledTimes(1)
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'ignored', status: 'error', message: '1개 복사, 1개 실패 — a: EACCES' })

    t.tauri.copyPaths.mockClear()
    await t.svc.openIssue(ISSUE42)
    expect(t.tauri.copyPaths).not.toHaveBeenCalled()

    const ls = setup({ mainExists: true, values: ON, sim: { mainCheckedOut: true, failLsFiles: 'fatal: boom' } })
    expect((await ls.svc.openIssue(ISSUE42)).created).toBe(true)
    expect(ls.logs.filter((l) => l.step === 'ignored' && l.status === 'error')).toHaveLength(1)
  })

  it('새 브랜치의 .gitignore 로는 무시되지 않는 파일은 가져오지 않는다(커밋 대상으로 보이지 않게) · 확인에 실패하면 아무것도 가져오지 않는다', async () => {
    const copyPaths = vi.fn(async () => 1)
    const t = setup({ mainExists: true, values: ON, sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0secret.txt\0tmp/\0' }, notIgnoredInNew: ['secret.txt', 'tmp/'] }, copyPaths })
    await t.svc.openIssue(ISSUE42)
    expect(copyPaths).toHaveBeenCalledWith(MAIN, WT42, ['.env'], ['node_modules', 'target'])
    // 폴더는 끝에 / 를 붙여 물어야 `tmp/` 같은 폴더 전용 규칙에 맞는다
    expect(t.find((a) => a.includes('check-ignore'))[0].slice(-3)).toEqual(['.env', 'secret.txt', 'tmp/'])

    const bad = setup({ mainExists: true, values: ON, sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0' }, failCheckIgnore: 'fatal: boom' }, copyPaths })
    copyPaths.mockClear()
    expect((await bad.svc.openIssue(ISSUE42)).created).toBe(true)
    expect(copyPaths).not.toHaveBeenCalled()
    expect(bad.logs).toContainEqual({ issueId: ID42, step: 'ignored', status: 'error', message: 'fatal: boom' })
  })

  it('AC-03 메인에 가져올 것이 없으면 ★기타를 보지 않고 0개와 발견·제외 수를 남긴다 (#110)', async () => {
    const copyPaths = vi.fn(async () => 1)
    const t = setup({
      mainExists: true,
      values: ON,
      sim: { mainCheckedOut: true, existing: new Set([ETC_WT]), worktrees: new Map([[ETC_WT, 'etc']]), ignored: { [MAIN]: 'node_modules/\0', [ETC_WT]: '.env\0' } },
      entries: [[worktreeId('MyOrg', 'Repo-A', 'etc'), { path: ETC_WT, branch: 'etc' }]],
      copyPaths,
    })
    await t.svc.openIssue(ISSUE42)
    expect(copyPaths).not.toHaveBeenCalled()
    expect(t.logs).toContainEqual({ issueId: ID42, step: 'ignored', status: 'ok', message: '가져올 무시된 파일 없음 (발견 1항목 · 제외 1항목)' })
  })

  it('보관 파일과 무시된 파일이 모두 준비되면 스크립트가 끝나기 전에도 사용할 수 있다', async () => {
    const script = deferred<ScriptRunResult>()
    const order: string[] = []
    const t = setup({
      mainExists: true,
      values: { ...ON, postCreateScriptPosix: 'npm ci' },
      sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0' } },
      copyTree: async () => {
        order.push('local')
        return 1
      },
      copyPaths: async () => {
        order.push('ignored')
        return 1
      },
      onReady: (id, entry) => {
        expect(id).toBe(ID42)
        expect(entry.path).toBe(WT42)
        order.push('ready')
      },
      scriptRun: async () => {
        order.push('script')
        return script.promise
      },
    })
    const opening = t.svc.openIssue(ISSUE42)
    await vi.waitFor(() => expect(order).toEqual(['local', 'ignored', 'ready', 'script']))
    script.resolve({ exitCode: 2, cancelled: false })
    expect((await opening).script).toEqual({ status: 'failed', exitCode: 2 })
    expect(t.store.get(ID42)?.path).toBe(WT42)
  })

  it('보관 파일 복사 도중에도 삭제는 복사 완료를 기다린다', async () => {
    const gate = deferred<number>()
    const t = setup({ copyTree: () => gate.promise, values: { postCreateScriptPosix: 'npm ci' } })
    const opening = t.svc.openIssue(ISSUE42)
    await vi.waitFor(() => expect(t.tauri.copyTree).toHaveBeenCalled())
    const deleting = t.svc.deleteWorktree(ISSUE42, { confirmed: true })
    await vi.waitFor(() => expect(t.tauri.ptyKillByCwd).toHaveBeenCalled())
    expect(t.find(t.isRemove)).toHaveLength(0)
    gate.resolve(1)
    expect((await deleting).status).toBe('deleted')
    expect((await opening).script.status).toBe('skipped')
    expect(t.tauri.scriptRun).not.toHaveBeenCalled()
  })

  it('복사 중 삭제: 삭제는 복사가 끝나기를 기다리고, 삭제된 worktree 에서는 생성 후 스크립트를 돌리지 않는다', async () => {
    const gate = deferred<number>()
    const order: string[] = []
    const scriptRun = vi.fn(async () => ({ exitCode: 0, cancelled: false }))
    const t = setup({
      mainExists: true,
      values: { ...ON, postCreateScriptPosix: 'npm ci' },
      sim: { mainCheckedOut: true, ignored: { [MAIN]: '.env\0' } },
      copyPaths: async () => {
        order.push('copy-start')
        const n = await gate.promise
        order.push('copy-end')
        return n
      },
      scriptRun,
    })
    const opening = t.svc.openIssue(ISSUE42)
    await vi.waitFor(() => expect(order).toEqual(['copy-start']))
    const deleting = t.svc.deleteWorktree(ISSUE42, { confirmed: true }).then((r) => (order.push('deleted'), r))
    await flush()
    expect(t.find(t.isRemove)).toHaveLength(0)
    gate.resolve(1)
    expect((await deleting).status).toBe('deleted')
    const res = await opening
    expect(order).toEqual(['copy-start', 'copy-end', 'deleted'])
    expect(res.script).toEqual({ status: 'skipped', exitCode: null })
    expect(scriptRun).not.toHaveBeenCalled()
  })

  it('sparse 저장소는 체크아웃한 폴더 안과 최상위 파일만 가져온다', async () => {
    const copyPaths = vi.fn(async () => 2)
    const t = setup({ mainExists: true, values: { ...ON, sparsePaths: 'apps/web' }, sim: { mainCheckedOut: true, ignored: { [MAIN]: LS } }, copyPaths })
    await t.svc.openIssue(ISSUE42)
    expect(copyPaths).toHaveBeenCalledWith(MAIN, WT42, ['.env', 'apps/web/.env.local'], ['node_modules', 'target'])
  })
})

describe('deleteWorktree (AC-14, EC-15, EC-16, EC-24, PTY 선종료)', () => {
  // EC-24: 저장된 생성 당시 경로는 현재 effective 로 계산한 경로와 다를 수 있다
  const P = '/home/u/custom/MyOrg/Repo-A/issue--42-add-login'

  function setupDelete(sim: Partial<Sim> = {}) {
    const t = setup({
      mainExists: true,
      sim: { worktrees: new Map([[P, BR42]]), local: new Set([BR42]), ...sim },
      entries: [[ID42, { path: P, branch: BR42 }]],
    })
    t.sim.existing.add(P)
    return t
  }

  it('AC-14 변경·미push 없음 → PTY 선종료 → worktree remove(저장된 경로) → 로컬 브랜치 삭제 → 맵 제거', async () => {
    const t = setupDelete()
    await expect(t.svc.deleteWorktree(ISSUE42)).resolves.toEqual({ status: 'deleted' })
    const remove = t.find(t.isRemove)
    expect(remove).toHaveLength(1)
    expect(remove[0]).toContain(P)
    expect(t.tauri.ptyKillByCwd).toHaveBeenCalledWith(P)
    expect(t.tauri.ptyKillByCwd.mock.invocationCallOrder[0]).toBeLessThan(t.callOrder(t.isRemove))
    const del = t.find((a) => a[0] === 'update-ref')
    expect(del).toHaveLength(1)
    expect(del[0]).toEqual(['update-ref', '--no-deref', '-d', `refs/heads/${BR42}`, HASH])
    expect(remove[0]).not.toContain('--force')
    expect(t.callOrder(t.isRemove)).toBeLessThan(t.callOrder((a) => a[0] === 'update-ref'))
    expect(t.pathStore.delete).toHaveBeenCalledWith(ID42)
  })

  it('터미널에서 브랜치를 바꾸면 두 이름을 확인하고 작업 폴더만 삭제한다', async () => {
    const t = setupDelete({ worktrees: new Map([[P, 'other']]), local: new Set([BR42, 'other']) })
    expect((await t.svc.openIssue(ISSUE42)).branch).toBe('other')
    expect(t.store.get(ID42)?.branch).toBe(BR42)
    const prompt = await t.svc.deleteWorktree(ISSUE42)
    if (prompt.status !== 'needs_confirmation') throw new Error('삭제 확인 필요')
    expect(prompt.review).toMatchObject({ branch: BR42, currentBranch: 'other', head: HASH })
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
    expect(t.find(t.isRemove)).toHaveLength(0)
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true, review: prompt.review, deleteBranch: false })).resolves.toEqual({
      status: 'deleted',
    })
    expect(t.tauri.ptyKillByCwd).toHaveBeenCalledWith(P)
    expect(t.find(t.isRemove)).toEqual([['worktree', 'remove', P]])
    expect(t.find((a) => a[0] === 'update-ref')).toHaveLength(0)
    expect(t.sim.local).toEqual(new Set([BR42, 'other']))
    expect(t.store.has(ID42)).toBe(false)
  })

  it('확인 후 같은 커밋의 다른 브랜치로 바꾸면 이전 확인으로 삭제하지 않는다', async () => {
    const t = setupDelete({ worktrees: new Map([[P, 'other']]) })
    const prompt = await t.svc.deleteWorktree(ISSUE42, { requireConfirmation: true })
    if (prompt.status !== 'needs_confirmation') throw new Error('삭제 확인 필요')
    t.sim.worktrees.set(P, BR42)
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true, review: prompt.review, deleteBranch: false })).rejects.toMatchObject({
      code: 'worktree_changed',
    })
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.store.has(ID42)).toBe(true)
  })

  it('두 브랜치가 같은 커밋을 가리켜도 폴더와 함께 어느 브랜치도 삭제하지 않는다', async () => {
    const t = setupDelete({ worktrees: new Map([[P, 'other']]), local: new Set([BR42, 'other']), dirty: [' M file.txt'] })
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true, deleteBranch: true })).resolves.toEqual({
      status: 'deleted',
      retainedBranch: BR42,
    })
    expect(t.find(t.isRemove)).toEqual([['worktree', 'remove', '--force', P]])
    expect(t.find((a) => a[0] === 'update-ref')).toHaveLength(0)
    expect(t.sim.local).toEqual(new Set([BR42, 'other']))
  })

  it('터미널 종료 중에 같은 커밋의 다른 브랜치로 바뀌어도 삭제를 중단한다', async () => {
    const t = setupDelete()
    t.tauri.ptyKillByCwd.mockImplementation(async () => {
      t.sim.worktrees.set(P, 'other')
      return 0
    })
    await expect(t.svc.deleteWorktree(ISSUE42)).rejects.toMatchObject({ code: 'worktree_changed' })
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.store.has(ID42)).toBe(true)
  })

  it('HEAD가 분리된 작업 폴더는 승인해도 삭제하지 않는다', async () => {
    const t = setupDelete({ worktrees: new Map([[P, '']]) })
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).rejects.toMatchObject({ code: 'worktree_changed' })
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
    expect(t.sim.local.has(BR42)).toBe(true)
  })

  it('확인창을 띄운 뒤 커밋이 바뀌면 기존 확인으로 지우지 않는다', async () => {
    const t = setupDelete({ unpushed: 1 })
    const first = await t.svc.deleteWorktree(ISSUE42)
    if (first.status !== 'needs_confirmation') throw new Error('삭제 확인 필요')
    t.sim.heads = { [P]: ['b'.repeat(40), 10] }
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true, review: first.review })).rejects.toMatchObject({
      code: 'worktree_changed',
    })
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
  })

  it('터미널 종료를 기다리는 동안 생긴 변경을 버리지 않는다', async () => {
    const t = setupDelete()
    t.tauri.ptyKillByCwd.mockImplementation(async () => {
      t.sim.dirty = ['?? new.txt']
      return 0
    })
    await expect(t.svc.deleteWorktree(ISSUE42)).rejects.toMatchObject({ code: 'worktree_changed' })
    expect(t.find(t.isRemove)).toHaveLength(0)
  })

  it('검사한 ID로 브랜치를 지우지 못하면 이미 지운 작업 폴더와 남은 브랜치를 구분한다', async () => {
    const t = setupDelete()
    t.tauri.gitRun.mockImplementation(async (args, opts) =>
      args.includes('update-ref') ? fail('ref changed', 1) : simGit(t.sim, args, opts),
    )
    await expect(t.svc.deleteWorktree(ISSUE42)).resolves.toEqual({ status: 'deleted', retainedBranch: BR42 })
    expect(t.pathStore.delete).toHaveBeenCalledWith(ID42)
    expect(t.sim.local.has(BR42)).toBe(true)
  })

  it('EC-15 미커밋·미push 개수 경고 → 확인 전에는 아무것도 지우지 않음', async () => {
    const t = setupDelete({ dirty: [' M src/a.ts', '?? b.txt'], unpushed: 3 })
    await expect(t.svc.inspect(ISSUE42)).resolves.toEqual({ uncommitted: 2, unpushed: 3 })
    await expect(t.svc.deleteWorktree(ISSUE42)).resolves.toMatchObject({
      status: 'needs_confirmation',
      uncommitted: 2,
      unpushed: 3,
      review: { head: HASH, branch: BR42 },
    })
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
    expect(t.pathStore.delete).not.toHaveBeenCalled()
  })

  it('경로가 같은 다른 저장소를 가리키면 터미널과 폴더를 그대로 둔다', async () => {
    const t = setupDelete()
    const run = t.tauri.gitRun.getMockImplementation()!
    t.tauri.gitRun.mockImplementation(async (args, opts) =>
      args.includes('--show-toplevel') ? ok(`${P}\n/other/.git\n${HASH}\n`) : run(args, opts),
    )
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).rejects.toMatchObject({ code: 'worktree_changed' })
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
    expect(t.find(t.isRemove)).toEqual([])
  })

  it('폴더만 삭제할 때는 로컬 브랜치와 미push 커밋을 남긴다', async () => {
    const t = setupDelete({ unpushed: 2 })
    const prompt = await t.svc.deleteWorktree(ISSUE42)
    if (prompt.status !== 'needs_confirmation') throw new Error('확인 필요')
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true, review: prompt.review, deleteBranch: false })).resolves.toEqual({
      status: 'deleted',
    })
    expect(t.find(t.isRemove)).toHaveLength(1)
    expect(t.find((a) => a[0] === 'update-ref')).toHaveLength(0)
    expect(t.sim.local.has(BR42)).toBe(true)
  })

  it('EC-15 확인 후(confirmed) 진행', async () => {
    const t = setupDelete({ dirty: [' M src/a.ts'], unpushed: 1 })
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted' })
    expect(t.find(t.isRemove)[0]).toContain(P)
    expect(t.pathStore.delete).toHaveBeenCalledWith(ID42)
  })

  it('EC-16 ★기타도 다른 이슈처럼 삭제한다 — PTY 선종료 → worktree remove → 브랜치 삭제 → 맵 제거 (#119)', async () => {
    const PE = '/home/u/x/etc'
    const IDE = worktreeId('MyOrg', 'Repo-A', 'etc')
    const t = setup({ mainExists: true, sim: { worktrees: new Map([[PE, 'etc']]), local: new Set(['etc']) }, entries: [[IDE, { path: PE, branch: 'etc' }]] })
    t.sim.existing.add(PE)
    await expect(t.svc.deleteWorktree(ETC, { confirmed: true })).resolves.toEqual({ status: 'deleted' })
    expect(t.tauri.ptyKillByCwd).toHaveBeenCalledWith(PE)
    expect(t.find(t.isRemove)[0]).toContain(PE)
    expect(t.find((a) => a[0] === 'update-ref')[0]).toEqual(['update-ref', '--no-deref', '-d', 'refs/heads/etc', HASH])
    expect(t.pathStore.delete).toHaveBeenCalledWith(IDE)
  })

  it('실행 중인 생성 후 스크립트가 있으면 worktree remove 전에 취소', async () => {
    const run = deferred<ScriptRunResult>()
    const t = setup({
      mainExists: true,
      values: { postCreateScriptPosix: 'npm run dev' },
      scriptRun: () => run.promise,
      scriptCancel: async () => run.resolve({ exitCode: null, cancelled: true }),
    })
    const opening = t.svc.openIssue(ISSUE42)
    await vi.waitFor(() => expect(t.tauri.scriptRun).toHaveBeenCalled())
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted' })
    expect(t.tauri.scriptCancel).toHaveBeenCalled()
    expect(t.tauri.scriptCancel.mock.invocationCallOrder[0]).toBeLessThan(t.callOrder(t.isRemove))
    await opening
  })

  // #72: Windows 의 git 은 npm workspace junction 을 못 지우면 등록만 해제하고 폴더를 남긴다
  describe('git worktree remove 실패 시 남은 폴더 정리 (#72)', () => {
    /** worktree remove 만 바꾸고 나머지는 시뮬레이터로 */
    function setupRemove(remove: (sim: Sim) => CmdResult, sim: Partial<Sim> = {}) {
      const t = setupDelete(sim)
      t.tauri.gitRun.mockImplementation(async (args, opts) => {
        const [a] = normalize(args, opts)
        if (a[0] === 'worktree' && a[1] === 'remove') return remove(t.sim)
        return simGit(t.sim, args, opts)
      })
      return t
    }
    const isBranchDelete = (a: string[]) => a[0] === 'update-ref' || (a[0] === 'branch' && a.includes('-D'))

    /** pred 에 맞는 git 호출만 result 로 바꾼다(앞의 -c 옵션은 a 에 남아 있다) */
    function override(t: ReturnType<typeof setupRemove>, pred: (a: string[], cwd?: string) => boolean, result: () => CmdResult) {
      const base = t.tauri.gitRun.getMockImplementation()!
      t.tauri.gitRun.mockImplementation(async (args, opts) => {
        const [a, cwd] = normalize(args, opts)
        return pred(a, cwd) ? result() : base(args, opts)
      })
    }
    const isProbe = (a: string[], cwd?: string) => a.includes('rev-parse') && a.includes('--git-dir') && cwd === P
    /** P 가 저장소로 읽힌다(`rev-parse --git-dir` 성공) */
    const insideRepo = (t: ReturnType<typeof setupRemove>, gitDir: string) => override(t, isProbe, () => ok(`${gitDir}\n`))
    /** n 번째 `worktree list` 만 실패 */
    function listFailsAt(t: ReturnType<typeof setupRemove>, n: number) {
      let i = 0
      override(t, (a) => a[0] === 'worktree' && a[1] === 'list' && ++i === n, () => fail('fatal: unable to read worktrees', 128))
    }
    const junctionFailure = (sim: Sim) => {
      sim.worktrees.delete(P)
      return fail(`error: failed to delete '${P}': Directory not empty`, 255)
    }
    const notAWorktree = () => fail(`fatal: '${P}' is not a working tree`, 128)

    it('첫 삭제: 이번 remove 가 등록만 해제하고 실패(Directory not empty) → 남은 폴더를 지우고 삭제 완료', async () => {
      const t = setupRemove(junctionFailure)
      await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted' })
      expect(t.tauri.removeDir).toHaveBeenCalledWith(P)
      expect(t.sim.existing.has(P)).toBe(false)
      expect(t.find(isBranchDelete)[0]).toContain(`refs/heads/${BR42}`)
      expect(t.pathStore.delete).toHaveBeenCalledWith(ID42)
    })

    it('첫 삭제는 작업 폴더가 다른 저장소 안에 있어도 지운다(이번 remove 가 등록을 푼 것이 정체의 근거)', async () => {
      const t = setupRemove(junctionFailure)
      insideRepo(t, `${HOME}/.git`)
      await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted' })
      expect(t.tauri.removeDir).toHaveBeenCalledWith(P)
    })

    it('재시도: 전부터 등록이 없던 경로(is not a working tree)·저장소 밖 → 남은 폴더를 지우고 삭제 완료', async () => {
      const t = setupRemove(notAWorktree, { worktrees: new Map() })
      await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted', retainedBranch: BR42 })
      expect(t.tauri.removeDir).toHaveBeenCalledWith(P)
      expect(t.find(isBranchDelete)).toHaveLength(0)
      expect(t.pathStore.delete).toHaveBeenCalledWith(ID42)
    })

    it.each([
      ['그 경로가 다른 저장소', '.git'],
      ['그 경로가 bare 저장소', '.'],
      ['다른 저장소 안의 폴더', `${HOME}/.git`],
    ])('재시도: 전부터 등록이 없던 경로가 %s → 지우지 않고 git_failed', async (_label, gitDir) => {
      const t = setupRemove(notAWorktree, { worktrees: new Map() })
      insideRepo(t, gitDir)
      await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).rejects.toMatchObject({ code: 'git_failed' })
      expect(t.tauri.removeDir).not.toHaveBeenCalled()
      expect(t.sim.existing.has(P)).toBe(true)
      expect(t.find(isBranchDelete)).toHaveLength(0)
      expect(t.pathStore.delete).not.toHaveBeenCalled()
    })

    it('재시도: 저장소 검사는 언어를 고정하고 소유권 검사로 실패하지 않게 실행', async () => {
      const t = setupRemove(notAWorktree, { worktrees: new Map() })
      await t.svc.deleteWorktree(ISSUE42, { confirmed: true })
      const [args, opts] = t.tauri.gitRun.mock.calls.find(([args, opts]) => isProbe(...normalize(args, opts)))!
      expect(args.slice(0, 2)).toEqual(['-c', 'safe.directory=*'])
      expect(opts?.env).toMatchObject({ LC_ALL: 'C' })
    })

    it('재시도: 경로가 없음(cannot change to) → 기록만 정리하고 삭제 완료', async () => {
      const t = setupRemove(notAWorktree, { worktrees: new Map() })
      override(t, isProbe, () => fail(`fatal: cannot change to '${P}': No such file or directory`, 128))
      await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted', retainedBranch: BR42 })
      expect(t.pathStore.delete).toHaveBeenCalledWith(ID42)
    })

    /** 지우지 않고 git_failed — 폴더·브랜치·기록을 모두 그대로 둔다 */
    async function expectKept(t: ReturnType<typeof setupRemove>) {
      await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).rejects.toMatchObject({ code: 'git_failed' })
      expect(t.tauri.removeDir).not.toHaveBeenCalled()
      expect(t.find(isBranchDelete)).toHaveLength(0)
      expect(t.pathStore.delete).not.toHaveBeenCalled()
    }

    it('재시도: 경로에 .git 이 있음(git 이 못 읽는 저장소일 수 있음) → 지우지 않음', async () => {
      const t = setupRemove(notAWorktree, { worktrees: new Map() })
      t.sim.existing.add(`${P}/.git`)
      await expectKept(t)
    })

    it.each([
      ['권한 없음', `fatal: cannot change to '${P}': Permission denied`],
      ['소유권 등 그 밖의 오류', 'fatal: detected dubious ownership in repository'],
    ])('재시도: 저장소 검사가 %s 로 실패 → 저장소가 아니라고 확인하지 못했으므로 지우지 않음', async (_label, stderr) => {
      const t = setupRemove(notAWorktree, { worktrees: new Map() })
      override(t, isProbe, () => fail(stderr, 128))
      await expectKept(t)
    })

    it('삭제 전 등록 여부 불명(list 실패) → 삭제하지 않는다', async () => {
      const t = setupRemove(junctionFailure)
      listFailsAt(t, 1)
      insideRepo(t, `${HOME}/.git`)
      await expectKept(t)
    })

    it('실패 후 등록 여부 불명(list 실패) → 지우지 않음', async () => {
      const t = setupRemove(junctionFailure)
      listFailsAt(t, 3)
      await expectKept(t)
    })

    it('아직 등록된 채 실패(파일 잠금 등) → 폴더를 직접 지우지 않고 git_failed', async () => {
      const t = setupRemove(() => fail('error: failed to delete: Permission denied', 255))
      await expectKept(t)
    })
  })
})

describe('F-4 EC-15 삭제 전 검사 실패 → 개수 불명으로 확인 요구 (데이터 손실 방지)', () => {
  const P = '/home/u/custom/MyOrg/Repo-A/issue--42-add-login'

  /** 지정한 git 하위 명령만 실패시키고 나머지는 시뮬레이터로 */
  function setupFailing(failing: 'status' | 'rev-list') {
    const t = setup({
      mainExists: true,
      sim: { worktrees: new Map([[P, BR42]]), local: new Set([BR42]) },
      entries: [[ID42, { path: P, branch: BR42 }]],
    })
    t.sim.existing.add(P)
    const sim = t.sim
    t.tauri.gitRun.mockImplementation(async (args, opts) => {
      const [a] = normalize(args, opts)
      if (a[0] === failing) return fail('fatal: unable to read index', 128)
      return simGit(sim, args, opts)
    })
    return t
  }

  it.each(['status', 'rev-list'] as const)('git %s 실패 → inspect 는 해당 개수를 null(불명)로 돌려준다', async (failing) => {
    const t = setupFailing(failing)
    const check = await t.svc.inspect(ISSUE42)
    if (failing === 'status') expect(check).toEqual({ uncommitted: null, unpushed: 0 })
    else expect(check).toEqual({ uncommitted: 0, unpushed: null })
  })

  it.each(['status', 'rev-list'] as const)('git %s 실패 → 확인 전에는 --force remove·branch -D 없이 needs_confirmation', async (failing) => {
    const t = setupFailing(failing)
    const res = await t.svc.deleteWorktree(ISSUE42)
    expect(res.status).toBe('needs_confirmation')
    expect(t.find(t.isRemove)).toHaveLength(0)
    expect(t.find((a) => a[0] === 'branch' && (a.includes('-d') || a.includes('-D')))).toHaveLength(0)
    expect(t.tauri.ptyKillByCwd).not.toHaveBeenCalled()
    expect(t.pathStore.delete).not.toHaveBeenCalled()
  })

  it('확인(confirmed) 후에는 검사 실패와 무관하게 진행', async () => {
    const t = setupFailing('status')
    await expect(t.svc.deleteWorktree(ISSUE42, { confirmed: true })).resolves.toEqual({ status: 'deleted' })
    expect(t.find(t.isRemove)[0]).toContain(P)
  })
})

describe('openIssue — 설정 경로가 이 OS 의 절대 경로가 아니면 중단(기기 간 설정 공유)', () => {
  it('Linux 에서 Windows 경로 → path_not_absolute, clone 하지 않음', async () => {
    const t = setup({ values: { mainClonePath: 'C:/ws/{owner}/{repo}/_main' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'path_not_absolute' })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
  })

  it('applyBaseDir: 기본 뿌리(~/minmo-workspaces)로 시작하는 템플릿만 기본 폴더로 바꾼다', () => {
    expect(applyBaseDir('~/minmo-workspaces/{owner}/{repo}/_main', '/workspace')).toBe('/workspace/{owner}/{repo}/_main')
    expect(applyBaseDir('~/minmo-workspaces', '/workspace/')).toBe('/workspace')
    expect(applyBaseDir('~/minmo-workspaces\\{repo}', 'D:\\w\\')).toBe('D:\\w\\{repo}')
    expect(applyBaseDir('~\\minmo-workspaces\\{repo}', 'D:\\w')).toBe('D:\\w\\{repo}')
    // 이름만 같은 앞부분·사용자가 바꾼 뿌리는 그대로
    expect(applyBaseDir('~/minmo-workspaces2/{repo}', '/workspace')).toBe('~/minmo-workspaces2/{repo}')
    expect(applyBaseDir('~/work/{repo}/{branch}', '/workspace')).toBe('~/work/{repo}/{branch}')
    // 기본 폴더가 없으면 그대로
    for (const none of [undefined, null, '', '  ']) expect(applyBaseDir('~/minmo-workspaces/{repo}', none)).toBe('~/minmo-workspaces/{repo}')
  })

  it('기본 폴더가 있으면 메인 clone 과 worktree 를 그 아래에 만든다(~ 도 풀린다)', async () => {
    const t = setup({ baseDir: '~/ws' })
    await t.svc.openIssue(ISSUE42)
    expect(t.find((a) => a[0] === 'clone')[0]).toContain('/home/u/ws/MyOrg/Repo-A/_main')
    expect(t.find(t.isAdd)[0]).toContain('/home/u/ws/MyOrg/Repo-A/issue--42-add-login')
  })

  it('worktree 경로의 {alias} 는 repoNickname 값으로 바꾼다', async () => {
    const repoNickname = vi.fn((_o: string, _r: string): string | undefined => 'ra')
    const t = setup({ values: { worktreePath: '~/w/{alias}/{branch}', mainClonePath: '~/w/{owner}/{repo}/_main' }, repoNickname })
    await t.svc.openIssue(ISSUE42)
    expect(repoNickname).toHaveBeenCalledWith('MyOrg', 'Repo-A')
    expect(t.find((a) => a[0] === 'clone')[0]).toContain('/home/u/w/MyOrg/Repo-A/_main')
    expect(t.find(t.isAdd)[0]).toContain('/home/u/w/ra/issue--42-add-login')
  })

  it('별칭이 없으면 {alias} 는 저장소 이름', async () => {
    const t = setup({ values: { worktreePath: '~/w/{alias}/{branch}' }, repoNickname: () => undefined })
    await t.svc.openIssue(ISSUE42)
    expect(t.find(t.isAdd)[0]).toContain('/home/u/w/Repo-A/issue--42-add-login')
  })

  it('기본 폴더가 이 OS 의 절대 경로가 아니면 path_not_absolute', async () => {
    const t = setup({ baseDir: 'D:\\ws' })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'path_not_absolute' })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
  })

  it('isAbsoluteFor: Windows 는 드라이브·UNC, 그 외는 / 시작', () => {
    expect(isAbsoluteFor('C:/x', 'win32')).toBe(true)
    expect(isAbsoluteFor('c:\\x', 'win32')).toBe(true)
    expect(isAbsoluteFor('\\\\server\\share', 'win32')).toBe(true)
    expect(isAbsoluteFor('/x', 'win32')).toBe(false)
    expect(isAbsoluteFor('/home/u/x', 'linux')).toBe(true)
    expect(isAbsoluteFor('C:/x', 'darwin')).toBe(false)
  })
})

describe('worktree 경로 — 원본 기준 상대(.)·홈(~)·절대(/) (#66)', () => {
  it('resolveFromMain: . / .. 는 원본 폴더 기준, 루트 위로는 가지 않고 대소문자는 그대로', () => {
    expect(resolveFromMain('../wt/x', '/src/App', 'linux')).toBe('/src/wt/x')
    expect(resolveFromMain('./wt/x', '/src/App', 'linux')).toBe('/src/App/wt/x')
    expect(resolveFromMain('.', '/src/App/', 'linux')).toBe('/src/App')
    expect(resolveFromMain('../../../x', '/src/App', 'linux')).toBe('/x')
    expect(resolveFromMain('..\\wt\\x', 'C:\\Code\\App', 'win32')).toBe('C:\\Code\\wt\\x')
    expect(resolveFromMain('..\\..\\..\\x', 'C:\\Code\\App', 'win32')).toBe('C:\\x')
    expect(resolveFromMain('..\\..\\..\\wt', '\\\\srv\\share\\App', 'win32')).toBe('\\\\srv\\share\\wt')
  })

  it('resolveFromMain: Windows 에서 구분자 하나로 시작하면 원본 드라이브(UNC 는 공유)의 루트', () => {
    expect(resolveFromMain('\\wt\\x', 'D:\\Code\\App', 'win32')).toBe('D:\\wt\\x')
    expect(resolveFromMain('\\wt', '\\\\srv\\share\\App', 'win32')).toBe('\\\\srv\\share\\wt')
  })

  it('resolveFromMain: 절대 경로·UNC·숨김 폴더 이름 시작은 그대로', () => {
    expect(resolveFromMain('/home/u/wt', '/src/App', 'linux')).toBe('/home/u/wt')
    expect(resolveFromMain('/wt', '/src/App', 'darwin')).toBe('/wt')
    expect(resolveFromMain('C:\\wt', 'D:\\App', 'win32')).toBe('C:\\wt')
    expect(resolveFromMain('\\\\srv\\share\\wt', 'D:\\App', 'win32')).toBe('\\\\srv\\share\\wt')
    expect(resolveFromMain('.worktrees/x', '/src/App', 'linux')).toBe('.worktrees/x')
  })

  it('openIssue: ../{branch} → 메인 clone 옆(기본 배치와 같은 위치)', async () => {
    const t = setup({ values: { worktreePath: '../{branch}' } })
    await expect(t.svc.openIssue(ISSUE42)).resolves.toMatchObject({ path: WT42, created: true })
    expect(t.find(t.isAdd)[0]).toContain(WT42)
  })

  it('openIssue: 원본 폴더(기준 저장소)가 있으면 그 폴더 기준', async () => {
    const t = setup({ values: { mainClonePath: '/src/app', worktreePath: '../app-wt/{branch}' } })
    await expect(t.svc.openIssue(ISSUE42)).resolves.toMatchObject({ path: '/src/app-wt/issue--42-add-login' })
  })

  it('openIssue: ./wt/{branch} → 원본 안이라 overlaps_main_clone, worktree 를 만들지 않는다', async () => {
    const t = setup({ values: { worktreePath: './wt/{branch}' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'overlaps_main_clone', path: `${MAIN}/wt/issue--42-add-login` })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('openIssue: .. 로 원본을 품는 상위 폴더가 되면 overlaps_main_clone', async () => {
    const t = setup({ values: { worktreePath: '../{key}/../..' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'overlaps_main_clone', path: '/home/u/minmo-workspaces/MyOrg' })
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('openIssue: Windows 에서 앞 토큰이 비어 구분자로 시작하게 된 경로는 드라이브 루트로 풀지 않는다(★기타의 {number})', async () => {
    const t = setup({ platform: 'win32', home: 'C:\\Users\\u', values: { mainClonePath: 'D:\\src\\{repo}', worktreePath: '{number}\\{key}' } })
    await expect(t.svc.openIssue(ETC)).rejects.toMatchObject({ code: 'path_not_absolute', path: '\\etc' })
    expect(t.find(t.isAdd)).toHaveLength(0)
  })

  it('openIssue: Windows 에서 /wt/{branch} → 원본 드라이브의 루트', async () => {
    const t = setup({ platform: 'win32', home: 'C:\\Users\\u', values: { mainClonePath: 'D:\\src\\{repo}', worktreePath: '/wt/{branch}' } })
    await expect(t.svc.openIssue(ISSUE42)).resolves.toMatchObject({ path: 'D:\\wt\\issue--42-add-login' })
  })

  it('openIssue: 원본이 이 OS 의 절대 경로가 아니면 상대 worktree 경로도 쓰지 않는다(원본 경로로 알린다)', async () => {
    const t = setup({ values: { mainClonePath: 'C:/ws/{repo}', worktreePath: '../{branch}' } })
    await expect(t.svc.openIssue(ISSUE42)).rejects.toMatchObject({ code: 'path_not_absolute', path: 'C:/ws/Repo-A' })
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
  })

  it('issuePaths: 기본 폴더는 원본에만 적용되고 상대 worktree 경로는 그 원본을 따른다', () => {
    const ctx = { owner: 'O', repo: 'R', branch: 'issue/1-x', key: '1', number: 1, slug: 'x', home: '/home/u', platform: 'linux' as const }
    expect(issuePaths({ mainClonePath: '~/minmo-workspaces/{owner}/{repo}/_main', worktreePath: '../wt/{key}' }, ctx, '/workspace')).toEqual({
      main: '/workspace/O/R/_main',
      path: '/workspace/O/R/wt/1',
    })
  })
})

describe('origin 원격이 없는 저장소(새 로컬 프로젝트)', () => {
  const noGitHub = async () => {
    throw new Error('GitHub 저장소가 아닙니다')
  }

  it('fetch 를 건너뛰고, 새 브랜치는 저장소의 현재 브랜치(로컬)에서 만든다', async () => {
    const t = setup({ mainExists: true, sim: { noOrigin: true, head: 'trunk', local: new Set(['trunk']), remote: new Set() }, defaultBranch: noGitHub })
    const res = await t.svc.openIssue(ISSUE42)
    expect(res).toMatchObject({ created: true, branch: BR42 })
    expect(t.find((a) => a[0] === 'fetch')).toHaveLength(0)
    expect(t.find((a) => a[0] === 'clone')).toHaveLength(0)
    expect(t.creation(BR42)?.start).toBe('refs/heads/trunk')
    // origin 의 같은 이름 브랜치를 찾지 않는다
    expect(t.find((a) => a.includes(`refs/remotes/origin/${BR42}`))).toHaveLength(0)
  })

  it('이미 있는 로컬 브랜치는 그대로 다시 쓴다', async () => {
    const t = setup({ mainExists: true, sim: { noOrigin: true, local: new Set(['main', BR42]), remote: new Set() }, defaultBranch: noGitHub })
    await t.svc.openIssue(ISSUE42)
    expect(t.find(t.isAdd)[0]).toEqual(['worktree', 'add', WT42, BR42])
  })

  it('origin 이 있으면(GitHub 아닌 원격 포함) 지금처럼 fetch 하고 origin/HEAD 의 브랜치에서 만든다', async () => {
    const t = setup({ mainExists: true, defaultBranch: noGitHub })
    await t.svc.openIssue(ISSUE42)
    expect(t.find((a) => a[0] === 'fetch')).toHaveLength(1)
    expect(t.creation(BR42)?.start).toBe('origin/main')
  })

  it('origin 은 있지만 origin/HEAD 가 없으면(직접 remote 를 붙인 저장소) 현재 브랜치 이름으로 origin 에서 만든다', async () => {
    const t = setup({ mainExists: true, sim: { head: 'develop', remote: new Set(['develop']), noOriginHead: true }, defaultBranch: noGitHub })
    await t.svc.openIssue(ISSUE42)
    expect(t.creation(BR42)?.start).toBe('origin/develop')
  })

  it('미push 수: origin 이 없으면 다른 로컬 브랜치에 없는 커밋만 센다', async () => {
    const P = '/home/u/wt/42'
    const t = setup({
      mainExists: true,
      sim: { noOrigin: true, head: BR42, unpushed: 2, worktrees: new Map([[P, BR42]]), local: new Set(['main', BR42]) },
      entries: [[ID42, { path: P, branch: BR42 }]],
    })
    await expect(t.svc.inspect(ISSUE42)).resolves.toEqual({ uncommitted: 0, unpushed: 2 })
    expect(t.find((a) => a[0] === 'rev-list')[0]).toEqual(['rev-list', '--count', 'HEAD', '--not', `--exclude=${BR42}`, '--branches'])
  })

  it('미push 수: origin 이 있으면 origin 에 없는 커밋(기존 동작)', async () => {
    const P = '/home/u/wt/42'
    const t = setup({ mainExists: true, sim: { unpushed: 1, worktrees: new Map([[P, BR42]]), local: new Set([BR42]) }, entries: [[ID42, { path: P, branch: BR42 }]] })
    await t.svc.inspect(ISSUE42)
    expect(t.find((a) => a[0] === 'rev-list')[0]).toEqual(['rev-list', '--count', 'HEAD', '--not', '--remotes=origin'])
  })
})
