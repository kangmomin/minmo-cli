import { issueLabel } from '@minmo/core'
import { useId, useRef } from 'react'
import type { KeyboardEvent, Ref } from 'react'

import { aliasOfIssue } from '../../app/host'
import { Button } from '../../components/ui/button'
import { repoLabelOf, useReposStore } from '../../store/repos'
import { useSetupStore } from '../../store/setup'
import { useUiStore } from '../../store/ui'
import { StatusDot } from '../agents/AgentBadge'
import { STATUS_LABEL } from '../agents/agentStore'
import { goToPane } from '../agents/navigate'
import type { AgentRow } from '../agents/overview'
import { ClaudeReply } from './ClaudeLastReply'
import { Elapsed } from './Elapsed'
import { JevVerdict } from './JevVerdict'
import { sinceOf } from './queue'
import { shownPaneOf } from './useAnswerQueue'
import type { AnswerQueue } from './useAnswerQueue'

export interface AnswerSummaryProps {
  queue: Pick<AnswerQueue, 'waiting' | 'current' | 'urgent' | 'skip' | 'seeUrgent' | 'cancel'>
  whereId: string
  headingRef?: Ref<HTMLHeadingElement>
  onNewSession(): void
}

const isPressKey = (e: KeyboardEvent) => e.key === 'Enter' || e.key === ' '

// Why: 누르면 포커스가 터미널로 간다 — 누른 채 둔 Enter·Space 의 반복이 그 터미널로 가지 않게 이 버튼이 받은 반복 아닌 keydown 의 keyup 에서만 누른다.
function useKeyUpPress(press: () => void) {
  const armed = useRef<string | null>(null)
  return {
    onKeyDown: (e: KeyboardEvent) => {
      if (!isPressKey(e)) return
      e.preventDefault()
      if (!e.repeat) armed.current = e.key
    },
    onKeyUp: (e: KeyboardEvent) => {
      if (!isPressKey(e)) return
      e.preventDefault()
      const pressed = armed.current === e.key
      armed.current = null
      if (pressed) press()
    },
    onBlur: () => {
      armed.current = null
    },
    onClick: press,
  }
}

export function AnswerSummary({ queue, whereId, headingRef, onNewSession }: AnswerSummaryProps) {
  const uid = useId()
  const ids = { heading: `${uid}-h`, answer: `${uid}-a`, skip: `${uid}-s`, urgent: `${uid}-u` }
  const { waiting, current, urgent } = queue
  const issueId = useUiStore((s) => s.selectedIssueId)
  const paneId = useUiStore(shownPaneOf)
  const hasTerminal = useUiStore((s) => paneId !== null && paneId in s.terminalIds)
  const ready = useSetupStore((s) => issueId !== null && s.open[issueId]?.phase === 'ready')
  const where = useWhere(current, issueId)
  const canAnswer = ready && hasTerminal
  const canSkip = waiting.some((r) => r.paneId !== paneId)
  const compact = useUiStore((s) => s.compact)
  const auto = useUiStore((s) => s.answerAutoAdvance)

  function answer() {
    // Why: 터미널이 없으면 누름이 focusRequest 로 남아, 나중에 열린 터미널이 사용자 모르게 포커스를 가져간다.
    if (!canAnswer || issueId === null || paneId === null) return
    queue.cancel()
    goToPane(issueId, paneId, true)
  }
  const answerKeys = useKeyUpPress(answer)
  const urgentKeys = useKeyUpPress(() => queue.seeUrgent())

  // Why: 터미널을 넓히는 한 줄 바 — 제목·어디(whereId)·버튼의 id 와 설명 연결은 기본 보기와 같게 둔다(포커스 복귀·터미널 설명이 쓴다)
  if (compact) {
    return (
      <section aria-labelledby={ids.heading} data-answer-summary data-testid="answer-summary" data-compact className="shrink-0 border-b">
        <div className="flex min-w-0 items-center gap-x-3 overflow-x-auto whitespace-nowrap px-3 py-1 text-xs">
          <h2 ref={headingRef} id={ids.heading} tabIndex={-1} data-answer-heading aria-describedby={whereId} className="sr-only focus:not-sr-only focus:rounded-sm focus:font-semibold focus:outline-none focus:ring-2 focus:ring-ring">
            세션 요약
          </h2>
          {current ? <StatusLine row={current} /> : <span className="text-muted-foreground">에이전트 없음</span>}
          <span id={whereId} className="min-w-0 flex-1 truncate" title={current?.label || undefined}>
            {where}
          </span>
          <span className="shrink-0">대기 {waiting.length}개</span>
          {urgent.length > 0 && (
            <span id={ids.urgent} className="shrink-0 text-amber-700 dark:text-amber-400">
              급한 세션 {urgent.length}개
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="answer-focus-terminal"
            aria-disabled={!canAnswer || undefined}
            aria-describedby={canAnswer ? whereId : `${ids.answer} ${whereId}`}
            className="h-7 shrink-0 px-2 aria-disabled:cursor-not-allowed"
            {...answerKeys}
          >
            답하기
          </Button>
          {!canAnswer && (
            <span id={ids.answer} className="sr-only">
              {ready ? '터미널이 아직 열리지 않았습니다' : '터미널을 여는 중입니다'}
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 shrink-0 px-2 aria-disabled:cursor-not-allowed"
            data-testid="answer-skip"
            aria-disabled={!canSkip || undefined}
            aria-describedby={canSkip ? undefined : ids.skip}
            onKeyDown={(e) => {
              if (e.repeat && isPressKey(e)) e.preventDefault()
            }}
            onClick={() => queue.skip()}
          >
            건너뛰기
          </Button>
          {!canSkip && (
            <span id={ids.skip} className="sr-only">
              다음 기다리는 세션이 없습니다
            </span>
          )}
          <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2" onClick={onNewSession}>
            새 세션
          </Button>
          {urgent.length > 0 && (
            <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2" aria-describedby={ids.urgent} {...urgentKeys}>
              급한 세션 보기
            </Button>
          )}
        </div>
      </section>
    )
  }

  return (
    <section aria-labelledby={ids.heading} data-answer-summary data-testid="answer-summary" className="@container h-40 shrink-0 border-b max-md:h-24">
      <div className="grid h-full content-start gap-x-6 gap-y-2 overflow-y-auto px-4 py-2 text-sm @min-[38rem]:grid-cols-2">
        <div className="grid min-w-0 content-start gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h2 ref={headingRef} id={ids.heading} tabIndex={-1} data-answer-heading aria-describedby={whereId} className="rounded-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
              세션 요약
            </h2>
            {current ? <StatusLine row={current} /> : <span className="text-muted-foreground">에이전트가 아직 없습니다</span>}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="answer-focus-terminal"
              aria-disabled={!canAnswer || undefined}
              aria-describedby={canAnswer ? whereId : `${ids.answer} ${whereId}`}
              className="aria-disabled:cursor-not-allowed"
              {...answerKeys}
            >
              이 세션에 답하기
            </Button>
            {!canAnswer && (
              <span id={ids.answer} className="text-xs text-muted-foreground">
                {ready ? '터미널이 아직 열리지 않았습니다' : '터미널을 여는 중입니다'}
              </span>
            )}
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs">
            {current && (
              <>
                <dt className="text-muted-foreground">무엇</dt>
                <dd className="truncate">{current.label || '제목 없음'}</dd>
              </>
            )}
            <dt className="text-muted-foreground">어디</dt>
            <dd id={whereId} className="truncate">
              {where}
            </dd>
            {current && (
              <>
                <dt className="text-muted-foreground">에이전트</dt>
                <dd className="truncate">
                  {current.agentLabel}
                  {current.running > 0 && ` · 하위 에이전트 ${current.running}개 실행 중`}
                </dd>
              </>
            )}
          </dl>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span>기다리는 세션 {waiting.length}개</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 aria-disabled:cursor-not-allowed"
              data-testid="answer-skip"
              aria-disabled={!canSkip || undefined}
              aria-describedby={canSkip ? undefined : ids.skip}
              onKeyDown={(e) => {
                // Why: 누른 채 둔 Enter 의 반복마다 건너뛰지 않게
                if (e.repeat && isPressKey(e)) e.preventDefault()
              }}
              onClick={() => queue.skip()}
            >
              건너뛰기
            </Button>
            {!canSkip && (
              <span id={ids.skip} className="text-muted-foreground">
                다음 기다리는 세션이 없습니다
              </span>
            )}
            <Button type="button" size="sm" variant="outline" className="h-7 px-2" onClick={onNewSession}>
              새 세션
            </Button>
            {urgent.length > 0 && (
              <>
                <span id={ids.urgent} className="text-amber-700 dark:text-amber-400">
                  더 급한 세션 {urgent.length}개
                </span>
                <Button type="button" size="sm" variant="outline" className="h-7 px-2" aria-describedby={ids.urgent} {...urgentKeys}>
                  보기
                </Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{auto ? '답을 보내면 2초 뒤 다음 세션으로 넘어갑니다.' : '세션을 직접 선택하거나 건너뛸 때까지 현재 세션을 유지합니다.'}</p>
        </div>
        <div className="grid min-w-0 content-start gap-2">
          <ClaudeReply row={current} />
          <JevVerdict row={current} />
        </div>
      </div>
    </section>
  )
}

function StatusLine({ row }: { row: AgentRow }) {
  const working = row.status === 'working'
  return (
    <span className="flex items-center gap-1.5">
      <StatusDot status={row.status} />
      {STATUS_LABEL[row.status]} · <Elapsed since={sinceOf(row)} />
      {working ? '째 작업 중' : ' 기다림'}
    </span>
  )
}

// Why: 지금 줄이 없어도(셸 패널·새 패널) 카드 제목·터미널 입력이 설명으로 읽는 "어디" 줄을 고른 이슈로 남긴다.
function useWhere(row: AgentRow | null, issueId: string | null): string {
  const target = useSetupStore((s) => (issueId === null ? undefined : s.targets[issueId]))
  const repo = useReposStore((s) => (target ? repoLabelOf(s, target.owner, target.repo) : ''))
  const host = row ? row.host : issueId === null ? null : aliasOfIssue(issueId)
  const place = row ? `${row.repo} ${row.issue}` : target ? `${repo} ${issueLabel(target)}` : ''
  return host === null ? place : `${host} · ${place}`
}
