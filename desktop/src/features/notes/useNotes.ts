import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { ApiError, type Notes } from '@minmo/api-client'

import { useDeps } from '../../app/deps'
import { handleApiError, isUnauthorized } from '../../lib/apiErrors'
import { queryKeys } from '../../lib/queryKeys'
import { finishNoteSave, useNoteDraftStore, watchNoteSave, type NoteDraft } from '../../store/noteDrafts'
import { useSessionStore } from '../../store/session'

export type NotesSaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; updatedAt: string | null }
  | { kind: 'failed'; code: string }

export type NotesConflict = { body: string; updatedAt: string | null }

export const NOTES_DEBOUNCE_MS = 1000
export const NOTES_MAX_BYTES = 1_048_576

const encoder = new TextEncoder()
const utf8Length = (s: string) => encoder.encode(s).length

function saveStateOf(draft: NoteDraft | undefined, saved: Notes | null): NotesSaveState {
  if (draft?.conflict) return { kind: 'failed', code: 'conflict' }
  if (draft?.failure) return { kind: 'failed', code: draft.failure }
  if (draft?.sending) return { kind: 'saving' }
  if (!draft && saved) return { kind: 'saved', updatedAt: saved.updatedAt }
  return { kind: 'idle' }
}

/**
 * Why: 탭을 닫은 뒤에도 전송 중인 메모와 최신 입력을 보존한다.
 * 같은 사용자·이슈에는 PUT 한 건만 진행하고 응답이 오면 마지막 입력만 이어 보낸다.
 */
export function useNotes(owner: string, repo: string, key: string) {
  const { api } = useDeps()
  const queryClient = useQueryClient()
  const token = useSessionStore((s) => s.token)
  const userId = useSessionStore((s) => s.me?.id)
  const status = useSessionStore((s) => s.status)
  const id = useMemo(() => (userId ? { userId, owner, repo, key } : null), [userId, owner, repo, key])
  const draft = useNoteDraftStore((s) => (id ? s.read(id) : undefined))
  const [saved, setSaved] = useState<Notes | null>(null)
  const query = useQuery({
    queryKey: queryKeys.notes(owner, repo, key),
    queryFn: () => api.getNotes(owner, repo, key),
    enabled: !!token,
    gcTime: Infinity,
  })

  const accept = useCallback((notes: Notes) => {
    if (!id) return
    // Why: PUT 전에 시작한 느린 GET이 저장 직후 본문을 되돌리지 않게 한다.
    const queryKey = queryKeys.notes(id.owner, id.repo, id.key)
    void queryClient.cancelQueries({ queryKey, exact: true }, { silent: true })
    queryClient.setQueryData(queryKey, notes)
    setSaved(notes)
  }, [id, queryClient])
  useEffect(() => id ? watchNoteSave(id, accept) : undefined, [id, accept])

  const send = useCallback(async function send(retry = false): Promise<void> {
    const session = useSessionStore.getState()
    if (!id || !session.token || session.me?.id !== id.userId || session.status !== 'online') return
    const store = useNoteDraftStore.getState()
    const current = store.read(id)
    if (!current || current.conflict || (current.failure && !retry)) return
    if (current.sending) {
      if (current.body !== current.sending.body && !current.queued) store.save(id, { ...current, queued: true })
      return
    }
    const { body, baseUpdatedAt } = current
    if (utf8Length(body) > NOTES_MAX_BYTES) {
      store.save(id, { body, baseUpdatedAt, failure: 'body_too_large' })
      return
    }
    const sending = { body }
    store.save(id, { body, baseUpdatedAt, sending })
    let result: Notes
    try {
      result = await api.putNotes(id.owner, id.repo, id.key, { body, baseUpdatedAt })
    } catch (e) {
      const latest = store.read(id)
      if (latest?.sending !== sending) return
      const pending = { body: latest.body, baseUpdatedAt }
      if (e instanceof ApiError && e.code === 'conflict' && e.current) {
        if (e.current.body !== body && e.current.body !== latest.body) {
          store.save(id, { ...pending, conflict: e.current })
          return
        }
        result = e.current
      } else {
        const failure = e instanceof ApiError ? e.code : 'unknown'
        store.save(id, isUnauthorized(e) ? pending : { ...pending, failure })
        if (session.token === useSessionStore.getState().token) handleApiError(e, { queryClient })
        return
      }
    }
    // Why: 탭 전환 중에 들어온 새 입력은 이전 응답으로 지우지 않는다.
    const latest = store.read(id)
    if (latest?.sending !== sending) return
    if (session.token !== useSessionStore.getState().token) {
      store.save(id, { body: latest.body, baseUpdatedAt: result.updatedAt })
      return
    }
    if (latest.body === result.body) {
      finishNoteSave(id, result, accept)
    } else {
      store.save(id, { body: latest.body, baseUpdatedAt: result.updatedAt })
      if (latest.queued) await send()
    }
  }, [api, id, queryClient, accept])

  // Why: 복원된 초안도 편집 당시 base로 저장한다. 충돌·실패는 사용자가 결정하기 전까지 보존한다.
  const waiting = !!draft && !draft.conflict && !draft.failure && (!draft.sending || draft.sending.body !== draft.body)
  useEffect(() => {
    if (!token || status !== 'online' || !waiting) return
    const timer = setTimeout(() => void send(), NOTES_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [send, status, token, waiting, draft?.body])

  // Why: 언마운트 시 대기 중인 편집을 전송한다. 이미 진행 중이면 최신본 한 건만 예약한다.
  useEffect(
    () => () => {
      void send()
    },
    [send],
  )

  const setBody = (body: string) => {
    if (!id) return
    const store = useNoteDraftStore.getState()
    const previous = store.read(id)
    if (!previous && !query.data) return
    setSaved(null)
    // Why: null은 아직 생성되지 않은 메모의 명시적인 base다.
    const baseUpdatedAt = previous ? previous.baseUpdatedAt : (query.data?.updatedAt ?? null)
    store.save(id, { ...previous, body, baseUpdatedAt, failure: undefined })
  }

  const conflict = draft?.conflict ?? null
  const overwrite = () => {
    if (!id || !draft || !conflict || status !== 'online') return
    useNoteDraftStore.getState().save(id, { body: draft.body, baseUpdatedAt: conflict.updatedAt })
    void send()
  }

  const loadError = !query.data && query.isError && !query.isFetching && !!token && status === 'online'
  const initialized = !!draft || !!query.data
  return {
    body: draft?.body ?? query.data?.body ?? '',
    setBody,
    saveState: saveStateOf(draft, saved),
    pending: waiting,
    conflict,
    loadServer: () => {
      if (conflict && id) finishNoteSave(id, conflict, accept)
    },
    overwrite,
    retrySave: () => void send(true),
    retryLoad: () => void query.refetch(),
    loadError: loadError ? (query.error instanceof ApiError ? query.error.code : 'unknown') : null,
    disabled: status === 'offline' || !token || !id || !initialized,
    isLoading: !initialized && !loadError,
    initialized,
  }
}
