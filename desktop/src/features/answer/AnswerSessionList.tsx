import { ChevronsRightIcon, PlusIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { Ref } from 'react'

import { Button } from '../../components/ui/button'
import { useUiStore } from '../../store/ui'
import { StatusDot } from '../agents/AgentBadge'
import { STATUS_LABEL } from '../agents/agentStore'
import { rowKey } from '../agents/overview'
import type { AgentRow } from '../agents/overview'
import { Elapsed } from './Elapsed'
import { holdGroups, listHold, sinceOf } from './queue'
import type { ListHold } from './queue'
import type { AnswerQueue } from './useAnswerQueue'

export interface AnswerSessionListProps {
  queue: Pick<AnswerQueue, 'waiting' | 'working' | 'blockedRows' | 'current' | 'pick'>
  onNewSession(): void
  newSessionRef?: Ref<HTMLButtonElement>
}

function AutoAdvanceSwitch() {
  const auto = useUiStore((s) => s.answerAutoAdvance)
  return (
    <div className="shrink-0 border-b p-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="w-full justify-start gap-2 text-sm"
        role="switch"
        aria-checked={auto}
        aria-label="자동 넘어가기"
        title={auto ? '자동 넘어가기 끄기' : '자동 넘어가기 켜기'}
        onClick={() => useUiStore.getState().setAnswerAutoAdvance(!auto)}
      >
        <ChevronsRightIcon className="size-4 text-muted-foreground" />
        자동 넘어가기
        <span className={`ml-auto min-w-10 rounded-full px-2 py-0.5 text-xs font-semibold ${auto ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
          {auto ? 'ON' : 'OFF'}
        </span>
      </Button>
    </div>
  )
}

export function AnswerSessionList({ queue, onNewSession, newSessionRef }: AnswerSessionListProps) {
  const uid = useId()
  const { waiting, working, blockedRows, current, pick } = queue

  // Why: 누르려던 줄이 상태가 바뀌어 다른 자리·다른 묶음으로 밀리지 않게 포인터·포커스가 목록 안에 있는 동안 줄의 묶음과 순서를 고정한다.
  const inside = useRef({ pointer: false, focus: false })
  const [frozen, setFrozen] = useState<ListHold | null>(null)
  const hold = (kind: 'pointer' | 'focus', on: boolean) => {
    const was = inside.current.pointer || inside.current.focus
    inside.current = { ...inside.current, [kind]: on }
    const is = inside.current.pointer || inside.current.focus
    if (is && !was) setFrozen(listHold(queue))
    else if (!is && was) setFrozen(null)
  }
  const shown = holdGroups(queue, frozen)
  const blocked = new Set(blockedRows.map(rowKey))
  const groups = [
    { key: 'waiting', title: `기다리는 세션 ${shown.waiting.length}`, rows: shown.waiting },
    { key: 'working', title: `작업 중 ${shown.working.length}`, rows: shown.working },
    ...(blockedRows.length + shown.blockedRows.length > 0 ? [{ key: 'blocked', title: `열 수 없음 ${shown.blockedRows.length}`, rows: shown.blockedRows }] : []),
  ]

  return (
    <nav aria-label="세션 목록" data-testid="answer-list" className="flex min-h-0 flex-1 flex-col">
      <AutoAdvanceSwitch />
      <div
        className="min-h-0 flex-1 overflow-y-auto py-2 pl-2 pr-3"
        onPointerEnter={() => hold('pointer', true)}
        onPointerLeave={() => hold('pointer', false)}
        onFocus={() => hold('focus', true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) hold('focus', false)
        }}
      >
        {waiting.length + working.length + blockedRows.length === 0 ? (
          <p className="p-2 text-sm text-muted-foreground">에이전트 세션이 없습니다. [새 세션]으로 시작하세요.</p>
        ) : (
          groups.map((g) => {
            const headingId = `${uid}-${g.key}`
            return (
              <div key={g.key} className="mb-3">
                <h2 id={headingId} className="px-2 py-1 text-xs font-semibold text-muted-foreground">
                  {g.title}
                </h2>
                {g.rows.length > 0 && (
                  <ul aria-labelledby={headingId} className="grid gap-0.5">
                    {g.rows.map((r, i) => (
                      <SessionRow key={rowKey(r)} row={r} current={current !== null && rowKey(current) === rowKey(r)} reasonId={blocked.has(rowKey(r)) ? `${headingId}-${i}` : null} onPick={() => pick(r)} />
                    ))}
                  </ul>
                )}
              </div>
            )
          })
        )}
      </div>
      <div className="border-t p-2">
        <Button ref={newSessionRef} type="button" size="sm" variant="outline" className="w-full" data-testid="answer-new-session" onClick={onNewSession}>
          <PlusIcon /> 새 세션
        </Button>
      </div>
    </nav>
  )
}

function SessionRow({ row, current, reasonId, onPick }: { row: AgentRow; current: boolean; reasonId: string | null; onPick(): void }) {
  return (
    <li>
      {/* Why: 지난 시간은 이름에서 뺀다(aria-hidden) — 줄 이름이 1초마다 바뀌어 다시 읽히지 않게. 막힌 줄도 누르면 다시 시도한다 */}
      <button
        type="button"
        data-testid="answer-row"
        data-status={row.status}
        aria-current={current ? 'true' : undefined}
        aria-disabled={reasonId !== null || undefined}
        aria-describedby={reasonId ?? undefined}
        onClick={onPick}
        className="group grid w-full min-w-0 gap-0.5 rounded px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-accent aria-[current=true]:font-medium"
      >
        <span className="flex min-w-0 items-center gap-2">
          <StatusDot status={row.status} />
          <span className="text-xs text-foreground">{STATUS_LABEL[row.status]}</span>
          <Elapsed aria-hidden="true" since={sinceOf(row)} className="ml-auto shrink-0 text-xs text-muted-foreground group-hover:text-foreground group-aria-[current=true]:text-foreground" />
        </span>
        <span className="truncate">
          <span className="text-muted-foreground group-hover:text-foreground group-aria-[current=true]:text-foreground">{row.repo}</span> {row.issue}
        </span>
        {row.label && <span className="truncate text-xs text-muted-foreground group-hover:text-foreground group-aria-[current=true]:text-foreground">{row.label}</span>}
      </button>
      {reasonId !== null && (
        <p id={reasonId} className="px-2 pb-1 text-xs text-destructive">
          열 수 없습니다 — 누르면 다시 시도합니다
        </p>
      )}
    </li>
  )
}
