// 원격 화면용 TauriApi — 다른 PC·휴대폰의 브라우저가 호스트(minmo 데스크톱 앱, src-tauri/src/remote.rs)에 붙어
// 같은 화면을 쓴다. 호출은 WebSocket 으로 호스트에 보내고, 터미널 출력 같은 이벤트도 그 연결로 받는다.
import type { RemoteConnection } from './remoteConnection'
import type { NotifyTarget, TauriApi } from './tauri'
import { KEYCHAIN_KEYS, TAURI_EVENTS } from './tauri'

/** GitHub 토큰 자리에 넣어 보내는 표식 — 호스트가 실제 토큰으로 바꾼다(토큰은 호스트 밖으로 나오지 않는다). remote.rs 와 같아야 한다 */
export const TOKEN_SENTINEL = '__MINMO_HOST_GITHUB_TOKEN__'
/** 세션 토큰 자리 — /api 요청은 호스트가 자기 세션으로 바꿔 보낸다 */
export const SESSION_PLACEHOLDER = 'host-session'
export const DEVICE_HEADER = 'x-minmo-device'
const TOKEN_STORAGE = 'minmo-device-token'

export { RemoteConnection } from './remoteConnection'
export type { RemoteLink } from './remoteConnection'

export function storedDeviceToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE)
  } catch {
    return null
  }
}

export function storeDeviceToken(token: string | null) {
  try {
    if (token === null) localStorage.removeItem(TOKEN_STORAGE)
    else localStorage.setItem(TOKEN_STORAGE, token)
  } catch {
    // 저장소를 쓸 수 없으면 이번 화면에서만 쓴다
  }
}

export class PairError extends Error {
  constructor(
    public code: 'pair_not_open' | 'pair_wrong_code' | 'not_enabled' | 'failed',
    /** 코드가 틀렸을 때 남은 시도 횟수 */
    public left?: number,
  ) {
    super(code)
  }
}

/** 호스트 화면에 띄운 6자리 코드로 이 기기를 등록하고 기기 토큰을 받는다 */
export async function pairDevice(origin: string, code: string, name: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(`${origin}/pair`, { method: 'POST', signal: AbortSignal.timeout(12_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name }) })
  if (res.ok) return ((await res.json()) as { token: string }).token
  const text = await res.text()
  if (text === 'pair_not_open' || text === 'not_enabled') throw new PairError(text)
  try {
    const body = JSON.parse(text) as { error?: string; left?: number }
    if (body.error === 'pair_wrong_code') throw new PairError('pair_wrong_code', body.left)
  } catch (e) {
    if (e instanceof PairError) throw e
  }
  throw new PairError('failed')
}

/** on* 메서드 → 호스트가 전달하는 이벤트 이름. 여기에 없는 on* 은 원격 화면에서 일어나지 않는 일이다(창 닫기 등) */
const EVENTS: Partial<Record<keyof TauriApi, string>> = {
  onPtyData: TAURI_EVENTS.ptyData,
  onPtyExit: TAURI_EVENTS.ptyExit,
  onPtyResized: TAURI_EVENTS.ptyResized,
  onPtyLink: TAURI_EVENTS.ptyLink,
  onScriptLog: TAURI_EVENTS.scriptLog,
  onSharedChanged: TAURI_EVENTS.sharedChanged,
  onSyncApplied: TAURI_EVENTS.syncApplied,
}

const hostOnly = (what: string) => async (): Promise<never> => {
  throw new Error(`${what}은(는) 호스트 PC 의 화면에서만 할 수 있습니다`)
}

/**
 * 호스트에 그대로 보내는 호출은 따로 적지 않는다(이름과 인자를 그대로 전달 — 무엇을 허용할지는 호스트가 정한다).
 * 여기서 직접 처리하는 것은 이 기기에서 일어나야 하는 일(알림·링크 열기)과 호스트 화면에서만 할 수 있는 일이다.
 */
export function createRemoteTauri(conn: RemoteConnection): TauriApi {
  const notifyClicks = new Set<(target: NotifyTarget) => void>()
  const local: Partial<TauriApi> = {
    runtime: 'remote',
    ptyNetworkRestored: hostOnly('호스트 네트워크 복구'),
    onRemoteResync: (cb) => conn.onResync(cb),
    // 세션·GitHub 토큰은 호스트가 갖는다 — 이 기기는 자리 표시만 쓴다
    keychainGet: async (key) => (key === KEYCHAIN_KEYS.session ? SESSION_PLACEHOLDER : key === KEYCHAIN_KEYS.githubToken ? TOKEN_SENTINEL : null),
    keychainSet: async () => undefined,
    keychainDelete: async () => undefined,
    notify: async (title, body, target) => {
      // 브라우저 알림은 HTTPS(또는 localhost)에서만 된다 — 안 되면 조용히 넘어간다
      if (typeof Notification === 'undefined') return
      let permission = Notification.permission
      if (permission === 'default') permission = await Notification.requestPermission().catch(() => 'denied' as const)
      if (permission !== 'granted') return
      const n = new Notification(title, { body })
      if (target)
        n.onclick = () => {
          window.focus()
          for (const cb of [...notifyClicks]) cb(target)
        }
    },
    onNotifyClick: async (cb) => {
      notifyClicks.add(cb)
      return () => void notifyClicks.delete(cb)
    },
    appShow: async () => window.focus(),
    openUrl: async (url) => {
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    pickFolder: async () => null,
    openDir: hostOnly('폴더 열기'),
    openHtmlFile: hostOnly('HTML 파일 열기'),
    previewLocalFile: hostOnly('이 PC의 파일 미리보기'),
    serverStatus: async () => ({ state: 'external', port: 0, message: null }),
    onServerStatus: async () => () => {},
    serverSettingsGet: async () => ({ port: 0, closeAction: 'tray', warning: null }),
    serverSettingsSave: hostOnly('서버 설정'),
    serverRestart: hostOnly('서버 다시 시작'),
    serverOpenLogDir: hostOnly('로그 폴더 열기'),
    onCloseRequested: async () => () => {},
    appClose: async () => undefined,
    appUpdateCheck: async () => null,
    appUpdateInstall: hostOnly('업데이트'),
    onUpdateProgress: async () => () => {},
    sshHostSave: hostOnly('호스트 등록'),
    sshHostRemove: hostOnly('호스트 삭제'),
    remoteStatus: async () => ({ enabled: true, lan: false, port: 0, addresses: [], devices: [], error: null }),
    remoteConfigure: hostOnly('원격 접속 설정'),
    remotePairStart: hostOnly('기기 등록'),
    remotePairCancel: async () => undefined,
    remoteDeviceRemove: hostOnly('기기 끊기'),
    onRemoteChanged: async () => () => {},
    onRemoteRpc: async () => () => {},
    remoteRpcReply: async () => undefined,
    // 다른 PC 등록과 통합 현황은 데스크톱 앱에서만 한다
    peersList: async () => [],
    deviceName: async () => '',
    peerAdd: hostOnly('다른 PC 등록'),
    peerRemove: hostOnly('다른 PC 삭제'),
    peerOpen: hostOnly('다른 PC 열기'),
    // 새 창은 그 PC 의 앱 안에서만 띄운다
    windowOpen: hostOnly('새 창 열기'),
    // Tailscale 설치·네트워크 설정은 그 PC 앞에서만 한다
    tailscaleStatus: hostOnly('Tailscale 설정'),
    tailscaleInstall: hostOnly('Tailscale 설치'),
    tailscaleInstallCancel: async () => undefined,
    tailscaleLogin: hostOnly('Tailscale 로그인'),
    tailscaleServe: hostOnly('Tailscale HTTPS 설정'),
    // Why: Jev 키는 호스트 키체인에 있고, 보내는 글자는 호스트 화면의 터미널 글자다
    jevDecide: hostOnly('Jev 판정'),
    jevKeyStatus: hostOnly('Jev API 키 확인'),
    jevKeySet: hostOnly('Jev API 키 저장'),
    jevKeyDelete: hostOnly('Jev API 키 지우기'),
    agentsPublish: async () => undefined,
  }
  return new Proxy(local as TauriApi, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined
      if (prop in target) return target[prop as keyof TauriApi]
      // await 나 Promise 판별(then 조회)에 호출로 답하지 않게
      if (prop === 'then') return undefined
      const event = EVENTS[prop as keyof TauriApi]
      if (event) return async (cb: (payload: unknown) => void) => conn.on(event, cb)
      if (prop.startsWith('on')) return async () => () => {}
      return (...args: unknown[]) => conn.call(prop, args)
    },
  })
}

/**
 * 이 화면의 요청을 호스트로 돌린다: minmo 서버(/api)와 GitHub API(/gh)는 호스트가 대신 요청한다.
 * 기기 토큰을 붙이고, api.github.com 으로 가는 요청은 같은 출처의 /gh 로 바꾼다.
 */
export function remoteFetch(origin: string, token: () => string | null, base: typeof fetch = fetch): typeof fetch {
  const GITHUB = 'https://api.github.com'
  return async (input, init) => {
    const original = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = original.startsWith(GITHUB) ? `${origin}/gh${original.slice(GITHUB.length)}` : original
    if (!url.startsWith(`${origin}/api`) && !url.startsWith(`${origin}/gh`)) return base(input, init)
    const headers = new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined))
    const t = token()
    if (t) headers.set(DEVICE_HEADER, t)
    return base(url, { ...init, headers })
  }
}
