import { useId, useRef, useState } from 'react'

import { Button } from '../../components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Textarea } from '../../components/ui/textarea'
import { useSessionStore } from '../../store/session'
import { useNotes, type NotesConflict } from './useNotes'

export interface NotesTabProps {
  owner: string
  repo: string
  /** 이슈 번호 문자열 또는 'etc' */
  issueKey: string
}

const formatTime = (ts: string | null) => {
  if (!ts) return ''
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleTimeString()
}

function failureText(code: string): string {
  if (code === 'body_too_large') return '저장 실패 — 메모가 1 MiB 를 넘습니다'
  if (code === 'conflict') return '저장 보류 — 충돌 해결 필요'
  if (code === 'network_error') return '연결이 끊겨 초안을 보관했습니다'
  return `저장 실패(${code})`
}

function loadFailure(code: string): string {
  if (code === 'forbidden') return '이 메모에 접근할 권한이 없습니다.'
  if (code === 'invalid_issue_key') return '이슈 번호를 확인한 뒤 다시 시도하세요.'
  if (code === 'network_error') return '서버에 연결할 수 없습니다.'
  return `메모를 불러오지 못했습니다 (${code}).`
}

/** 메모 탭 (F-06) — 마크다운 텍스트 편집, 1초 디바운스 자동 저장 */
export function NotesTab({ owner, repo, issueKey }: NotesTabProps) {
  const n = useNotes(owner, repo, issueKey)
  const id = useId()
  const [deferred, setDeferred] = useState<NotesConflict | null>(null)
  const reopen = useRef<HTMLButtonElement>(null)
  const offline = useSessionStore((s) => s.status === 'offline')
  const save = n.saveState

  return (
    // textarea 가 없거나(불러오는 중) disabled(서버 연결 필요)면 포커스 가능한 내용이 없으므로 이 영역이 Tab 정지점이 된다.
    // 편집 가능해지면 -1 로 두어 이미 이 영역에 있던 포커스가 사라지지 않게 한다(CR-20)
    <div
      tabIndex={n.disabled ? 0 : -1}
      className="flex h-full flex-col gap-2 p-3 outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">
          메모
        </label>
        {/* live region 은 role 을 바꾸지 않는다: status 컨테이너는 항상 두고(고정 문구 "저장됨"만), 실패는 새 alert 노드를 삽입해 즉시 알린다.
            "저장 중…" 은 낭독하지 않고(타이핑마다 반복되므로), 저장 시각은 live 밖의 보이는 텍스트로 둔다(AX-20, AX-27) */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {n.pending && save.kind === 'idle' && <span>저장 대기 중</span>}
          {save.kind === 'saving' && <span aria-hidden="true">저장 중…</span>}
          <span data-testid="notes-status" data-state={save.kind} role="status">
            {save.kind === 'saved' ? '저장됨' : ''}
          </span>
          {save.kind === 'saved' && save.updatedAt && <span>{formatTime(save.updatedAt)}</span>}
          {save.kind === 'failed' && (
            <span role="alert" className="text-destructive">
              {failureText(save.code)}
            </span>
          )}
          {save.kind === 'failed' && !n.conflict && save.code !== 'body_too_large' && (
            <Button size="sm" variant="outline" disabled={n.disabled} onClick={n.retrySave}>
              다시 저장
            </Button>
          )}
          {n.conflict && (
            <Button ref={reopen} size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setDeferred(null)}>
              충돌 확인
            </Button>
          )}
        </div>
      </div>
      {n.loadError && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span role="alert" className="text-destructive">
            {loadFailure(n.loadError)}
          </span>
          <Button size="sm" variant="outline" onClick={n.retryLoad}>
            다시 시도
          </Button>
        </div>
      )}
      {n.isLoading && (
        <p className="text-sm text-muted-foreground">{offline ? '서버 연결 필요 — 연결되면 메모를 불러옵니다' : '불러오는 중…'}</p>
      )}
      {n.initialized && <NotesEditor id={id} {...n} />}

      <Dialog open={!!n.conflict && n.conflict !== deferred} onOpenChange={(open) => setDeferred(open ? null : n.conflict)}>
        <DialogContent
          className="grid-cols-1"
          onCloseAutoFocus={(event) => {
            if (reopen.current) {
              event.preventDefault()
              reopen.current.focus()
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>다른 기기에서 수정됨</DialogTitle>
            <DialogDescription>
              두 내용을 비교해 남길 쪽을 선택하세요. 나중에 결정하면 초안을 계속 편집할 수 있고 자동 저장은 보류됩니다.
            </DialogDescription>
          </DialogHeader>
          {n.conflict && (
            <div className="grid min-w-0 gap-2 text-sm">
              <span>내 초안</span>
              <pre className="max-h-[20vh] overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
                {n.body || '(빈 메모)'}
              </pre>
              <span>서버 내용</span>
              <pre className="max-h-[20vh] overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
                {n.conflict.body || '(빈 메모)'}
              </pre>
            </div>
          )}
          <DialogFooter className="flex-col sm:flex-row sm:flex-wrap">
            <DialogClose asChild>
              <Button variant="ghost">나중에 결정</Button>
            </DialogClose>
            <Button variant="outline" onClick={n.loadServer}>
              서버 내용 불러오기
            </Button>
            <Button onClick={n.overwrite} disabled={n.disabled}>
              내 내용으로 덮어쓰기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function NotesEditor({ id, body, setBody, disabled }: { id: string } & ReturnType<typeof useNotes>) {
  return (
    <Textarea
      id={id}
      value={body}
      disabled={disabled}
      onChange={(e) => setBody(e.target.value)}
      placeholder={disabled ? '' : '마크다운으로 메모를 작성하세요'}
      className="min-h-0 flex-1 resize-none font-mono"
      spellCheck={false}
    />
  )
}
