// worktree 서비스 배선(앱 수명 1개) + 이슈 열기/취소/재실행/삭제 액션
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'

import { ApiError, normalizePath } from '@minmo/api-client'
import type { Platform } from '@minmo/api-client'

import { useBaseDeps, useDeps } from '../../app/deps'
import { useHost, useHostDeps } from '../../app/host'
import type { Host } from '../../app/host'
import { isDefaultTarget } from '../../lib/defaultWorkspace'
import { fetchEffective } from '../../lib/effective'
import { GitHubError } from '@minmo/core'
import { WorktreeError, baseRepoLocalDir, createWorktreeService, isDirectSession, sessionKind } from '@minmo/core'
import type { DeleteResult, IssueTarget, WorktreeService } from '@minmo/core'
import { baseDirOf, originFolderOf, useHostsStore } from '../../store/hosts'
import { isLocalOwner, repoShortNameOf, useReposStore } from '../../store/repos'
import { useSetupStore } from '../../store/setup'
import type { DraftSnapshot } from '../files/fileDrafts'
import { fileDrafts, withDraftGuard } from '../files/fileDrafts'
import { uiWorktreePathStore, useUiStore } from '../../store/ui'
import { homeOf, openDefault } from './defaultOpen'

/** main 이 이 호스트에 등록된 기준 저장소 폴더인가 — git 이 돌려준 경로(구분자·대소문자가 다를 수 있다)와도 맞게 비교한다 */
function isBaseRepo(hostId: string, main: string, platform: Platform): boolean {
  const want = normalizePath(main, platform)
  return Object.values(useHostsStore.getState().baseRepos[hostId] ?? {}).some((p) => normalizePath(p, platform) === want)
}

export type DeletePrompt = Extract<DeleteResult, { status: 'needs_confirmation' }> & { drafts: DraftSnapshot; deleteBranch: boolean }

type ServiceFor = (host: Host) => WorktreeService
type PendingOpens = Map<string, Promise<void>>

const WorktreeContext = createContext<{ serviceFor: ServiceFor; pending: PendingOpens } | null>(null)

/** 호스트마다 worktree 서비스를 하나씩 둔다(실행 중인 스크립트·잠금이 호스트를 전환해도 유지되게) */
export function WorktreeProvider({ children }: { children: ReactNode }) {
  const hostDeps = useHostDeps()
  const queryClient = useQueryClient()
  const services = useRef(new Map<string, { deps: unknown; service: WorktreeService }>())
  const pending = useRef<PendingOpens>(new Map())
  const serviceFor = useMemo<ServiceFor>(
    () => (host) => {
      const deps = hostDeps(host)
      const hit = services.current.get(host.id)
      if (hit && hit.deps === deps) return hit.service
      const paths = uiWorktreePathStore()
      const service = createWorktreeService({
        tauri: deps.tauri,
        originalFolder: async (t) => {
          const { local } = useReposStore.getState()
          const base = originFolderOf({ ...useHostsStore.getState(), local }, host.id, t.owner, t.repo)
          const folder = sessionKind(t.key)?.startsWith('folder')
          if ((isLocalOwner(t.owner) && !base) || folder !== Boolean(isLocalOwner(t.owner) && local[t.repo]?.plain)) throw new Error('이 호스트에 등록된 폴더가 없습니다.')
          if (base && !(await deps.tauri.isDirectory(base))) throw new Error(`원본 폴더를 열 수 없습니다: ${base}`)
          return base
        },
        // 기준 저장소(가져온 기존 폴더)가 있으면 설정의 메인 clone 대신 그 저장소에서 worktree 를 만든다
        getEffective: async (o, r) => {
          if (isLocalOwner(o) && useReposStore.getState().local[r]?.plain) throw new Error('일반 폴더에서는 Git 작업을 할 수 없습니다.')
          const eff = await fetchEffective(queryClient, deps.api, o, r)
          const base = originFolderOf({ ...useHostsStore.getState(), local: useReposStore.getState().local }, host.id, o, r)
          // 로컬 저장소(GitHub 아님)는 clone 할 곳이 없다 — 목록의 폴더가 곧 저장소다
          if (isLocalOwner(o) && !base) throw new Error('목록에 없는 로컬 저장소입니다 — [폴더 열기] 로 다시 여세요')
          if (!base) return eff
          // 폴더가 없어졌으면 그 자리에 새로 clone 하지 않고 알린다(사용자 폴더 자리에 빈 저장소를 만들지 않게)
          if (!(await deps.tauri.pathExists(base))) throw new Error(`기준 저장소 폴더가 없습니다: ${base} — 저장소의 [기준 저장소 폴더] 에서 다시 지정하거나 해제하세요`)
          return { ...eff, values: { ...eff.values, mainClonePath: base } }
        },
        // 기존 저장소의 옆 폴더는 다른 저장소와 겹칠 수 있어, 보관 폴더를 그 저장소의 .git 안에 둔다
        localDirFor: (main) => (isBaseRepo(host.id, main, deps.platform) ? baseRepoLocalDir(main, deps.platform) : undefined),
        // 이 호스트의 기본 폴더 — 설정을 바꾸면 다음에 여는 이슈부터 쓴다
        baseDir: () => baseDirOf(useHostsStore.getState(), host.id),
        // 경로 템플릿 {alias} — 트리에 보이는 이름(별칭, 없으면 저장소·폴더 이름)
        repoNickname: (o, r) => repoShortNameOf(useReposStore.getState(), o, r),
        // 로컬 저장소(GitHub 아님)는 물어볼 곳이 없다 — core 가 저장소의 origin/HEAD 나 현재 브랜치로 정한다
        defaultBranch: (o, r) => (isLocalOwner(o) ? Promise.reject(new Error('GitHub 저장소가 아닙니다')) : deps.github.defaultBranch(o, r)),
        // core 는 호스트를 모른다 — 기록·로그의 id 만 이 호스트의 것으로 바꿔 준다
        pathStore: { get: (id) => paths.get(host.scope(id)), set: (id, e) => paths.set(host.scope(id), e), delete: (id) => paths.delete(host.scope(id)) },
        home: deps.home,
        platform: deps.platform,
        onLog: (raw) => {
          const e = { ...raw, issueId: host.scope(raw.issueId) }
          const st = useSetupStore.getState()
          st.appendLog(e)
          if (e.step === 'script' && e.status === 'start') st.setScript(e.issueId, { status: 'running' })
        },
        onReady: (issueId, entry) => {
          const id = host.scope(issueId)
          useSetupStore.getState().setOpen(id, { phase: 'ready', path: entry.path, branch: entry.branch, pathChanged: false })
        },
      })
      services.current.set(host.id, { deps, service })
      return service
    },
    [hostDeps, queryClient],
  )
  const value = useMemo(() => ({ serviceFor, pending: pending.current }), [serviceFor])
  return <WorktreeContext.Provider value={value}>{children}</WorktreeContext.Provider>
}

/** 이 영역의 호스트(app/host.tsx HostScope)에서 동작하는 worktree 서비스 */
function useWorktreeService(): { service: WorktreeService; host: Host; pending: PendingOpens } {
  const ctx = useContext(WorktreeContext)
  const host = useHost()
  if (!ctx) throw new Error('WorktreeProvider 가 없습니다')
  return useMemo(() => ({ service: ctx.serviceFor(host), host, pending: ctx.pending }), [ctx, host])
}

/** 사용자에게 보여 줄 오류 문구 (UI State: git·스크립트 오류는 stderr 전문) */
export function describeOpenError(e: unknown): { code: string; message: string; path?: string } {
  if (e instanceof WorktreeError) {
    switch (e.code) {
      case 'path_exists_unregistered':
        return {
          code: e.code,
          path: e.path,
          message: `경로가 이미 있지만 git worktree 가 아닙니다 — 설정에서 다른 경로를 쓰거나 폴더를 정리한 뒤 다시 여세요: ${e.path}`,
        }
      case 'overlaps_main_clone':
        return { code: e.code, path: e.path, message: `${e.message} — 설정의 worktree 경로를 바꾸세요` }
      case 'branch_conflicts_etc':
        return { code: e.code, message: '브랜치명이 기타 브랜치와 충돌 — 브랜치 템플릿을 바꾸세요' }
      case 'server_required':
        return { code: e.code, message: '서버 연결 필요 — 설정(effective)을 받아 온 적이 없어 이슈를 열 수 없습니다' }
      case 'git_failed':
        return { code: e.code, message: e.stderr?.trim() || e.message }
      default:
        return { code: e.code, message: e.message }
    }
  }
  if (e instanceof ApiError) return { code: e.code, message: `서버 오류(${e.code})` }
  if (e instanceof GitHubError) return { code: e.code, message: `GitHub 오류(${e.code}) ${e.message}` }
  return { code: 'unknown', message: e instanceof Error ? e.message : String(e) }
}

const NO_WORKTREE = '기본 작업 공간은 worktree 가 없습니다'

/** Why: home 은 이 PC 의 홈 — 기본을 열 때 쓴다 */
function issueActionsOf(service: WorktreeService, host: Host, pending: PendingOpens, home: string) {
  const worktreeId = host.issueId
  return {
    /** Why: 기본은 worktree 없이 그 호스트의 홈을 바로 연다 */
    async open(t: IssueTarget, opts: { select?: boolean } = {}) {
      if (isDefaultTarget(t)) return openDefault(host, homeOf(host.alias, home), opts)
      const id = worktreeId(t.owner, t.repo, t.key)
      const st = useSetupStore.getState()
      st.setTarget(id, t)
      if (opts.select !== false) useUiStore.getState().selectIssue(id)
      // Why: ready 가 된 뒤에도 생성 후 스크립트가 끝날 때까지 첫 열기를 기다리게 한다(스크립트 시작 전 틈 포함)
      const inFlight = pending.get(id)
      if (inFlight) return inFlight
      const prev = st.open[id]
      if (prev?.phase === 'opening') return
      if (prev?.phase === 'ready') {
        // 전환(AC-06): 터미널 세션을 유지하도록 상태를 바꾸지 않고, 배경에서 경로 변경 여부만 갱신
        if (st.script[id]?.status === 'running') return
        if (isDirectSession(t.key)) {
          // Why: 원본을 공유하는 다른 세션에서 브랜치를 바꿀 수 있다. 현재 터미널의 작업 경로는 유지한다.
          if (sessionKind(t.key) === 'original') {
            void service.currentBranch(prev.path).then((branch) => {
              const setup = useSetupStore.getState()
              if (setup.open[id] === prev && prev.branch !== branch) setup.setOpen(id, { ...prev, branch })
            }).catch(() => undefined)
          }
          return
        }
        service
          .openIssue(t)
          .then((res) => {
            if (useUiStore.getState().worktreePathMap[id]?.path === res.path) {
              useSetupStore.getState().setOpen(id, { phase: 'ready', path: res.path, branch: res.branch, pathChanged: res.pathChanged })
            }
          })
          .catch(() => undefined)
        return
      }
      st.clearLog(id)
      st.setOpen(id, { phase: 'opening' })
      const run = (async () => {
        try {
          const res = await service.openIssue(t)
          if (!useSetupStore.getState().targets[id]) return
          if (!isDirectSession(t.key) && useUiStore.getState().worktreePathMap[id]?.path !== res.path) return
          useSetupStore.getState().setOpen(id, { phase: 'ready', path: res.path, branch: res.branch, pathChanged: res.pathChanged })
          if (res.script.status !== 'skipped') useSetupStore.getState().setScript(id, res.script)
        } catch (e) {
          if (!useSetupStore.getState().targets[id]) return
          useSetupStore.getState().setOpen(id, { phase: 'error', ...describeOpenError(e) })
        }
      })()
      pending.set(id, run)
      try {
        await run
      } finally {
        if (pending.get(id) === run) pending.delete(id)
      }
    },
    async cancelSetup(t: IssueTarget) {
      if (isDefaultTarget(t)) return
      try {
        await service.cancelSetup(t)
      } catch (e) {
        const id = worktreeId(t.owner, t.repo, t.key)
        useSetupStore.getState().appendLog({ issueId: id, step: 'script', status: 'error', message: describeOpenError(e).message })
      }
    },
    async rerunScript(t: IssueTarget) {
      if (isDefaultTarget(t)) return
      const id = worktreeId(t.owner, t.repo, t.key)
      const st = useSetupStore.getState()
      st.setScript(id, { status: 'running' })
      try {
        st.setScript(id, await service.rerunScript(t))
      } catch (e) {
        // 실행 전 실패(worktree 없음·설정 조회 실패 등)로 'running' 에 멈추지 않도록 실패로 표시
        st.appendLog({ issueId: id, step: 'script', status: 'error', message: describeOpenError(e).message })
        st.setScript(id, { status: 'failed', exitCode: null })
      }
    },
    inspect: (t: IssueTarget) => (isDefaultTarget(t) ? Promise.reject(new Error(NO_WORKTREE)) : service.inspect(t)),
    localFilesDir: (t: IssueTarget) => (isDefaultTarget(t) ? Promise.reject(new Error(NO_WORKTREE)) : service.localFilesDirFor(t)),
    async remove(t: IssueTarget, prompt?: DeletePrompt) {
      if (isDefaultTarget(t)) throw new Error(NO_WORKTREE)
      const id = worktreeId(t.owner, t.repo, t.key)
      const drafts = prompt?.drafts ?? fileDrafts.snapshot(id)
      const beforeDelete = () => fileDrafts.assertCurrent(id, drafts)
      beforeDelete()
      return withDraftGuard(id, async () => {
        const res = await service.deleteWorktree(t, {
          confirmed: !!prompt,
          review: prompt?.review,
          requireConfirmation: true,
          deleteBranch: prompt?.deleteBranch ?? false,
          beforeDelete,
        })
        if (res.status === 'needs_confirmation') return { ...res, drafts, deleteBranch: false }
        useSetupStore.setState((s) => {
          const open = { ...s.open }
          delete open[id]
          const script = { ...s.script }
          delete script[id]
          return { open, script }
        })
        // Why: 삭제 명령을 보낸 뒤 새로 입력한 초안까지 지우지 않는다.
        fileDrafts.clearScope(id, drafts)
        return res
      })
    },
  }
}

export type IssueActions = ReturnType<typeof issueActionsOf>

export function useIssueActions(): IssueActions {
  const { service, host, pending } = useWorktreeService()
  const { home } = useDeps()
  return useMemo(() => issueActionsOf(service, host, pending, home), [service, host, pending, home])
}

/** 영역(HostScope) 밖에서 호스트를 골라 쓴다 — 다른 PC 의 링크처럼 열 이슈의 호스트가 그때 정해질 때 */
export function useIssueActionsFor(): (host: Host) => IssueActions {
  const ctx = useContext(WorktreeContext)
  const { home } = useBaseDeps()
  if (!ctx) throw new Error('WorktreeProvider 가 없습니다')
  return useCallback((host: Host) => issueActionsOf(ctx.serviceFor(host), host, ctx.pending, home), [ctx, home])
}
