import { BotIcon, FileKeyIcon, GitBranchIcon, HomeIcon, Loader2Icon, ServerIcon, StarIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useHost } from '../../app/host'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { isDirectSession, sessionKind } from '@minmo/core'
import type { IssueTarget } from '@minmo/core'
import { isDefaultTarget } from '../../lib/defaultWorkspace'
import { useRepoFullNameIfNicknamed, useRepoLabel } from '../../store/repos'
import type { IssueOpenState } from '../../store/setup'
import { useUiStore } from '../../store/ui'
import { LaunchAgentDialog } from '../agents/LaunchAgentDialog'
import { TakerHeaderStatus } from '../taker/TakerStatus'
import { IssueManageActions } from './IssueManageActions'
import { LocalFilesDialog } from './LocalFilesDialog'
import { useIssueActions } from './useWorktree'

/** Why: 기본은 저장소·브랜치가 없어 ⌂ 기본 · 홈 경로 · 에이전트 실행만 보인다 */
export interface IssueHeaderProps {
  target: IssueTarget
  state: IssueOpenState | undefined
  /** 상단 바 안에 한 줄로 들어간다 — 저장소 이름·경로를 빼고 버튼은 아이콘만 보인다 */
  compact?: boolean
}

export function IssueHeader({ target, state, compact = false }: IssueHeaderProps) {
  const actions = useIssueActions()
  const host = useHost()
  const [localOpen, setLocalOpen] = useState(false)
  const repoLabel = useRepoLabel(target.owner, target.repo)
  const repoFullName = useRepoFullNameIfNicknamed(target.owner, target.repo)
  const issueId = host.issueId(target.owner, target.repo, target.key)
  const [launchOpen, setLaunchOpen] = useState(false)
  const isDefault = isDefaultTarget(target)
  const kind = sessionKind(target.key)
  // 트리 메뉴의 [에이전트 실행] — 작업 폴더가 준비되면 대화상자를 연다
  const launchRequest = useUiStore((s) => s.launchRequest)
  const phase = state?.phase
  useEffect(() => {
    if (launchRequest === null) return
    // 다른 이슈를 보고 있거나 작업 폴더 준비에 실패했으면 요청을 버린다 — 한참 뒤에 대화상자가 불쑥 뜨지 않게
    if (launchRequest !== issueId || phase === 'error') useUiStore.getState().setLaunchRequest(null)
    else if (phase === 'ready') {
      useUiStore.getState().setLaunchRequest(null)
      setLaunchOpen(true)
    }
  }, [launchRequest, issueId, phase])
  const iconOnly = (label: string) => (compact ? { size: 'icon-sm' as const, 'aria-label': label, title: label } : { size: 'sm' as const })
  return (
    <div
      className={compact ? 'flex min-w-0 flex-1 items-center gap-x-2 overflow-x-auto [scrollbar-width:none]' : 'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 max-sm:gap-x-2 max-sm:gap-y-0.5 max-sm:px-2 max-sm:py-1'}
      data-testid="issue-header"
      data-compact={compact || undefined}
    >
      {host.alias !== null && (
        <Badge variant="outline" className="min-w-0 max-w-full" data-testid="issue-host" title={`원격 호스트 ${host.alias} 의 worktree`}>
          <ServerIcon />
          <span className="truncate">{host.label}</span>
        </Badge>
      )}
      {isDefault ? (
        <span className="flex items-center gap-1 font-medium">
          <HomeIcon aria-hidden className="size-4" />
          기본
        </span>
      ) : compact ? null : (
        <span className="min-w-0 max-w-full truncate text-sm text-muted-foreground" title={repoFullName ?? repoLabel}>
          {repoLabel}
        </span>
      )}
      {isDefault ? null : kind ? (
        <span className="min-w-0 max-w-full truncate font-medium" title={target.title}>
          {kind.endsWith('original') ? '원본 · ' : ''}{target.title}
        </span>
      ) : target.number === null ? (
        <span className="flex items-center gap-1 font-medium">
          <StarIcon className="size-4 fill-amber-400 text-amber-500" />
          기타
        </span>
      ) : (
        <>
          <span className="min-w-0 max-w-full truncate font-medium" title={compact ? `${repoLabel} #${target.number} ${target.title}` : target.title}>
            #{target.number} {target.title}
          </span>
          <TakerHeaderStatus key={issueId} issueId={issueId} />
          {/* worktree 준비 상태와 관계없이 둔다 — 열기에 실패한 이슈도 고치거나 닫을 수 있게(#64) */}
          <div className={compact ? 'contents' : 'flex w-full min-w-0 flex-wrap items-center gap-1 max-sm:[&>button>svg]:hidden sm:contents'}>
            <IssueManageActions key={issueId} target={{ ...target, number: target.number }} compact={compact} />
          </div>
        </>
      )}
      {state?.phase === 'ready' && (
        <div className={compact || isDefault ? 'contents' : 'flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1'}>
          <div className={compact || isDefault ? 'contents' : 'flex min-w-0 flex-1 basis-48 items-center gap-3 max-md:basis-full'}>
            {!isDefault && !!state.branch && (
              <Badge
                variant="secondary"
                className={compact ? 'font-mono' : 'min-w-0 max-w-full shrink font-mono md:max-w-[55%]'}
                title={state.branch}
                data-testid="issue-branch"
              >
                <GitBranchIcon className="shrink-0" />
                <span className="min-w-0 truncate select-all">{state.branch}</span>
              </Badge>
            )}
            {!compact && (
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground select-all max-md:hidden" title={state.path}>
                {state.path}
              </span>
            )}
          </div>
          {state.pathChanged && (
            <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">
              경로 변경됨
            </Badge>
          )}
          <Button {...iconOnly('에이전트 실행')} variant="ghost" className="ml-auto" onClick={() => setLaunchOpen(true)}>
            <BotIcon />
            {!compact && ' 에이전트 실행'}
          </Button>
          <LaunchAgentDialog issueId={issueId} target={target} open={launchOpen} onOpenChange={setLaunchOpen} />
          {!isDefault && !isDirectSession(target.key) && (
            <>
              <Button {...iconOnly('로컬 파일')} variant="ghost" onClick={() => setLocalOpen(true)}>
                <FileKeyIcon />
                {!compact && ' 로컬 파일'}
              </Button>
              <LocalFilesDialog target={target} worktreePath={state.path} open={localOpen} onOpenChange={setLocalOpen} />
            </>
          )}
        </div>
      )}
      {state?.phase === 'opening' && (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" /> {compact ? '준비 중…' : 'worktree 준비 중…'}
        </span>
      )}
      {state?.phase === 'error' && (
        <Button size="sm" variant="outline" onClick={() => void actions.open(target)}>
          다시 열기
        </Button>
      )}
    </div>
  )
}
