// 이슈 열기(openIssue)·worktree 삭제(deleteWorktree) 도메인 서비스.
// Frontend Plan "src/lib/worktree.ts" 규칙을 따른다. 모든 OS 접근은 호스트 인터페이스(데스크탑 Tauri·CLI Node) 경유.
import { TemplateError, isSameOrInside, normalizePath, renderBranch, renderPath, slug as slugOf } from '@minmo/api-client'
import type { Effective, PathContext, Platform, SettingsValues } from '@minmo/api-client'

import { isOfflineError } from './apiErrors'
import type { CmdResult, GitHost, ScriptRunResult, WorktreeHost } from './host'
import { DEFAULT_IGNORED_COPY_EXCLUDE, IGNORED_COPY_OFF } from './settings'

export type IssueTarget = {
  owner: string
  repo: string
  /** Why: 이름과 무관한 세션 키도 이슈 번호·etc와 같은 방식으로 저장한다. */
  key: string
  /** Why: 이슈 번호가 없는 작업은 null 이다. */
  number: number | null
  title: string
}

export type SessionKind = 'original' | 'session' | 'folder' | 'folder-original'

export function sessionKind(key: string): SessionKind | undefined {
  return /^(original|session|folder|folder-original)-[a-f0-9]{12}$/.exec(key)?.[1] as SessionKind | undefined
}

export function isDirectSession(key: string): boolean {
  const kind = sessionKind(key)
  return kind !== undefined && kind !== 'session'
}

export function issueLabel(t: IssueTarget): string {
  if (t.number !== null) return `#${t.number} ${t.title}`
  return sessionKind(t.key) ? t.title : '기타'
}

/** Why: main은 생성 당시의 저장소 위치다. 이전 버전의 기록에는 없다. */
export type WorktreeEntry = { path: string; branch: string; main?: string }

/**
 * 이슈의 브랜치명 + 경로 템플릿 컨텍스트. openIssue·트리 "경로 변경됨" 배지(EC-24)·설정 미리보기가
 * 같은 규칙으로 계산해야 서로 어긋나지 않는다. checkEtcConflict 면 기타 브랜치와 충돌 시 TemplateError.
 */
export function issueBranchContext(
  values: Pick<SettingsValues, 'branchTemplate' | 'etcBranchName'>,
  t: IssueTarget,
  /** nickname: 경로 템플릿 {alias} 값(이 PC 의 저장소 별칭) — 없으면 repo */
  env: { home: string; platform: Platform; nickname?: string },
  opts: { checkEtcConflict: boolean },
): { branch: string; ctx: PathContext } {
  const branch =
    sessionKind(t.key) === 'session'
      ? `minmo/${t.key}`
      : t.number === null
      ? values.etcBranchName
      : renderBranch(
          values.branchTemplate,
          { number: t.number, title: t.title },
          opts.checkEtcConflict ? { etcBranchName: values.etcBranchName } : undefined,
        )
  const ctx: PathContext = {
    owner: t.owner,
    repo: t.repo,
    alias: env.nickname,
    branch,
    key: t.key,
    number: t.number,
    slug: t.number === null ? '' : slugOf(t.title),
    home: env.home,
    platform: env.platform,
  }
  return { branch, ctx }
}

/**
 * origin 원격이 없는 저장소인가(새로 만든 로컬 프로젝트 등). git 은 없는 원격에 종료 코드 2 를 준다 —
 * 그 밖의 실패(ssh 끊김 등)는 "없음"으로 보지 않는다(잘못 판단하면 fetch 를 건너뛴다)
 */
export async function lacksOrigin(gitRun: GitHost['gitRun'], cwd: string): Promise<boolean> {
  return (await gitRun(['-C', cwd, 'remote', 'get-url', 'origin'])).code === 2
}

/**
 * 다른 곳에 없는 HEAD 커밋 수 — origin 이 있으면 origin 어느 브랜치에도 없는 커밋,
 * 없으면 다른 로컬 브랜치에 없는 커밋(브랜치를 지우면 사라지는 것). git 실패 시 null(개수 불명)
 */
async function tryCountUnpushed(gitRun: GitHost['gitRun'], cwd: string): Promise<number | null> {
  let not = ['--remotes=origin']
  if (await lacksOrigin(gitRun, cwd)) {
    // Why: 같은 이름의 태그가 있으면 --short 결과가 heads/…로 바뀌어 자신의 커밋까지 제외할 수 있다.
    const head = await gitRun(['-C', cwd, 'symbolic-ref', '--quiet', 'HEAD'])
    const ref = head.stdout.trim()
    if (head.code !== 0 || !ref.startsWith('refs/heads/')) return null
    not = [`--exclude=${ref.slice('refs/heads/'.length)}`, '--branches']
  }
  const r = await gitRun(['-C', cwd, 'rev-list', '--count', 'HEAD', '--not', ...not])
  if (r.code !== 0) return null
  const n = Number.parseInt(r.stdout.trim(), 10)
  return Number.isNaN(n) ? null : n
}

/** 변경 탭 "미push" 표시용. 실패 시 0 — 삭제 판단에는 쓰지 않는다(inspect 는 실패를 null 로 구분) */
export async function countUnpushed(gitRun: GitHost['gitRun'], cwd: string): Promise<number> {
  return (await tryCountUnpushed(gitRun, cwd)) ?? 0
}

export interface WorktreePathStore {
  get(id: string): WorktreeEntry | undefined
  set(id: string, entry: WorktreeEntry): void
  delete(id: string): void
}

export type SetupStep = 'effective' | 'clone' | 'fetch' | 'prune' | 'branch' | 'worktree' | 'sparse' | 'localfiles' | 'ignored' | 'script'
export type SetupLogEvent = {
  issueId: string
  step: SetupStep
  status: 'start' | 'ok' | 'error' | 'cancelled' | 'log'
  /** git·스크립트 stderr 전문 등 */
  message?: string
}

export type WorktreeErrorCode =
  | 'main_not_repo'
  | 'path_exists_unregistered'
  | 'overlaps_main_clone'
  | 'branch_conflicts_etc'
  | 'git_failed'
  | 'server_required'
  | 'worktree_changed'
  | 'not_found'
  | 'path_not_absolute'

export class WorktreeError extends Error {
  code: WorktreeErrorCode
  path?: string
  stderr?: string
  constructor(code: WorktreeErrorCode, init?: { message?: string; path?: string; stderr?: string }) {
    super(init?.message ?? code)
    this.name = 'WorktreeError'
    this.code = code
    if (init?.path !== undefined) this.path = init.path
    if (init?.stderr !== undefined) this.stderr = init.stderr
  }
}

export type ScriptOutcome = { status: 'skipped' | 'succeeded' | 'failed' | 'cancelled'; exitCode: number | null }

export type OpenIssueResult = {
  issueId: string
  path: string
  branch: string
  /** 이번 호출에서 worktree 를 새로 만들었는가 (AC-06 전환이면 false) */
  created: boolean
  /** EC-24: 기존 worktree 경로가 현재 effective 로 계산한 경로와 다름 */
  pathChanged: boolean
  script: ScriptOutcome
}

/** 삭제 전 검사. null = git 실패로 개수 불명 → 데이터 손실 방지를 위해 확인을 요구한다(EC-15) */
export type DeleteCheck = { uncommitted: number | null; unpushed: number | null }
export type DeleteReview = DeleteCheck & {
  main: string
  path: string
  branch: string
  currentBranch: string | null
  head: string | null
  changes: string | null
}
export type DeleteOptions = {
  confirmed?: boolean
  review?: DeleteReview
  requireConfirmation?: boolean
  deleteBranch?: boolean
  /** Why: Git에 없는 편집기 초안 등도 실제 삭제 직전에 다시 확인한다. */
  beforeDelete?(): void
}
export type DeleteResult =
  | { status: 'deleted'; retainedBranch?: string }
  | ({ status: 'needs_confirmation'; review: DeleteReview } & DeleteCheck)

export interface WorktreeDeps {
  tauri: WorktreeHost
  getEffective(owner: string, repo: string): Promise<Pick<Effective, 'values'>>
  defaultBranch(owner: string, repo: string): Promise<string>
  pathStore: WorktreePathStore
  home: string
  platform: Platform
  /** 로컬 파일 보관 폴더를 직접 정한다(undefined 면 메인 clone 의 형제 `_local`) — 가져온 기존 저장소처럼 형제 폴더를 쓸 수 없을 때 */
  localDirFor?(main: string): string | undefined
  originalFolder?(t: IssueTarget): Promise<string | undefined>
  /** 이 기기(호스트)의 기본 폴더(applyBaseDir) — 실행 중에 바뀔 수 있어 쓸 때마다 읽는다 */
  baseDir?(): string | undefined
  /** 경로 템플릿 {alias} 값(저장소 별칭) — 실행 중에 바뀔 수 있어 쓸 때마다 읽는다. undefined 면 repo */
  repoNickname?(owner: string, repo: string): string | undefined
  onLog?(e: SetupLogEvent): void
  onReady?(issueId: string, entry: WorktreeEntry): void
  newRunId?(): string
}

export interface WorktreeService {
  currentBranch(path: string): Promise<string>
  openIssue(t: IssueTarget): Promise<OpenIssueResult>
  /** 진행 중인 생성 후 스크립트 취소 (EC-21) */
  cancelSetup(t: IssueTarget): Promise<void>
  /** [다시 실행] — 수동 재실행 */
  rerunScript(t: IssueTarget): Promise<ScriptOutcome>
  inspect(t: IssueTarget): Promise<DeleteCheck>
  deleteWorktree(t: IssueTarget, opts?: DeleteOptions): Promise<DeleteResult>
  /** 이 저장소의 로컬 파일 보관 폴더 — worktree 가 있으면 그 메인 clone 기준(설정 변경과 무관) */
  localFilesDirFor(t: IssueTarget): Promise<string>
}

/** 미커밋·미push 가 있거나 개수를 확인하지 못했으면 사용자 확인이 필요하다 */
export function needsConfirmation(c: DeleteCheck): boolean {
  return c.uncommitted === null || c.unpushed === null || c.uncommitted > 0 || c.unpushed > 0
}

/** 레포별 로컬 파일 보관 폴더: 메인 clone 의 형제 `_local` (기본 ~/minmo-workspaces/{owner}/{repo}/_local) */
export function localFilesDir(main: string, platform: Platform): string {
  // normalizePath 는 Windows 에서 소문자로 바꾸므로(비교용) 표시·생성용 경로는 구분자만 맞춘다
  const sep = platform === 'win32' ? '\\' : '/'
  const n = main.replace(/[\\/]+/g, sep).replace(/[\\/]+$/, '')
  const i = n.lastIndexOf(sep)
  return `${i > 0 ? n.slice(0, i) : n}${sep}_local`
}

/** sparsePaths 설정 → cone 디렉터리 목록(빈 줄·앞뒤 공백·끝 / 제거). 빈 목록 = 전체 체크아웃 */
export function sparseDirs(v: string): string[] {
  return v
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/\/+$/, ''))
    .filter(Boolean)
}

/** ignoredCopyExclude 설정 → 뺄 이름 집합. null = 가져오지 않음. 값이 없으면(이전 서버) 기본 목록 */
export function ignoredCopyNames(v: string | undefined | null): Set<string> | null {
  const names = (v ?? DEFAULT_IGNORED_COPY_EXCLUDE)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (names.length === 1 && names[0] === IGNORED_COPY_OFF) return null
  return new Set(names)
}

/** 이름 비교용 — Windows·macOS 는 대소문자를 가리지 않는 파일시스템이 기본이다 */
const foldName = (name: string, platform: Platform) => (platform === 'linux' ? name : name.toLowerCase())

/**
 * `git ls-files --others --ignored --exclude-standard --directory -z` 출력 → 가져올 상대 경로(폴더는 끝에 `/`).
 * 통째로 무시된 폴더는 `dir/` 한 줄로 온다. 경로의 어느 단계든 exclude 에 있으면 뺀다(폴더 안쪽은 호스트가 훑으며 거른다).
 * sparse 가 있으면 체크아웃되는 곳만: 그 폴더 안, 그리고 최상위·그 폴더의 상위 폴더들의 직속 파일(cone 규칙)
 */
export function ignoredPathsToCopy(stdout: string, exclude: ReadonlySet<string>, sparse: readonly string[], platform: Platform = 'linux'): string[] {
  const skip = new Set([...exclude].map((n) => foldName(n, platform)))
  const out: string[] = []
  for (const raw of stdout.split('\0')) {
    // U+FFFD: UTF-8 이 아닌 이름이 깨져 온 것 — 그 이름으로는 원본을 찾지 못한다.
    // `\`·줄바꿈이 든 이름은 호스트마다 다르게 풀려(구분자·줄 단위 전달) 하나 때문에 전체가 거부되므로 여기서 뺀다
    if (raw === '' || /[\uFFFD\\\r\n]/.test(raw)) continue
    const isDir = raw.endsWith('/')
    const rel = isDir ? raw.slice(0, -1) : raw
    const segs = rel.split('/')
    if (segs.some((s) => s === '' || s === '.' || s === '..' || s === '.git' || skip.has(foldName(s, platform)))) continue
    if (sparse.length > 0) {
      const parent = segs.slice(0, -1).join('/')
      const inCone = sparse.some((d) => rel === d || rel.startsWith(`${d}/`))
      const directFile = !isDir && (parent === '' || sparse.some((d) => d.startsWith(`${parent}/`)))
      if (!inCone && !directFile) continue
    }
    out.push(raw)
  }
  return out
}

/** 생성 후 스크립트는 실행 셸이 OS 마다 달라 두 벌이다 — Windows 는 PowerShell, 그 외(macOS·Linux·원격 호스트)는 sh */
export function scriptFor(values: Pick<SettingsValues, 'postCreateScript' | 'postCreateScriptPosix'>, platform: Platform): string {
  return platform === 'win32' ? values.postCreateScript : values.postCreateScriptPosix
}

/** 렌더한 경로가 이 OS 의 절대 경로인지 — Windows 는 드라이브·UNC, 그 외는 / 시작 */
export function isAbsoluteFor(path: string, platform: Platform): boolean {
  return platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]/.test(path) : path.startsWith('/')
}

/** 경로 설정의 기본 뿌리 — 기기(호스트)의 기본 폴더가 대신하는 부분 */
export const DEFAULT_WORKSPACE_ROOT = '~/minmo-workspaces'

/**
 * 경로 템플릿이 기본 뿌리(~/minmo-workspaces)로 시작하면 그 부분을 이 기기의 기본 폴더로 바꾼다.
 * 경로 설정은 모든 기기가 함께 쓰므로(서버는 호스트를 모른다) 기기마다 다른 위치는 이렇게만 정한다.
 * 뿌리를 다른 값으로 바꾼 템플릿은 사용자가 위치를 직접 정한 것이라 그대로 둔다.
 */
export function applyBaseDir(template: string, baseDir: string | undefined | null): string {
  const base = baseDir?.trim().replace(/[\\/]+$/, '')
  // Windows 식 구분자로 적은 같은 뿌리(~\minmo-workspaces)도 받는다
  if (!base || !template.replace(/^~\\/, '~/').startsWith(DEFAULT_WORKSPACE_ROOT)) return template
  const rest = template.slice(DEFAULT_WORKSPACE_ROOT.length)
  // ~/minmo-workspaces2 처럼 이름만 같은 앞부분은 다른 폴더다
  return rest === '' || rest[0] === '/' || rest[0] === '\\' ? base + rest : template
}

/** 경로를 뿌리(`/`·`C:\`·`\\srv\share\`, 없으면 '')와 나머지 단계로 나눈다 */
function splitRoot(path: string, platform: Platform): { root: string; segs: string[] } {
  const rest = (head: string) => path.slice(head.length).split(/[\\/]+/).filter(Boolean)
  if (platform !== 'win32') return path.startsWith('/') ? { root: '/', segs: rest('/') } : { root: '', segs: rest('') }
  const drive = /^[A-Za-z]:/.exec(path)
  if (drive) return { root: `${drive[0]}\\`, segs: rest(drive[0]) }
  const unc = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(path)
  if (unc) return { root: `\\\\${unc[1]}\\${unc[2]}\\`, segs: rest(unc[0]) }
  return { root: '', segs: rest('') }
}

/** 원본 기준 경로인가 — 첫 단계가 `.`·`..`(상대), 또는 Windows 에서 구분자 하나로 시작(원본 드라이브의 루트) */
function fromMainKind(path: string, platform: Platform): 'relative' | 'driveRoot' | null {
  const first = path.split(/[\\/]/)[0]
  if (first === '.' || first === '..') return 'relative'
  return platform === 'win32' && /^[\\/](?![\\/])/.test(path) ? 'driveRoot' : null
}

/**
 * 렌더한 worktree 경로를 원본(메인 clone·기준 저장소·로컬 저장소 폴더) 기준으로 푼다.
 * 경로 설정은 기기 간 공유된다 — 원본 기준으로 적으면 기기마다 원본 위치가 달라도 같은 모양으로 놓인다.
 * - 첫 단계가 `.`·`..` → 원본 기준 상대 경로(`..` 는 루트 위로 가지 않는다)
 * - Windows 에서 구분자 하나로 시작 → 원본이 있는 드라이브(UNC 는 공유)의 루트
 * - 그 밖(~ 를 푼 경로·절대 경로) → 그대로
 */
export function resolveFromMain(path: string, main: string, platform: Platform): string {
  const kind = fromMainKind(path, platform)
  if (!kind) return path
  const sep = platform === 'win32' ? '\\' : '/'
  const base = splitRoot(main, platform)
  const out = kind === 'relative' ? [...base.segs] : []
  for (const seg of path.split(/[\\/]+/)) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return base.root + out.join(sep)
}

/** 이슈의 메인 clone·worktree 경로 — openIssue·"경로 변경됨" 배지·설정 미리보기가 같은 규칙으로 계산한다 */
export function issuePaths(
  values: Pick<SettingsValues, 'mainClonePath' | 'worktreePath'>,
  ctx: PathContext,
  baseDir?: string | null,
): { main: string; path: string } {
  const main = renderPath(applyBaseDir(values.mainClonePath, baseDir), ctx)
  const base = applyBaseDir(values.worktreePath, baseDir)
  const template = sessionKind(ctx.key) === 'session' && !/\{(key|branch)\}/.test(base) ? `${base}/{key}` : base
  const rendered = renderPath(template, ctx)
  // 시작은 템플릿으로 본다 — 앞 토큰이 빈 값(★기타의 {number} 등)이라 렌더 결과만 구분자로 시작해도 드라이브 루트로 풀지 않게
  const path = fromMainKind(template, ctx.platform) ? resolveFromMain(rendered, main, ctx.platform) : rendered
  return { main, path }
}

/** worktreePathMap 키 */
export function worktreeId(owner: string, repo: string, key: string): string {
  return `${owner}/${repo}#${key}`
}

type Plan = {
  issueId: string
  values: SettingsValues
  branch: string
  /** 현재 effective 로 계산한 worktree 경로 */
  path: string
  main: string
  /** 로컬 파일 보관 폴더 */
  local: string
}

type RunningScript = { runId: string; done: Promise<ScriptRunResult> }

const SKIPPED: ScriptOutcome = { status: 'skipped', exitCode: null }

const cloneUrl = (owner: string, repo: string) => `https://github.com/${owner}/${repo}.git`

type Registration = { path: string; branch: string; head: string; prunable: boolean }

function originalCheckout(main: string, platform: Platform): string {
  return /[\\/]_main$/.test(main) ? resolveFromMain('../_original', main, platform) : `${main}-original`
}

function requireManaged(t: IssueTarget) {
  if (isDirectSession(t.key)) throw new WorktreeError('not_found', { message: '원본 폴더는 작업 폴더로 관리하지 않습니다' })
}

/** Why: -z는 한글·공백을 인용하지 않는다. 구형 호스트의 줄 단위 결과도 읽는다. */
function registrations(stdout: string): Registration[] {
  const nul = stdout.includes('\0')
  const result: Registration[] = []
  for (const block of stdout.split(nul ? '\0\0' : /\r?\n\r?\n/)) {
    const lines = block.split(nul ? '\0' : /\r?\n/)
    const field = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length) ?? ''
    const path = field('worktree ')
    if (path)
      result.push({
        path,
        branch: field('branch refs/heads/'),
        head: field('HEAD '),
        prunable: lines.some((l) => l === 'prunable' || l.startsWith('prunable ')),
      })
  }
  return result
}

function findRegistered(stdout: string, path: string, platform: Platform): Registration | undefined {
  const target = normalizePath(path, platform)
  return registrations(stdout).find((wt) => normalizePath(wt.path, platform) === target)
}

function changedWorktree(message = '삭제할 작업 폴더나 변경 내용이 달라졌습니다. 상태를 확인하고 다시 시도하세요.') {
  return new WorktreeError('worktree_changed', { message })
}

function sameReview(a: DeleteReview, b: DeleteReview): boolean {
  return (
    a.main === b.main &&
    a.path === b.path &&
    a.branch === b.branch &&
    a.currentBranch === b.currentBranch &&
    a.head === b.head &&
    a.changes === b.changes &&
    a.unpushed === b.unpushed
  )
}

export function createWorktreeService(deps: WorktreeDeps): WorktreeService {
  const { tauri, platform } = deps
  /** 이슈별 in-flight 중복 제거 */
  const inflight = new Map<string, Promise<OpenIssueResult>>()
  /** 저장소별 mutex (git 조작 구간만) */
  const repoLocks = new Map<string, Promise<void>>()
  /** 이슈별 실행 중인 생성 후 스크립트 */
  const running = new Map<string, RunningScript>()
  /** Why: 이슈별 진행 중인 보관 파일·무시된 파일 복사 — 삭제가 끝나기를 기다린다(복사가 지운 폴더를 다시 만들지 않게) */
  const copying = new Map<string, Promise<void>>()
  /** 삭제가 진행 중인 이슈 — 그 사이 끝난 복사 뒤에 스크립트를 시작하지 않는다 */
  const deleting = new Set<string>()
  const checkingDeletion = new Set<string>()
  let seq = 0
  const newRunId = deps.newRunId ?? (() => globalThis.crypto?.randomUUID?.() ?? `run-${Date.now()}-${++seq}`)

  const log = (issueId: string, step: SetupStep, status: SetupLogEvent['status'], message?: string) =>
    deps.onLog?.({ issueId, step, status, ...(message !== undefined ? { message } : {}) })

  async function withRepoLock<T>(owner: string, repo: string, fn: () => Promise<T>): Promise<T> {
    const key = `${owner}/${repo}`.toLowerCase()
    const prev = repoLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((r) => (release = r))
    const tail = prev.then(() => mine)
    repoLocks.set(key, tail)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (repoLocks.get(key) === tail) repoLocks.delete(key)
    }
  }

  async function gitOrThrow(issueId: string, step: SetupStep, args: string[]): Promise<CmdResult> {
    const res = await tauri.gitRun(args)
    if (res.code !== 0) {
      const stderr = res.stderr.trim()
      log(issueId, step, 'error', stderr || `git ${args.join(' ')} 실패(${res.code})`)
      throw new WorktreeError('git_failed', { message: stderr || `git 실패(${res.code})`, stderr: res.stderr })
    }
    return res
  }

  async function loadEffective(owner: string, repo: string): Promise<Pick<Effective, 'values'>> {
    try {
      return await deps.getEffective(owner, repo)
    } catch (e) {
      // EC-17: 캐시도 없이 서버에 닿지 못하면 이슈를 열 수 없다
      if (isOfflineError(e)) {
        throw new WorktreeError('server_required', { message: '서버 연결 필요 — 설정을 불러올 수 없습니다' })
      }
      throw e
    }
  }

  const localDir = (main: string) => deps.localDirFor?.(main) ?? localFilesDir(main, platform)

  /** 새 worktree(브랜치)의 .gitignore 로도 무시되는 것만 남긴다 — 원본 브랜치에서만 무시되던 파일이 새 브랜치에서 커밋 대상으로 보이지 않게 */
  async function stillIgnored(p: Plan, rels: string[]): Promise<string[]> {
    const kept: string[] = []
    // 인자로 넘기므로 명령줄 길이 제한(Windows 약 32K)에 걸리지 않게 나눈다
    for (let i = 0; i < rels.length; i += 100) {
      const chunk = rels.slice(i, i + 100)
      const r = await tauri.gitRun(['-C', p.path, '-c', 'core.quotePath=false', 'check-ignore', '--', ...chunk])
      // 1 = 무시되는 것이 없음. 그 밖의 실패는 판단할 수 없으니 가져오지 않는다
      if (r.code === 1) continue
      if (r.code !== 0) throw new Error(r.stderr.trim() || `git check-ignore 실패(${r.code})`)
      // 따옴표·제어문자가 든 이름은 git 이 인용해 내보내 여기서 맞지 않는다 → 가져오지 않는 쪽으로 떨어진다
      const hit = new Set(r.stdout.split(/\r?\n/))
      kept.push(...chunk.filter((c) => hit.has(c)))
    }
    return kept
  }

  /**
   * .gitignore 로 빠져 새 worktree 에 없는 파일(.env 등)을 원본(메인 저장소 = 로컬·기준 저장소 폴더)에서 가져온다.
   * 다른 worktree 는 원본으로 쓰지 않는다(#110). 큰 폴더는 설정의 제외 목록으로 뺀다
   */
  async function copyIgnored(p: Plan): Promise<void> {
    const exclude = ignoredCopyNames(p.values.ignoredCopyExclude)
    if (!exclude) return
    const bare = await tauri.gitRun(['-C', p.main, 'rev-parse', '--is-bare-repository'])
    if (bare.code !== 0) {
      log(p.issueId, 'ignored', 'error', bare.stderr.trim() || '원본 폴더를 확인하지 못했습니다')
      return
    }
    // 앱이 만든 _main 은 체크아웃이 없는 bare 라 가져올 파일이 없다
    if (bare.stdout.trim() !== 'false') {
      log(p.issueId, 'ignored', 'ok', '원본 폴더가 bare 저장소라 건너뜁니다')
      return
    }
    // --directory: 통째로 무시된 폴더(node_modules 등)를 한 줄로 받아, 뺄 폴더 안을 훑지 않는다
    const ls = await gitOrThrow(p.issueId, 'ignored', ['-C', p.main, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
    const found = ls.stdout.split('\0').filter(Boolean).length
    const rels = await stillIgnored(p, ignoredPathsToCopy(ls.stdout, exclude, sparseDirs(p.values.sparsePaths), platform))
    // 0개여도 남긴다 — 무엇이 걸러졌는지 보여야 "왜 안 가져왔나"를 진단할 수 있다
    const counts = `(발견 ${found}항목 · 제외 ${found - rels.length}항목)`
    if (rels.length === 0) {
      log(p.issueId, 'ignored', 'ok', `가져올 무시된 파일 없음 ${counts}`)
      return
    }
    log(p.issueId, 'ignored', 'start', p.main)
    const n = await tauri.copyPaths(p.main, p.path, rels.map((r) => r.replace(/\/$/, '')), [...exclude])
    log(p.issueId, 'ignored', 'ok', `무시된 파일 ${n}개 복사 ${counts}`)
  }

  async function plan(t: IssueTarget): Promise<Plan> {
    const issueId = worktreeId(t.owner, t.repo, t.key)
    log(issueId, 'effective', 'start')
    const values = (await loadEffective(t.owner, t.repo)).values
    let resolved: { branch: string; ctx: PathContext }
    try {
      resolved = issueBranchContext(values, t, { home: deps.home, platform, nickname: deps.repoNickname?.(t.owner, t.repo) }, { checkEtcConflict: true })
    } catch (e) {
      if (e instanceof TemplateError) {
        log(issueId, 'effective', 'error', '브랜치명이 기타 브랜치와 충돌')
        throw new WorktreeError('branch_conflicts_etc', { message: '브랜치명이 기타 브랜치와 충돌합니다' })
      }
      throw e
    }
    const { branch, ctx } = resolved
    const { main, path } = issuePaths(values, ctx, deps.baseDir?.())
    // 설정은 기기 간 공유된다 — 다른 OS 용 절대 경로(예: Linux 에서 C:\...)로는 clone 하지 않는다.
    // 원본(main)을 먼저 본다 — worktree 의 상대 경로는 원본이 절대 경로일 때만 뜻이 있다
    for (const [p, hint] of [
      [main, '~ 또는 절대 경로'],
      [path, '. (원본 기준)·~·절대 경로'],
    ] as const) {
      if (!isAbsoluteFor(p, platform)) {
        log(issueId, 'effective', 'error', `이 OS 에서 쓸 수 없는 경로입니다: ${p}`)
        throw new WorktreeError('path_not_absolute', {
          path: p,
          message: `이 OS 에서 쓸 수 없는 경로입니다(절대 경로 아님): ${p} — 설정의 경로는 ${hint}로 시작하게 하세요`,
        })
      }
    }
    // EC-23: worktree 가 메인 clone 과 같거나 그 하위면 중단. 상위 폴더도 막는다(원본 기준 `..` 로 원본을 품는 폴더가 될 수 있다)
    if (isSameOrInside(path, main, platform) || isSameOrInside(main, path, platform)) {
      log(issueId, 'effective', 'error', `worktree 경로가 메인 clone 과 겹칩니다: ${path}`)
      throw new WorktreeError('overlaps_main_clone', { path, message: 'worktree 경로가 메인 clone 경로와 겹칩니다' })
    }
    if (isSameOrInside(path, originalCheckout(main, platform), platform)) {
      throw new WorktreeError('overlaps_main_clone', { path, message: '작업 폴더가 원본 작업 폴더와 겹칩니다.' })
    }
    const local = localDir(main)
    if (isSameOrInside(path, local, platform)) {
      log(issueId, 'effective', 'error', `worktree 경로가 로컬 파일 보관 폴더와 겹칩니다: ${path}`)
      throw new WorktreeError('overlaps_main_clone', { path, message: 'worktree 경로가 로컬 파일 보관 폴더(_local)와 겹칩니다' })
    }
    log(issueId, 'effective', 'ok')
    return { issueId, values, branch, path, main, local }
  }

  async function resolveDefaultBranch(t: IssueTarget, main: string, noOrigin = false): Promise<string> {
    try {
      return await deps.defaultBranch(t.owner, t.repo)
    } catch {
      // GitHub 조회 실패(또는 GitHub 저장소가 아님) → origin/HEAD, origin 이 없으면 메인 저장소의 현재 브랜치로 추정
      const ref = async (name: string) => {
        const r = await tauri.gitRun(['-C', main, 'symbolic-ref', '--short', name])
        return r.code === 0 ? r.stdout.trim().replace(/^origin\//, '') : ''
      }
      // origin/HEAD 는 clone 할 때만 생긴다(직접 remote 를 붙인 저장소에는 없다) → 그때도 현재 브랜치로
      return (noOrigin ? '' : await ref('refs/remotes/origin/HEAD')) || (await ref('HEAD')) || 'main'
    }
  }

  async function runScript(
    issueId: string,
    t: IssueTarget,
    where: { cwd: string; branch: string; main: string; defaultBranch: string },
    script: string,
  ): Promise<ScriptOutcome> {
    if (script.trim() === '') return SKIPPED
    const runId = newRunId()
    let unlisten: () => void
    try {
      unlisten = await tauri.onScriptLog((e) => {
        if (e.runId === runId) log(issueId, 'script', 'log', e.line)
      })
    } catch (e) {
      log(issueId, 'script', 'error', e instanceof Error ? e.message : String(e))
      return { status: 'failed', exitCode: null }
    }
    // Why: 기본 브랜치 조회와 리스너 등록 중 삭제가 시작됐을 수 있다.
    if (deleting.has(issueId) || deps.pathStore.get(issueId)?.path !== where.cwd) {
      unlisten()
      return SKIPPED
    }
    log(issueId, 'script', 'start')
    const env: Record<string, string> = {
      MINMO_OWNER: t.owner,
      MINMO_REPO: t.repo,
      MINMO_BRANCH: where.branch,
      MINMO_ISSUE_KEY: t.key,
      MINMO_ISSUE_NUMBER: t.number === null ? '' : String(t.number),
      MINMO_WORKTREE: where.cwd,
      MINMO_MAIN_CLONE: where.main,
      MINMO_DEFAULT_BRANCH: where.defaultBranch,
    }
    try {
      const done = tauri.scriptRun({ runId, cwd: where.cwd, script, env })
      running.set(issueId, { runId, done })
      const r = await done
      if (r.cancelled) {
        log(issueId, 'script', 'cancelled')
        return { status: 'cancelled', exitCode: null }
      }
      if (r.exitCode === 0) {
        log(issueId, 'script', 'ok')
        return { status: 'succeeded', exitCode: 0 }
      }
      // EC-19: 실패해도 worktree 는 유지하고 이슈는 열린다
      log(issueId, 'script', 'error', `종료 코드 ${r.exitCode}`)
      return { status: 'failed', exitCode: r.exitCode }
    } catch (e) {
      log(issueId, 'script', 'error', e instanceof Error ? e.message : String(e))
      return { status: 'failed', exitCode: null }
    } finally {
      if (running.get(issueId)?.runId === runId) running.delete(issueId)
      unlisten()
    }
  }

  async function copyLocalFiles(p: Plan): Promise<void> {
    const { issueId } = p
    // Why: 보관해 둔 로컬 파일(.env 등)을 스크립트보다 먼저 넣는다 — 스크립트가 그 값을 쓸 수 있게
    try {
      const n = await tauri.copyTree(p.local, p.path)
      if (n > 0) log(issueId, 'localfiles', 'ok', `로컬 파일 ${n}개 복사`)
    } catch (e) {
      log(issueId, 'localfiles', 'error', e instanceof Error ? e.message : String(e))
    }

    // Why: 보관 파일이 먼저다(덮어쓰지 않으므로 보관해 둔 .env 가 이긴다)
    await copyIgnored(p).catch((e: unknown) => {
      if (!(e instanceof WorktreeError)) log(issueId, 'ignored', 'error', e instanceof Error ? e.message : String(e))
    })
  }

  async function ensureMain(t: IssueTarget, p: Pick<Plan, 'main' | 'issueId'>, allowClone = true) {
    const { issueId } = p
    if (await tauri.pathExists(p.main)) {
      // Why: 하위 폴더에서 --git-dir만 확인하면 상위 저장소의 브랜치를 원본으로 잘못 쓸 수 있다.
      const r = await tauri.gitRun(['-C', p.main, 'rev-parse', '--git-dir', '--show-prefix'])
      if (r.code !== 0 || r.stdout.trimEnd().includes('\n')) {
        log(issueId, 'clone', 'error', `메인 clone 경로가 git 저장소가 아닙니다: ${p.main}`)
        throw new WorktreeError('main_not_repo', {
          path: p.main,
          stderr: r.stderr,
          message: `메인 clone 경로가 git 저장소가 아닙니다 — 직접 확인 후 정리하세요: ${p.main}`,
        })
      }
    } else {
      if (!allowClone) throw new WorktreeError('not_found', { message: '원본 폴더가 없습니다.' })
      log(issueId, 'clone', 'start', p.main)
      // Why: clone이 끝난 시점에 이미 bare여야 다른 창이 비어 있는 작업 트리를 원본으로 열지 않는다.
      const r = await tauri.gitRun(['clone', '--filter=blob:none', '--no-checkout', '--config', 'core.bare=true', cloneUrl(t.owner, t.repo), p.main])
      if (r.code !== 0) {
        // Why: 같은 경로를 먼저 복제한 다른 창의 저장소일 수 있다. 실패 경로는 git에 맡긴다.
        log(issueId, 'clone', 'error', r.stderr.trim() || `git clone 실패(${r.code})`)
        throw new WorktreeError('git_failed', { message: r.stderr.trim() || 'git clone 실패', stderr: r.stderr })
      }
      log(issueId, 'clone', 'ok')
    }
  }

  async function currentBranch(path: string) {
    const branch = await tauri.gitRun(['-C', path, 'symbolic-ref', '--quiet', 'HEAD'])
    const ref = branch.stdout.trim()
    return branch.code === 0 && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : 'HEAD'
  }

  async function openOriginal(t: IssueTarget): Promise<OpenIssueResult> {
    const issueId = worktreeId(t.owner, t.repo, t.key)
    const ready = (path: string, branch: string, created = false): OpenIssueResult => ({
      issueId, path, branch, created, pathChanged: false, script: SKIPPED,
    })
    const source = await deps.originalFolder?.(t)
    if (sessionKind(t.key)?.startsWith('folder')) {
      if (!source) throw new WorktreeError('not_found', { message: '일반 폴더가 없습니다.' })
      return ready(source, '')
    }
    let main = source
    if (!main) {
      const { values } = await loadEffective(t.owner, t.repo)
      const { ctx } = issueBranchContext(values, { ...t, key: 'etc' }, { home: deps.home, platform, nickname: deps.repoNickname?.(t.owner, t.repo) }, { checkEtcConflict: false })
      main = renderPath(applyBaseDir(values.mainClonePath, deps.baseDir?.()), ctx)
    }
    if (!isAbsoluteFor(main, platform)) throw new WorktreeError('path_not_absolute', { path: main, message: '원본 폴더의 절대 경로를 확인하세요.' })
    await ensureMain(t, { main, issueId }, !source)
    const bare = await gitOrThrow(issueId, 'clone', ['-C', main, 'rev-parse', '--is-bare-repository'])
    if (bare.stdout.trim() !== 'true') {
      return ready(main, await currentBranch(main))
    }

    // Why: bare 원본은 작업 파일이 없다. 같은 저장소의 원본 세션은 하나의 체크아웃을 공유한다.
    const path = originalCheckout(main, platform)
    const list = await gitOrThrow(issueId, 'worktree', ['-C', main, 'worktree', 'list', '--porcelain', '-z'])
    const existing = findRegistered(list.stdout, path, platform)
    if (await tauri.pathExists(path)) {
      if (!existing || existing.prunable) throw new WorktreeError('path_exists_unregistered', { path, message: '원본 작업 폴더를 확인하세요.' })
      return ready(path, existing.branch || 'HEAD')
    }
    const branch = await resolveDefaultBranch(t, main)
    const occupied = registrations(list.stdout).some((wt) => wt.branch === branch && !wt.prunable)
    const local = (await tauri.gitRun(['-C', main, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0
    const ref = local ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`
    const args = occupied ? ['--no-track', '-b', 'minmo/original', path, ref] : local ? [path, branch] : ['--track', '-b', branch, path, ref]
    await gitOrThrow(issueId, 'worktree', ['-C', main, 'worktree', 'add', ...args])
    return ready(path, occupied ? 'minmo/original' : branch, true)
  }

  async function doOpen(t: IssueTarget): Promise<OpenIssueResult> {
    if (isDirectSession(t.key)) return withRepoLock(t.owner, t.repo, () => openOriginal(t))
    const p = await plan(t)
    const { issueId } = p

    // AC-06 / EC-24: 이미 만든 worktree 는 이동하지 않고 그대로 전환
    const existing = deps.pathStore.get(issueId)
    if (existing && (await tauri.pathExists(existing.path))) {
      const live = await registration(existing.main ?? existing.path, existing.path)
      if (!live?.branch || live.prunable) throw changedWorktree('등록된 작업 브랜치가 없습니다. 작업 폴더와 HEAD를 확인하세요.')
      return {
        issueId,
        path: existing.path,
        branch: live.branch,
        created: false,
        pathChanged: normalizePath(existing.path, platform) !== normalizePath(p.path, platform),
        script: SKIPPED,
      }
    }

    let defaultBranch: string | undefined
    // git 조작 구간만 repo mutex 로 직렬화한다. 스크립트 실행 중에는 쥐지 않는다
    // (deleteWorktree 가 스크립트를 먼저 취소한 뒤 mutex 를 잡으므로 교착 방지).
    const outcome = await withRepoLock(t.owner, t.repo, async () => {
      await ensureMain(t, p)

      // origin 이 없는 로컬 저장소는 받아 올 곳이 없다 — 로컬 브랜치만으로 진행한다
      const noOrigin = await lacksOrigin(tauri.gitRun, p.main)
      if (noOrigin) {
        log(issueId, 'fetch', 'ok', 'origin 원격이 없어 건너뜁니다')
      } else {
        log(issueId, 'fetch', 'start')
        await gitOrThrow(issueId, 'fetch', ['-C', p.main, 'fetch', 'origin', '--prune'])
        log(issueId, 'fetch', 'ok')
      }

      log(issueId, 'prune', 'start')
      await gitOrThrow(issueId, 'prune', ['-C', p.main, 'worktree', 'prune'])
      log(issueId, 'prune', 'ok')

      if (await tauri.pathExists(p.path)) {
        const list = await gitOrThrow(issueId, 'worktree', ['-C', p.main, 'worktree', 'list', '--porcelain', '-z'])
        const registered = findRegistered(list.stdout, p.path, platform)
        if (registered === undefined) {
          // EC-09: git 에 등록되지 않은 기존 경로 — 아무것도 지우지 않고 중단
          log(issueId, 'worktree', 'error', `경로가 이미 있지만 git worktree 가 아닙니다: ${p.path}`)
          throw new WorktreeError('path_exists_unregistered', {
            path: p.path,
            message: `경로가 이미 있지만 git worktree 가 아닙니다: ${p.path}`,
          })
        }
        if (!registered.branch || registered.prunable) throw changedWorktree('분리된 HEAD입니다. 브랜치로 전환한 뒤 다시 여세요.')
        const branch = registered.branch
        deps.pathStore.set(issueId, { path: p.path, branch, main: p.main })
        return { created: false, branch }
      }

      // 브랜치 결정: 로컬 재사용 → 원격 추적 → default_branch 에서 생성
      log(issueId, 'branch', 'start', p.branch)
      const b = p.branch
      const hasLocal = (await tauri.gitRun(['-C', p.main, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`])).code === 0
      let addArgs: string[]
      if (hasLocal) {
        addArgs = ['worktree', 'add', p.path, b]
      } else {
        const hasRemote =
          !noOrigin &&
          (await tauri.gitRun(['-C', p.main, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`])).code === 0
        if (hasRemote) {
          // EC-08: 원격 브랜치를 새로 만들지 않고 추적
          addArgs = ['worktree', 'add', '--track', '-b', b, p.path, `origin/${b}`]
        } else {
          defaultBranch = await resolveDefaultBranch(t, p.main, noOrigin)
          // upstream 이 default 브랜치로 잡히지 않도록 --no-track (push -u 에서 설정)
          addArgs = ['worktree', 'add', '--no-track', '-b', b, p.path, noOrigin ? `refs/heads/${defaultBranch}` : `origin/${defaultBranch}`]
        }
      }
      log(issueId, 'branch', 'ok', b)

      // sparse: 체크아웃 없이 만든 뒤 지정 폴더만 체크아웃한다(부분 clone 이라 그 폴더의 blob 만 받는다)
      const dirs = sparseDirs(p.values.sparsePaths)
      if (dirs.length > 0) addArgs.splice(2, 0, '--no-checkout')

      log(issueId, 'worktree', 'start', p.path)
      const add = await tauri.gitRun(['-C', p.main, ...addArgs])
      if (add.code !== 0) {
        log(issueId, 'worktree', 'error', add.stderr.trim() || `git worktree add 실패(${add.code})`)
        // Why: 다른 창의 worktree add가 같은 경로에서 먼저 성공했을 수 있다.
        throw new WorktreeError('git_failed', { message: add.stderr.trim() || 'git worktree add 실패', stderr: add.stderr })
      }
      log(issueId, 'worktree', 'ok', p.path)

      if (dirs.length > 0) {
        log(issueId, 'sparse', 'start', dirs.join(', '))
        try {
          await gitOrThrow(issueId, 'sparse', ['-C', p.path, 'sparse-checkout', 'set', '--cone', '--end-of-options', ...dirs])
          await gitOrThrow(issueId, 'sparse', ['-C', p.path, 'read-tree', '-mu', 'HEAD'])
        } catch (e) {
          // 체크아웃이 비어 있는 worktree 를 남기지 않는다(브랜치는 남겨 다음 열기에서 재사용)
          await tauri.gitRun(['-C', p.main, 'worktree', 'remove', '--force', p.path])
          if (await tauri.pathExists(p.path)) await tauri.removeDir(p.path)
          throw e
        }
        log(issueId, 'sparse', 'ok')
      }
      deps.pathStore.set(issueId, { path: p.path, branch: b, main: p.main })
      return { created: true, branch: b }
    })

    if (!outcome.created) {
      return { issueId, path: p.path, branch: outcome.branch, created: false, pathChanged: false, script: SKIPPED }
    }

    const copy = copyLocalFiles(p)
    copying.set(issueId, copy)
    try {
      await copy
    } finally {
      if (copying.get(issueId) === copy) copying.delete(issueId)
    }
    // 복사는 repo lock 밖에서 오래 걸릴 수 있다 — 그 사이 worktree 가 삭제됐으면 없는 폴더에서 스크립트를 돌리지 않는다
    if (deleting.has(issueId) || deps.pathStore.get(issueId)?.path !== p.path) {
      return { issueId, path: p.path, branch: outcome.branch, created: true, pathChanged: false, script: SKIPPED }
    }

    deps.onReady?.(issueId, { path: p.path, branch: outcome.branch, main: p.main })

    // A-14: 생성 후 스크립트는 worktree 를 새로 만들었을 때 1회만
    let script = SKIPPED
    const postCreate = scriptFor(p.values, platform)
    if (postCreate.trim() !== '') {
      defaultBranch ??= await resolveDefaultBranch(t, p.main, await lacksOrigin(tauri.gitRun, p.main))
      script = await runScript(issueId, t, { cwd: p.path, branch: outcome.branch, main: p.main, defaultBranch }, postCreate)
    }
    return { issueId, path: p.path, branch: outcome.branch, created: true, pathChanged: false, script }
  }

  async function mainCloneFor(t: IssueTarget, worktreePath: string): Promise<string> {
    // 생성 당시의 메인 clone 을 git 에서 직접 찾는다(설정이 바뀌었어도 정확). 실패하면 현재 설정으로 계산
    const r = await tauri.gitRun(['-C', worktreePath, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
    const out = r.code === 0 ? r.stdout.trim() : ''
    if (/[\\/]\.git$/.test(out)) return out.replace(/[\\/]\.git$/, '')
    return (await plan(t)).main
  }

  async function inspectChanges(entry: WorktreeEntry): Promise<DeleteCheck & { changes: string | null }> {
    const [st, unpushed] = await Promise.all([
      tauri.gitRun(['-C', entry.path, 'status', '--porcelain', '--untracked-files=all']),
      tryCountUnpushed(tauri.gitRun, entry.path),
    ])
    const changes = st.code === 0 ? st.stdout : null
    const uncommitted = changes === null ? null : changes.split(/\r?\n/).filter(Boolean).length
    return { uncommitted, unpushed, changes }
  }

  async function inspect(t: IssueTarget): Promise<DeleteCheck> {
    requireManaged(t)
    const entry = deps.pathStore.get(worktreeId(t.owner, t.repo, t.key))
    if (!entry) throw new WorktreeError('not_found', { message: 'worktree 가 없습니다' })
    const { uncommitted, unpushed } = await inspectChanges(entry)
    return { uncommitted, unpushed }
  }

  async function registration(main: string, path: string) {
    const list = await tauri.gitRun(['-C', main, 'worktree', 'list', '--porcelain', '-z'])
    if (list.code !== 0)
      throw new WorktreeError('git_failed', { message: list.stderr.trim() || 'worktree 등록 정보를 확인하지 못했습니다' })
    return findRegistered(list.stdout, path, platform)
  }

  async function reviewDeletion(main: string, entry: WorktreeEntry): Promise<DeleteReview> {
    if (normalizePath(main, platform) === normalizePath(entry.path, platform)) throw changedWorktree('기준 저장소는 삭제할 수 없습니다.')
    const [wt, check] = await Promise.all([registration(main, entry.path), inspectChanges(entry)])
    if (wt) {
      if (wt.prunable || /^0+$/.test(wt.head) || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(wt.head)) {
        throw changedWorktree('작업 폴더의 Git 등록 정보를 확인할 수 없어 삭제를 중단했습니다.')
      }
      if (!wt.branch) throw changedWorktree('HEAD가 분리되어 있습니다. 브랜치로 전환한 뒤 다시 시도하세요.')
      // Why: 등록 정보만 남은 경로를 다른 저장소가 쓰고 있을 수 있다. 작업 폴더 쪽에서도 같은 등록과 HEAD를 확인한다.
      const r = await tauri.gitRun(['-C', entry.path, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', 'HEAD'])
      const [top = '', common = '', head] = r.stdout.split(/\r?\n/)
      if (
        r.code !== 0 ||
        head !== wt.head ||
        normalizePath(top, platform) !== normalizePath(entry.path, platform) ||
        normalizePath(common, platform) !== normalizePath(`${main}/.git`, platform)
      ) {
        throw changedWorktree('등록된 저장소와 작업 폴더의 Git 정보가 일치하지 않아 삭제를 중단했습니다.')
      }
    }
    return { ...check, main, path: entry.path, branch: entry.branch, currentBranch: wt?.branch ?? null, head: wt?.head ?? null }
  }

  /** Why: 다른 worktree가 브랜치를 가져갔거나 검사한 뒤 새 커밋이 생기면 브랜치를 남긴다. */
  async function removeReviewedBranch(review: DeleteReview): Promise<boolean> {
    if (!review.head || review.currentBranch !== review.branch) return false
    const list = await tauri.gitRun(['-C', review.main, 'worktree', 'list', '--porcelain', '-z'])
    if (list.code !== 0 || registrations(list.stdout).some((wt) => wt.branch === review.branch)) return false
    const del = await tauri.gitRun(['-C', review.main, 'update-ref', '--no-deref', '-d', `refs/heads/${review.branch}`, review.head])
    return del.code === 0
  }

  /** Why: 이전 삭제가 남긴 폴더인지 확인한다. 다른 저장소이거나 판별할 수 없으면 지우지 않는다. */
  async function isAbandoned(path: string): Promise<boolean> {
    const sep = platform === 'win32' ? '\\' : '/'
    // git 이 읽지 못하는(깨진·다른 소유자) 저장소도 남기도록 .git 이 있으면 지우지 않는다
    if (await tauri.pathExists(`${path.replace(/[\\/]+$/, '')}${sep}.git`)) return false
    // bare 저장소·다른 저장소 안의 폴더는 여기서 성공한다. 실패는 문구로 "저장소 아님·경로 없음"일 때만 믿는다(언어 고정)
    const probe = await tauri.gitRun(['-c', 'safe.directory=*', '-C', path, 'rev-parse', '--git-dir'], {
      env: { LC_ALL: 'C', LANGUAGE: 'C' },
    })
    return probe.code !== 0 && /not a git repository|cannot change to .*No such file or directory/.test(probe.stderr)
  }

  return {
    currentBranch,
    openIssue(t) {
      const id = worktreeId(t.owner, t.repo, t.key)
      const cur = inflight.get(id)
      if (cur) return cur
      const p = doOpen(t).finally(() => {
        if (inflight.get(id) === p) inflight.delete(id)
      })
      inflight.set(id, p)
      return p
    },

    async cancelSetup(t) {
      const r = running.get(worktreeId(t.owner, t.repo, t.key))
      if (r) await tauri.scriptCancel(r.runId)
    },

    async rerunScript(t) {
      requireManaged(t)
      const issueId = worktreeId(t.owner, t.repo, t.key)
      const entry = deps.pathStore.get(issueId)
      if (!entry) throw new WorktreeError('not_found', { message: 'worktree 가 없습니다' })
      const p = await plan(t)
      // 지금 설정으로 계산한 위치가 아니라 이 worktree 가 실제로 딸린 메인 clone — 만든 뒤에 경로 설정·기본 폴더가 바뀌었을 수 있다
      const main = await mainCloneFor(t, entry.path)
      const defaultBranch = await resolveDefaultBranch(t, main, await lacksOrigin(tauri.gitRun, main))
      return runScript(issueId, t, { cwd: entry.path, branch: entry.branch, main, defaultBranch }, scriptFor(p.values, platform))
    },

    inspect,

    async localFilesDirFor(t) {
      requireManaged(t)
      const entry = deps.pathStore.get(worktreeId(t.owner, t.repo, t.key))
      const main = entry ? await mainCloneFor(t, entry.path) : (await plan(t)).main
      return localDir(main)
    },

    async deleteWorktree(t, opts) {
      requireManaged(t)
      // EC-16(#119): ★기타도 다른 이슈처럼 지운다 — 트리의 ★기타 행은 그대로 있다
      const issueId = worktreeId(t.owner, t.repo, t.key)
      const entry = deps.pathStore.get(issueId)
      if (!entry) throw new WorktreeError('not_found', { message: 'worktree 가 없습니다' })

      if (checkingDeletion.has(issueId)) throw changedWorktree('이미 삭제하고 있는 작업 폴더입니다.')
      checkingDeletion.add(issueId)
      try {
        const main = entry.main ?? (await mainCloneFor(t, entry.path))
        if (isSameOrInside(entry.path, originalCheckout(main, platform), platform)) throw changedWorktree('원본 작업 폴더는 삭제할 수 없습니다.')
        const review = await reviewDeletion(main, entry)
        const { uncommitted, unpushed } = review
        if (opts?.review && !sameReview(opts.review, review)) throw changedWorktree()
        if (!opts?.confirmed && (opts?.requireConfirmation || !review.head || review.currentBranch !== review.branch || needsConfirmation(review))) {
          return { status: 'needs_confirmation', uncommitted, unpushed, review }
        }
        function checkCurrent() {
          const current = deps.pathStore.get(issueId)
          if (current?.path !== review.path || current.branch !== review.branch || current.main !== entry?.main) throw changedWorktree()
          opts?.beforeDelete?.()
        }
        checkCurrent()
        if (!review.head && !(await isAbandoned(entry.path))) {
          throw new WorktreeError('git_failed', { message: '등록된 작업 폴더인지 확인할 수 없어 삭제를 중단했습니다.' })
        }
        deleting.add(issueId)
        const r = running.get(issueId)
        if (r) {
          await tauri.scriptCancel(r.runId)
          await r.done.catch(() => undefined)
        }
        await tauri.ptyKillByCwd(entry.path)
        await copying.get(issueId)

        const removedBranch = await withRepoLock(t.owner, t.repo, async () => {
          const latest = await reviewDeletion(main, entry)
          if (!sameReview(review, latest)) throw changedWorktree()
          checkCurrent()
          if (!review.head) {
            // Why: 이전 삭제가 남긴 폴더의 정리만 승인되었다. 브랜치의 정체를 확인할 수 없으므로 보존한다.
            if (!(await isAbandoned(entry.path))) throw changedWorktree()
            checkCurrent()
            await tauri.removeDir(entry.path)
            return false
          }
          // Why: 깨끗한 폴더에는 Git 자체의 미커밋 검사도 유지한다.
          const force = opts?.confirmed && uncommitted !== null && uncommitted > 0 ? ['--force'] : []
          const rm = await tauri.gitRun(['-C', main, 'worktree', 'remove', ...force, entry.path])
          if (rm.code !== 0) {
            // Why: Windows의 Git이 junction을 지우지 못하고 등록만 해제한 경우에만 잔여 폴더를 정리한다.
            if ((await registration(main, entry.path)) || (await tauri.pathExists(`${entry.path}/.git`))) {
              throw new WorktreeError('git_failed', { message: rm.stderr.trim() || 'git worktree remove 실패', stderr: rm.stderr })
            }
            checkCurrent()
            await tauri.removeDir(entry.path)
          }
          if (opts?.deleteBranch === false) return false
          return removeReviewedBranch(review).catch(() => false)
        })
        const current = deps.pathStore.get(issueId)
        if (current?.path === entry.path && current.branch === entry.branch) deps.pathStore.delete(issueId)
        return removedBranch || opts?.deleteBranch === false ? { status: 'deleted' } : { status: 'deleted', retainedBranch: entry.branch }
      } finally {
        deleting.delete(issueId)
        checkingDeletion.delete(issueId)
      }
    },
  }
}
