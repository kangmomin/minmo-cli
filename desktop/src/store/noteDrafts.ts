import { create } from 'zustand'
import type { Notes } from '@minmo/api-client'

export type DraftKey = { userId: string; owner: string; repo: string; key: string }

/**
 * 보존 본문 + 작성 당시 알던 서버 updatedAt.
 * 복원 PUT 은 이 base 를 그대로 써야 그 사이 다른 기기의 수정을 409 로 감지한다(notes 쓰기 규칙).
 */
export type NoteDraft = {
  body: string
  baseUpdatedAt: string | null
  sending?: { body: string }
  queued?: boolean
  conflict?: { body: string; updatedAt: string | null }
  failure?: string
}

export interface NoteDraftState {
  drafts: Record<string, NoteDraft>
  read(k: DraftKey): NoteDraft | undefined
  save(k: DraftKey, draft: NoteDraft): void
  /** 같은 사용자 키면 꺼내고(삭제) 반환, 없으면 null */
  take(k: DraftKey): NoteDraft | null
  /** 다른 사용자로 로그인하면 그 외 사용자의 초안 폐기 */
  discardOtherUsers(userId: string): void
}

const SEP = '\u0000'
// owner/repo 는 서버 저장 키와 같이 대소문자를 무시한다
const keyOf = (k: DraftKey) => [k.userId, k.owner.toLowerCase(), k.repo.toLowerCase(), k.key].join(SEP)

// Why: PUT을 시작한 탭이 사라진 뒤에도 현재 열려 있는 편집기의 읽기 캐시와 저장 표시를 함께 갱신한다.
type Accept = (notes: Notes) => void
const editors = new Map<string, Set<Accept>>()
export function watchNoteSave(k: DraftKey, accept: Accept) {
  const id = keyOf(k)
  const listeners = editors.get(id) ?? new Set<Accept>()
  listeners.add(accept)
  editors.set(id, listeners)
  return () => {
    listeners.delete(accept)
    if (listeners.size === 0) editors.delete(id)
  }
}

export function finishNoteSave(k: DraftKey, notes: Notes, fallback: Accept) {
  const listeners = editors.get(keyOf(k))
  if (listeners) listeners.forEach((accept) => accept(notes))
  else fallback(notes)
  useNoteDraftStore.getState().take(k)
}

// 메모리 전용(영속 저장 안 함 — Plan 기각 항목 "오프라인 draft 영속화")
export const useNoteDraftStore = create<NoteDraftState>()((set, get) => ({
  drafts: {},
  read: (k) => get().drafts[keyOf(k)],
  save: (k, draft) => set((s) => ({ drafts: { ...s.drafts, [keyOf(k)]: draft } })),
  take: (k) => {
    const id = keyOf(k)
    const draft = get().drafts[id]
    if (draft === undefined) return null
    set((s) => {
      const next = { ...s.drafts }
      delete next[id]
      return { drafts: next }
    })
    return draft
  },
  discardOtherUsers: (userId) =>
    set((s) => ({
      drafts: Object.fromEntries(Object.entries(s.drafts).filter(([id]) => id.split(SEP)[0] === userId)),
    })),
}))
