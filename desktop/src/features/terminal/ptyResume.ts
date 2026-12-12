import { RemoteDisconnected } from '../../lib/remoteConnection'
import type { PtyCursor, PtyDataEvent, PtyFound } from '../../lib/tauri'

type ResumeOptions = {
  id: string
  offset: number | undefined
  limit: number
  size(): { cols: number; rows: number }
  find(cursor?: PtyCursor): Promise<PtyFound | null>
  restore(found: PtyFound): void
  output(data: string): void
  busy(active: boolean): void
  missing(replaced: boolean): void
  failed(error: unknown): void
}

export function trackRemoteOutput(options: ResumeOptions) {
  let offset = options.offset
  let stopped = false
  let fetching = false
  let again = false
  let reset = false
  let blocked = false
  let pending: PtyDataEvent[] = []
  let pendingChars = 0

  function receive(e: PtyDataEvent) {
    if (stopped || e.id !== options.id) return
    if (offset !== undefined && e.end !== undefined && e.end <= offset) return
    if (blocked) {
      // Why: 응답을 기다리는 동안에도 출력은 이어진다. 한도를 넘으면 다음 조회에서 빠진 부분만 받는다.
      if (again || !fetching) return
      pendingChars += e.data.length
      if (pendingChars > options.limit) again = true
      else pending.push(e)
      return
    }
    offset = e.end
    options.output(e.data)
  }

  async function recover(sameHost: boolean) {
    if (stopped) return
    if (!sameHost) reset = true
    if (fetching) {
      again = true
      return
    }
    blocked = fetching = true
    options.busy(true)
    try {
      do {
        again = false
        pending = []
        pendingChars = 0
        if (reset) offset = undefined
        reset = false
        const cursor = offset === undefined ? undefined : { id: options.id, offset, ...options.size() }
        const found = await options.find(cursor)
        if (stopped) return
        if (reset) continue
        if (!found || found.id !== options.id) {
          options.missing(!!found)
          return
        }
        options.restore(found)
        offset = found.offset
      } while (again)
      blocked = false
      for (const e of pending) {
        if (e.end !== undefined) receive(e)
      }
    } catch (error) {
      if (!stopped && !(error instanceof RemoteDisconnected)) options.failed(error)
    } finally {
      pending = []
      fetching = false
      if (!stopped) options.busy(false)
    }
  }

  return {
    receive,
    recover,
    blocked: () => blocked,
    stop() {
      stopped = true
      pending = []
    },
  }
}
