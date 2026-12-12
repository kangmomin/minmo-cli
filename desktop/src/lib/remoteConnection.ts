import type { Unlisten } from './tauri'

export type RemoteLink = 'connecting' | 'open' | 'closed' | 'rejected'

type Pending = { resolve(v: unknown): void; reject(e: Error): void }
type WsLike = Pick<WebSocket, 'send' | 'close'> & { onopen: unknown; onmessage: unknown; onclose: unknown; onerror: unknown }

const CONNECT_MS = 10_000
const SLOW_CONNECT_MS = 2_000
const PROBE_INTERVAL_MS = 10_000
const PROBE_TIMEOUT_MS = 5_000
const RESYNC_INTERVAL_MS = 1_000

export class RemoteDisconnected extends Error {}

export class RemoteConnection {
  private ws: WsLike | null = null
  private seq = 0
  private pending = new Map<number, Pending>()
  private listeners = new Map<string, Set<(payload: unknown) => void>>()
  private links = new Set<(s: RemoteLink) => void>()
  private resyncs = new Set<(sameHost: boolean) => void>()
  private connecting?: { resolve(): void; reject(e: Error): void }
  private timer?: ReturnType<typeof setTimeout>
  private syncTimer?: ReturnType<typeof setTimeout>
  private lastAck = 0
  private lastSync = -Infinity
  private probeId?: number
  private instance?: string
  private opened = false
  link: RemoteLink = 'closed'

  constructor(
    private url: string,
    private token: string,
    private create: (url: string) => WsLike = (u) => new WebSocket(u) as unknown as WsLike,
    private stream: 'screen' | 'agents' = 'screen',
  ) {}

  onLink(cb: (s: RemoteLink) => void): Unlisten {
    this.links.add(cb)
    return () => this.links.delete(cb)
  }

  onResync(cb: (sameHost: boolean) => void): Unlisten {
    this.resyncs.add(cb)
    return () => this.resyncs.delete(cb)
  }

  private setLink(s: RemoteLink) {
    this.link = s
    for (const cb of this.links) cb(s)
  }

  private resync(sameHost: boolean) {
    this.lastSync = Date.now()
    for (const cb of this.resyncs) cb(sameHost)
  }

  private lagged() {
    if (this.syncTimer !== undefined) return
    const elapsed = Date.now() - this.lastSync
    if (elapsed < 0 || elapsed >= RESYNC_INTERVAL_MS) return this.resync(true)
    // Why: 밀린 조각마다 다시 받으면 연결이 더 밀린다. 마지막 누락까지 한 번 더 맞춘다.
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined
      this.resync(true)
    }, RESYNC_INTERVAL_MS - elapsed)
  }

  connect(): Promise<void> {
    if (this.ws || this.connecting) return Promise.reject(new Error('이미 연결 중입니다'))
    return new Promise<void>((resolve, reject) => {
      this.connecting = { resolve, reject }
      this.setLink('connecting')
      if (!this.connecting) return
      let ws: WsLike
      try {
        ws = this.create(this.url)
      } catch {
        this.finish('closed')
        return
      }
      this.ws = ws
      this.timer = setTimeout(() => this.finish('closed'), CONNECT_MS)
      ws.onopen = () => {
        if (this.ws === ws) this.send({ auth: this.token, agentsOnly: this.stream === 'agents' || undefined })
      }
      ws.onmessage = (e: { data: unknown }) => {
        if (this.ws !== ws) return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(String(e.data)) as Record<string, unknown>
        } catch {
          return
        }
        if (!msg || typeof msg !== 'object') return
        if (this.connecting) {
          if (msg.auth === false) return this.finish('rejected')
          if (msg.auth !== true) return
          const sameHost = typeof msg.instance === 'string' && msg.instance === this.instance
          this.instance = typeof msg.instance === 'string' ? msg.instance : undefined
          clearTimeout(this.timer)
          this.lastAck = Date.now()
          this.timer = setTimeout(this.check, PROBE_INTERVAL_MS)
          this.connecting.resolve()
          this.connecting = undefined
          this.setLink('open')
          if (this.opened && this.ws === ws && this.stream === 'screen') this.resync(sameHost)
          this.opened = true
          return
        }
        if (typeof msg.event === 'string') {
          if (msg.event === 'lagged') this.lagged()
          for (const cb of this.listeners.get(msg.event) ?? []) cb(msg.payload)
          return
        }
        if (typeof msg.id !== 'number') return
        if (msg.id === this.probeId) {
          // Why: 예전 호스트의 미지원 응답도 왕복이 된 증거다.
          this.probeId = undefined
          this.lastAck = Date.now()
          return
        }
        const p = this.pending.get(msg.id)
        if (!p) return
        this.lastAck = Date.now()
        // Why: 확인 요청 뒤에 보낸 호출의 응답도 왕복이 된 증거다. 복귀 직전의 늦은 응답은 제외한다.
        if (this.probeId !== undefined && msg.id > this.probeId) this.probeId = undefined
        this.pending.delete(msg.id)
        if (msg.ok === true) p.resolve(msg.value)
        else p.reject(new Error(typeof msg.error === 'string' ? msg.error : '호출에 실패했습니다'))
      }
      ws.onclose = ws.onerror = () => {
        if (this.ws === ws) this.finish('closed')
      }
    })
  }

  private check = () => {
    if (this.link !== 'open') return
    if (this.probeId !== undefined) return this.finish('closed')
    // Why: 터미널 출력만으로는 반대 방향이 막혔는지 모른다. 정상 호출의 응답은 추가 확인을 대신한다.
    const elapsed = Date.now() - this.lastAck
    if (elapsed < 0 || elapsed >= PROBE_INTERVAL_MS) this.probe()
    else this.timer = setTimeout(this.check, PROBE_INTERVAL_MS - elapsed)
  }

  probe(replace = false) {
    if (this.link !== 'open' || (!replace && this.probeId !== undefined)) return
    clearTimeout(this.timer)
    this.timer = setTimeout(this.check, PROBE_TIMEOUT_MS)
    this.probeId = ++this.seq
    this.send({ id: this.probeId, method: 'ping', args: [] })
  }

  private finish(reason: 'closed' | 'rejected') {
    const ws = this.ws
    this.ws = null
    clearTimeout(this.timer)
    clearTimeout(this.syncTimer)
    this.syncTimer = undefined
    this.probeId = undefined
    this.connecting?.reject(new Error(reason))
    this.connecting = undefined
    // Why: 끊기기 직전에 보낸 입력이나 저장은 호스트에서 이미 처리했을 수 있어 다시 보내지 않는다.
    for (const p of this.pending.values()) p.reject(new RemoteDisconnected('호스트와의 연결이 끊겼습니다'))
    this.pending.clear()
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      ws.close()
    }
    this.setLink(reason)
  }

  close() {
    if (this.ws || this.connecting) this.finish('closed')
  }

  private send(message: unknown) {
    try {
      this.ws?.send(JSON.stringify(message))
    } catch {
      this.finish('closed')
    }
  }

  call<T>(method: string, args: unknown[]): Promise<T> {
    if (!this.ws || this.link !== 'open') return Promise.reject(new RemoteDisconnected('호스트와 연결되어 있지 않습니다'))
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.send({ id, method, args })
    })
  }

  on<T>(event: string, cb: (payload: T) => void): Unlisten {
    const set = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, set)
    const fn = cb as (payload: unknown) => void
    set.add(fn)
    return () => set.delete(fn)
  }
}

type Watch = { opened(): void; lost(): void; rejected(): void; retrying?(): void; slow?(): void }

export function maintainConnection(conn: RemoteConnection, watch: Watch, maxDelay = 8_000) {
  let stopped = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let slowTimer: ReturnType<typeof setTimeout> | undefined
  let slow = false
  let replacing = false
  let offline = navigator.onLine === false
  let attempt = 0
  let lastWake = -Infinity
  function start() {
    if (stopped) return
    clearTimeout(retry)
    retry = undefined
    void conn.connect().catch(() => undefined)
  }

  const unlisten = conn.onLink((link) => {
    if (stopped) return
    clearTimeout(slowTimer)
    slow = false
    if (link === 'rejected') {
      stopped = true
      watch.rejected()
    } else if (link === 'closed') {
      if (replacing) return
      // Why: 여러 기기가 동시에 복귀할 때 호스트에 요청이 몰리지 않게 대기 시간을 조금씩 달리한다.
      const delay = Math.min(maxDelay, 750 * 2 ** Math.min(attempt++, 6))
      retry = setTimeout(start, Math.round(delay * (0.75 + Math.random() * 0.25)))
      watch.lost()
    } else if (link === 'open') {
      attempt = 0
      watch.opened()
    } else {
      slowTimer = setTimeout(() => {
        slow = true
        watch.slow?.()
      }, SLOW_CONNECT_MS)
      watch.retrying?.()
    }
  })

  function retryNow(networkRestored = false) {
    if (stopped) return
    if (retry !== undefined) return start()
    if (conn.link !== 'connecting' || !(slow || networkRestored)) return
    // Why: 인증을 기다리는 소켓이 이전 네트워크에 남을 수 있다. 이미 열린 세션은 유지한다.
    replacing = true
    conn.close()
    replacing = false
    start()
  }
  const wake = (event?: Event) => {
    if (stopped) return
    const restored = event?.type === 'online' && offline
    if (event?.type === 'online' || event?.type === 'offline') offline = event.type === 'offline'
    if (retry !== undefined) return start()
    if (conn.link === 'connecting') {
      if (event?.type === 'online') retryNow(restored)
      return
    }
    const now = Date.now()
    if (!restored && now >= lastWake && now - lastWake < 1000) return
    lastWake = now
    conn.probe(restored)
  }
  const visible = () => {
    if (document.visibilityState === 'visible') wake()
  }
  // Why: 외부 인터넷이 끊겨도 같은 네트워크의 PC에는 붙을 수 있다. 브라우저의 상태는 확인 계기로만 쓴다.
  const events = ['online', 'offline', 'pageshow', 'focus'] as const
  for (const event of events) window.addEventListener(event, wake)
  document.addEventListener('visibilitychange', visible)
  start()
  return {
    retryNow: () => retryNow(),
    stop() {
      stopped = true
      clearTimeout(retry)
      clearTimeout(slowTimer)
      for (const event of events) window.removeEventListener(event, wake)
      document.removeEventListener('visibilitychange', visible)
      unlisten()
      conn.close()
    },
  }
}
