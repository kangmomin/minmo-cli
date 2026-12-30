import { useId, useState } from 'react'

import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { clampNickname, useReposStore } from '../../store/repos'
import { RepoPicker } from './RepoPicker'

export interface GroupDialogProps {
  /** 고칠 그룹 id. null 이면 새 그룹 */
  id: string | null
  open: boolean
  onOpenChange(open: boolean): void
  /** 새 그룹을 저장했을 때 그 id */
  onCreated?(id: string): void
}

/** 사용자 정의 그룹 만들기·고치기·지우기(#105) — 이름과 묶을 저장소를 고른다 */
export function GroupDialog({ id, open, onOpenChange, onCreated }: GroupDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{id === null ? '그룹 만들기' : '그룹 편집'}</DialogTitle>
          <DialogDescription>
            {id === null ? '이름을 정해 빈 그룹을 만듭니다. 나중에 저장소를 선택하거나 그룹에 끌어 놓으세요.' : '저장소를 선택해 그룹에 넣거나 선택을 해제해 뺄 수 있습니다.'}
          </DialogDescription>
        </DialogHeader>
        {open && <GroupForm id={id} onDone={() => onOpenChange(false)} onCreated={onCreated} />}
      </DialogContent>
    </Dialog>
  )
}

function GroupForm({ id, onDone, onCreated }: { id: string | null; onDone(): void; onCreated?(id: string): void }) {
  const uid = useId()
  const existing = useReposStore((s) => (id === null ? undefined : s.groups[id]))
  const [initial] = useState(existing)
  const [name, setName] = useState(initial?.name ?? '')
  const [changes, setChanges] = useState(new Map<string, { full: string; on: boolean }>())
  const [confirmRemove, setConfirmRemove] = useState(false)
  const toggle = (full: string, on: boolean) => {
    const key = full.toLowerCase()
    const next = new Map(changes)
    if (on === !!existing?.repos.some((r) => r.toLowerCase() === key)) next.delete(key)
    else next.set(key, { full, on })
    setChanges(next)
  }
  const trimmed = name.trim()

  // Why: 편집 중 다른 창에서 바꾼 순서와 소속을 보존하고 여기서 선택한 항목만 적용한다.
  function selected(repos: string[] = []) {
    const result = new Map(repos.map((r) => [r.toLowerCase(), r]))
    for (const [key, { full, on }] of changes) {
      if (on) result.set(key, full)
      else result.delete(key)
    }
    return [...result.values()]
  }

  function onSave() {
    const store = useReposStore.getState()
    const latest = id === null ? undefined : store.groups[id]
    if (id !== null && !latest) return onDone()
    const saved = store.saveGroup(id, { name: latest && name === initial?.name ? latest.name : trimmed, repos: selected(latest?.repos) })
    if (saved === null) return
    if (id === null) onCreated?.(saved)
    onDone()
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor={`${uid}-name`}>그룹 이름</Label>
        <Input id={`${uid}-name`} onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && trimmed) {
            e.preventDefault()
            onSave()
          }
        }} value={name} onChange={(e) => setName(clampNickname(e.target.value))} placeholder="예: 백엔드" />
      </div>

      {id !== null && <RepoPicker sel={selected(existing?.repos)} toggle={toggle} />}

      <DialogFooter className="gap-2 sm:justify-between">
        {id !== null ? (
          confirmRemove ? (
            <Button
              variant="destructive"
              onClick={() => {
                useReposStore.getState().removeGroup(id)
                onDone()
              }}
            >
              정말 삭제
            </Button>
          ) : (
            // 저장소·설정은 지우지 않는다 — 그래도 한 번 더 누르게 해 실수로 지우지 않게 한다
            <Button variant="ghost" onClick={() => setConfirmRemove(true)}>
              그룹 삭제
            </Button>
          )
        ) : (
          <span />
        )}
        <Button onClick={onSave} disabled={trimmed === ''}>
          저장
        </Button>
      </DialogFooter>
    </div>
  )
}
