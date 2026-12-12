// 변경 탭: status/diff, 선택 스테이징·커밋, push, PR (F-05)
import { useMemo } from 'react'

import { useQuery } from '@tanstack/react-query'

import { useDeps } from '../../app/deps'
import { useHost } from '../../app/host'
import { GitHubError } from '@minmo/core'
import type { GitHubClient } from '@minmo/core'
import { queryKeys } from '../../lib/queryKeys'
import type { TauriApi } from '../../lib/tauri'
import { countUnpushed } from '@minmo/core'

export type FileChange = {
  path: string
  /** rename/copy 원본 경로 */
  origPath?: string
  /** porcelain XY (untracked 는 '??') */
  xy: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
}

export type PrIssue = { number: number | null; title: string }
export type PrDraft = { title: string; body: string; draft: boolean; titleRequired: boolean }

export type GitErrorCode = 'permission_denied' | 'push_rejected' | 'title_required' | 'nothing_selected' | 'git_failed'

export class GitError extends Error {
  code: GitErrorCode
  /** git/gh stderr 전문 (EC-12: 오류 전문 표시) */
  stderr?: string
  constructor(code: GitErrorCode, init?: { message?: string; stderr?: string }) {
    super(init?.message ?? code)
    this.name = 'GitError'
    this.code = code
    if (init?.stderr !== undefined) this.stderr = init.stderr
  }
}

export type CreatePrRequest = {
  owner: string
  repo: string
  branch: string
  issue: PrIssue
  title: string
  body: string
  draft: boolean
}
export type PrResult = { url: string; number: number; existing: boolean }

export interface GitOpsDeps {
  tauri: Pick<TauriApi, 'gitRun'>
  github: Pick<GitHubClient, 'defaultBranch' | 'openPrForBranch' | 'createPr'>
}

export interface GitOps {
  status(cwd: string): Promise<FileChange[]>
  diff(
    cwd: string,
    path: string,
    opts?: { staged?: boolean; unstaged?: boolean; added?: boolean; untracked?: boolean; renamedFrom?: string },
  ): Promise<string>
  /** 선택 파일만 스테이징·커밋 (AC-09) */
  commit(cwd: string, paths: string[], message: string, expectedBranch?: string): Promise<{ hash: string }>
  /** git push -u origin <branch>, force 금지 (AC-10, EC-12) */
  push(cwd: string, branch: string): Promise<void>
  unpushedCount(cwd: string): Promise<number>
  /** 열린 PR 있으면 그 PR (EC-13), 없으면 생성 (AC-11, EC-14) */
  createOrOpenPr(req: CreatePrRequest): Promise<PrResult>
}

/** git status --porcelain=v2 출력 파싱 (헤더 '#' 무시) */
export function parsePorcelainV2(stdout: string): FileChange[] {
  const out: FileChange[] = []
  const nul = stdout.includes('\0')
  const rows = stdout.split(nul ? '\0' : /\r?\n/)
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i]
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('? ')) {
      out.push({ path: line.slice(2), xy: '??', staged: false, unstaged: false, untracked: true })
      continue
    }
    if (line.startsWith('! ')) continue // ignored
    const kind = line[0]
    // 1 XY sub mH mI mW hH hI path  /  2 XY sub mH mI mW hH hI Xscore path\torig  /  u XY sub m1 m2 m3 mW h1 h2 h3 path
    const fieldsBeforePath = kind === '1' ? 8 : kind === '2' ? 9 : kind === 'u' ? 10 : -1
    if (fieldsBeforePath < 0) continue
    const parts = line.split(' ')
    const xy = parts[1] ?? '..'
    const rest = parts.slice(fieldsBeforePath).join(' ')
    let path = rest
    let origPath: string | undefined
    if (kind === '2' && nul) {
      // Why: -z에서는 탭과 줄바꿈도 경로의 일부다. 다음 NUL 필드가 원래 이름이다.
      origPath = rows[++i]
      if (!origPath) throw new GitError('git_failed', { message: '이름 변경 전 경로가 없습니다' })
    } else if (kind === '2') {
      const tab = rest.indexOf('\t')
      if (tab >= 0) {
        path = rest.slice(0, tab)
        origPath = rest.slice(tab + 1)
      }
    }
    const change: FileChange = {
      path,
      xy,
      staged: kind !== 'u' && xy[0] !== '.',
      unstaged: kind === 'u' || xy[1] !== '.',
      untracked: false,
    }
    if (origPath !== undefined) change.origPath = origPath
    out.push(change)
  }
  return out
}

/** PR 다이얼로그 초기값: 이슈 → title=이슈 제목, body 'Closes #n', draft / 기타 → title '', Closes 없음, title 필수 */
export function buildPrDraft(issue: PrIssue): PrDraft {
  if (issue.number === null) return { title: '', body: '', draft: true, titleRequired: true }
  return { title: issue.title, body: `Closes #${issue.number}`, draft: true, titleRequired: false }
}

function classifyPushError(stderr: string): GitErrorCode {
  if (/\[rejected\]|non-fast-forward|fetch first|\[remote rejected\]/i.test(stderr)) return 'push_rejected'
  if (/permission to .* denied|returned error: 403|permission denied|access denied/i.test(stderr)) return 'permission_denied'
  return 'git_failed'
}

/** 원격 호스트의 변경 내역 확인 주기 */
export const REMOTE_GIT_POLL_MS = 15_000

export function createGitOps(deps: GitOpsDeps): GitOps {
  const git = (cwd: string, args: string[]) => deps.tauri.gitRun(['-C', cwd, ...args])

  async function gitOrThrow(cwd: string, args: string[]) {
    const r = await git(cwd, args)
    if (r.code !== 0) throw new GitError('git_failed', { message: r.stderr.trim() || `git ${args[0]} 실패`, stderr: r.stderr })
    return r
  }

  async function status(cwd: string) {
    const r = await gitOrThrow(cwd, ['status', '--porcelain=v2', '-z', '--untracked-files=all'])
    return parsePorcelainV2(r.stdout)
  }

  /** Why: 캐시된 이슈 브랜치와 현재 체크아웃이 다르면 잘못된 대상에 커밋하거나 push하지 않는다. */
  async function checkBranch(cwd: string, branch: string) {
    const head = await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'])
    if (head.code !== 0 || head.stdout.trim() !== `refs/heads/${branch}`) {
      throw new GitError('git_failed', { message: '현재 브랜치가 변경됐습니다. 이슈를 다시 열고 브랜치를 확인하세요.' })
    }
  }

  return {
    status,

    async diff(cwd, path, opts) {
      const literal = ['--literal-pathspecs', 'diff']
      if (opts?.untracked || (opts?.added && opts.unstaged)) {
        // Why: HEAD가 없는 첫 커밋도 지원한다. --no-index는 차이가 있으면 1로 끝난다.
        const r = await git(cwd, [...literal, '--no-index', '--', '/dev/null', path])
        if (r.code !== 0 && r.code !== 1) throw new GitError('git_failed', { message: r.stderr.trim() || '새 파일 비교 실패' })
        return r.stdout
      }
      const compared = opts?.staged && !opts.unstaged ? '--cached' : 'HEAD'
      const paths = opts?.renamedFrom ? [opts.renamedFrom, path] : [path]
      const r = await gitOrThrow(cwd, [...literal, compared, '--', ...paths])
      return r.stdout
    },

    async commit(cwd, paths, message, expectedBranch) {
      if (paths.length === 0) throw new GitError('nothing_selected', { message: '커밋할 파일을 선택하세요' })
      const current = await status(cwd)
      const changes = new Map<string, FileChange | null>()
      for (const c of current) changes.set(c.path, changes.has(c.path) ? null : c)
      const selected = new Set(paths)
      const add = new Set<string>()
      const commit = new Set<string>()
      // Why: 이름 변경은 옛 파일 삭제도 커밋한다. 복사의 원본과 선택하지 않은 인덱스 변경은 그대로 둔다.
      for (const path of selected) {
        const c = changes.get(path)
        if (!c) {
          throw new GitError('git_failed', { message: `${path} 상태가 달라졌습니다. 새로고침 후 다시 선택하세요.` })
        }
        if (c.origPath && c.xy.includes('R')) {
          if (changes.has(c.origPath) && !selected.has(c.origPath)) {
            throw new GitError('git_failed', { message: `이전 경로 ${c.origPath}에 새 파일이 있습니다. 변경 내용을 확인하세요.` })
          }
          commit.add(c.origPath)
        }
        if (c.untracked || c.unstaged) add.add(path)
        commit.add(path)
      }
      if (expectedBranch) await checkBranch(cwd, expectedBranch)
      // Why: --만으로는 대괄호 등이 패턴으로 해석된다. 이미 스테이징된 삭제 경로는 add할 수 없다.
      if (add.size > 0) await gitOrThrow(cwd, ['--literal-pathspecs', 'add', '--', ...add])
      await gitOrThrow(cwd, ['--literal-pathspecs', 'commit', '--only', '-m', message, '--', ...commit])
      const head = await gitOrThrow(cwd, ['rev-parse', 'HEAD'])
      return { hash: head.stdout.trim() }
    },

    async push(cwd, branch) {
      await checkBranch(cwd, branch)
      // force 금지, 자동 재시도 없음 (EC-12)
      const r = await git(cwd, ['push', '-u', 'origin', branch])
      if (r.code !== 0) {
        const code = classifyPushError(r.stderr)
        throw new GitError(code, { message: r.stderr.trim() || 'push 실패', stderr: r.stderr })
      }
    },

    unpushedCount: (cwd) => countUnpushed(deps.tauri.gitRun, cwd),

    async createOrOpenPr(req) {
      if (req.issue.number === null && req.title.trim() === '') {
        throw new GitError('title_required', { message: 'PR 제목을 입력하세요' })
      }
      try {
        const existing = await deps.github.openPrForBranch(req.owner, req.repo, req.branch)
        if (existing) return { url: existing.url, number: existing.number, existing: true }
        const base = await deps.github.defaultBranch(req.owner, req.repo)
        const pr = await deps.github.createPr({
          owner: req.owner,
          repo: req.repo,
          base,
          head: req.branch,
          title: req.title.trim(),
          body: req.body,
          draft: req.draft,
        })
        return { url: pr.url, number: pr.number, existing: false }
      } catch (e) {
        // EC-11: 권한 없음 — fork 제안 없이 오류만
        if (e instanceof GitHubError && e.code === 'forbidden') {
          throw new GitError('permission_denied', { message: e.message })
        }
        throw e
      }
    },
  }
}

export type UseGitTarget = { owner: string; repo: string; branch: string; cwd: string; issue: PrIssue }

/** ChangesTab 용 훅 (TanStack Query 래핑) */
export function useGit(target: UseGitTarget): {
  changes: FileChange[]
  unpushed: number
  ops: GitOps
  isLoading: boolean
  error: unknown
  refresh(): Promise<FileChange[] | undefined>
} {
  const { tauri, github } = useDeps()
  const host = useHost()
  const ops = useMemo(() => createGitOps({ tauri, github }), [tauri, github])
  // 원격은 조회마다 ssh 연결을 새로 맺으므로 덜 자주 확인한다
  const interval = host.alias === null ? 5000 : REMOTE_GIT_POLL_MS
  // 같은 경로가 다른 호스트에도 있을 수 있어 호스트를 키에 넣는다
  const key = host.scope(target.cwd)
  const status = useQuery({
    queryKey: queryKeys.gitStatus(key),
    queryFn: () => ops.status(target.cwd),
    // 로컬 명령이라 서버 retry 정책과 무관. 터미널에서 바꾼 파일을 반영하도록 주기 갱신
    refetchInterval: interval,
    retry: false,
  })
  const unpushed = useQuery({
    queryKey: queryKeys.gitUnpushed(key),
    queryFn: () => ops.unpushedCount(target.cwd),
    refetchInterval: interval,
    retry: false,
  })
  return {
    changes: status.data ?? [],
    unpushed: unpushed.data ?? 0,
    ops,
    isLoading: status.isLoading,
    error: status.error,
    refresh: async () => {
      const [updated] = await Promise.all([status.refetch(), unpushed.refetch()])
      return updated.data
    },
  }
}
