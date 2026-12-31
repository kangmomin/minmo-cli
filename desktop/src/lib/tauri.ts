// Tauri invoke 래퍼 인터페이스. UI·도메인 코드는 이 인터페이스에만 의존하고
// 실제 구현(invoke)과 tauri.mock.ts(dev·Playwright) 를 getTauri() 로 고른다.
import type { Platform } from '@minmo/api-client'
import type { CmdResult, GhHost, IssueTarget, RunOptions, ScriptLogEvent, ScriptRunRequest, ScriptRunResult, Unlisten, WorktreeHost } from '@minmo/core'

import { createTauriMock } from './tauri.mock'
import { isPrimaryWindow } from './windowScope'

export type { Platform }
// 호스트 공통 타입은 원격 CLI 와 함께 쓰도록 @minmo/core 에 있다
export type { CmdResult, RunOptions, ScriptLogEvent, ScriptRunRequest, ScriptRunResult, Unlisten } from '@minmo/core'

/** ~/.ssh/config 의 Host 항목(src-tauri/src/commands/ssh.rs SshHost) */
export type SshHostInfo = {
  alias: string
  hostName: string | null
  user: string | null
  /** config = ~/.ssh/config 의 Host, app = 앱에 직접 등록한 호스트 */
  source: 'config' | 'app'
  port: number | null
  identityFile: string | null
}
/** 앱에 등록하는 호스트 — 비밀번호는 저장하지 않는다(키 파일 또는 ssh-agent) */
export type SshHostInput = { alias: string; hostName: string; user: string; port: number; identityFile: string | null }
/** 파일 탭의 폴더 항목 */
export type DirEntry = { name: string; kind: 'dir' | 'file' | 'link' }
/** version 은 저장할 때 그 사이 바뀌었는지 비교하는 값 */
export type TextFile = { content: string; version: string }
/** 원격 호스트 확인 결과 — POSIX(Linux·macOS)만 지원한다 */
export type SshProbe = { platform: 'linux' | 'darwin'; home: string; git: string; tmux: boolean }
export type SshErrorKind = 'host_key' | 'auth' | 'unreachable' | 'unsupported_os' | 'no_git' | 'unknown_host' | 'failed'
export type SshError = { kind: SshErrorKind; message: string }
/** 원격 터미널 — session 이 있으면 전용 tmux 세션에 붙고(ephemeral 은 분할 패널의 -pN 세션 — 끊겨도 남고 패널을 닫을 때 앱이 끝냄), null 이면 로그인 셸 */
export type RemotePty = { host: string; session: string | null; ephemeral: boolean }

/** key(화면의 패널 id)가 있으면 그 패널의 터미널이 이미 떠 있을 때 새로 만들지 않고 그 id 를 돌려준다(다른 기기와 함께 쓴다) */
export type PtySpawnRequest = { cwd: string; cols: number; rows: number; remote?: RemotePty; key?: string }
/** end: 이 조각까지의 전체 출력 길이 — 붙는 화면이 지난 출력(PtyFound.scrollback)과 겹치는 조각을 가려낸다 */
export type PtyDataEvent = { id: string; data: string; end?: number }
/** 원격 터미널의 연결 상태(src-tauri/src/commands/pty.rs 의 LinkView). connected = 연결됨(안내 없음) */
export type PtyLinkPhase = 'waiting' | 'connecting' | 'connected' | 'failed'
/** seq: 상태가 바뀔 때마다 오르는 번호 — 늦게 온 옛 상태를 버린다. at: 다시 접속한 시각(HH:MM) */
export type PtyLink = { phase: PtyLinkPhase; attempt: number; max: number; seq: number; reason: null | 'auth' | 'host_key' | 'spawn'; at: string | null }
export type PtyLinkEvent = PtyLink & { id: string }
/** 터미널이 붙은 tmux 세션(src-tauri/src/commands/pty.rs 의 PtyTmux) */
export type PtyTmux = { session: string; ephemeral: boolean }
/** 이미 떠 있는 터미널 — scrollback(지금까지의 출력)을 먼저 그리고 붙는다 */
export type PtyFound = {
  resumed?: boolean
  id: string
  scrollback: string
  /** scrollback 이 담은 마지막 위치(전체 출력 길이) */
  offset: number
  cols: number
  rows: number
  /** 원격 터미널의 지금 연결 상태 */
  link?: PtyLink
  /** 그 터미널이 붙은 tmux 세션(Rust 가 가진 실제 값, 없으면 null) */
  tmux?: PtyTmux | null
}
export type PtyCursor = { id: string; offset: number; cols: number; rows: number }
export type PtyInfo = { id: string; key: string | null; cwd: string; host: string | null }
/** by: 크기를 바꾼 화면이 ptyResize 에 넘긴 표시(없으면 null) — 화면이 자기가 바꾼 것을 알아본다 */
export type PtyResizedEvent = { id: string; cols: number; rows: number; by?: string | null }
/** 터미널이 Windows ConPTY 위에서 돈다 — xterm 의 windowsPty 옵션 값 */
export type WindowsPty = { backend: 'conpty'; buildNumber: number }

/** 원격 접속(src-tauri/src/remote.rs) — 다른 PC·휴대폰의 브라우저가 이 앱에 붙는다 */
export type RemoteAddress = { kind: 'local' | 'tailscale' | 'tailscale-https' | 'lan'; url: string }
export type RemoteDevice = { id: string; name: string; createdMs: number; lastSeenMs: number; connected: boolean }
export type RemoteStatus = { enabled: boolean; lan: boolean; port: number; addresses: RemoteAddress[]; devices: RemoteDevice[]; error: string | null }
export type RemoteConfigInput = Partial<Pick<RemoteStatus, 'enabled' | 'lan' | 'port'>>
/** 붙은 기기가 보낸 호출 — 이 PC 의 화면이 대신 실행해 remoteRpcReply 로 답한다 */
export type RemoteRpcRequest = { id: number; method: string; args: unknown[] }
export type SharedChangedEvent = { key: string; origin: string; rev?: number }
/** rev: 판 번호 — 저장할 때마다 오른다 */
export type SharedValue = { value: string | null; rev: number }
/** 다른 PC(이 PC 가 접속하는 minmo 호스트). token 은 그 PC 가 이 PC 에 발급한 기기 토큰(키체인에 둔다) */
export type Peer = { id: string; name: string; url: string; token: string | null }
export type PeerInput = { url: string; code: string; name: string }
/** 그 PC 의 화면에서 바로 보여 줄 이슈·터미널 패널 */
export type PeerOpen = { target: IssueTarget; paneId: string | null }
/** 알림을 눌렀을 때 갈 곳 — 이 PC 의 터미널 패널, 또는 다른 PC 의 패널 */
export type NotifyTarget = { kind: 'local'; issueId: string; paneId: string } | { kind: 'peer'; peerId: string; paneId: string; target: IssueTarget | null }

/** 알림에 실어 둔 값을 되읽는다 — OS 를 거쳐 돌아오므로 모양이 맞을 때만 쓴다 */
export function parseNotifyTarget(raw: unknown): NotifyTarget | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.paneId !== 'string') return null
  if (o.kind === 'local' && typeof o.issueId === 'string') return { kind: 'local', issueId: o.issueId, paneId: o.paneId }
  if (o.kind === 'peer' && typeof o.peerId === 'string') {
    const t = o.target as Record<string, unknown> | null | undefined
    const target = typeof t === 'object' && t !== null && typeof t.owner === 'string' && typeof t.repo === 'string' ? (t as unknown as IssueTarget) : null
    return { kind: 'peer', peerId: o.peerId, paneId: o.paneId, target }
  }
  return null
}
/** Tailscale 설치·로그인·HTTPS 도우미(src-tauri/src/tailscale.rs). unavailable = 설치는 됐지만 서비스가 답하지 않음 */
export type TailscaleState = 'missing' | 'needs-login' | 'needs-approval' | 'stopped' | 'starting' | 'running' | 'unknown' | 'unavailable'
/** command 는 화면에 그대로 보여 주는 설치 명령, auto 면 앱이 그 명령을 대신 실행할 수 있다 */
export type TailscaleInstallPlan = { command: string | null; auto: boolean; downloadUrl: string }
export type TailscaleStatus = {
  state: TailscaleState
  name: string | null
  ips: string[]
  /** tailnet 안에서 여는 HTTPS 주소(tailscale serve 가 원격 접속 포트를 가리킬 때) */
  httpsUrl: string | null
  /** 443 에 사용자가 따로 건 tailscale serve 설정이 있다 — 건드리지 않는다 */
  httpsConflict: boolean
  install: TailscaleInstallPlan | null
  /** 설치 명령이 돌고 있다 */
  installing: boolean
  error: string | null
}
/** transient = 진행 막대처럼 앞 줄을 덮어쓰는 줄 */
export type TailscaleLogEvent = { line: string; transient: boolean }
/** native = Tauri 창, remote = 다른 기기의 브라우저(호스트에 붙음), mock = 개발·테스트 */
export type RuntimeKind = 'native' | 'remote' | 'mock'

/** 서버 상태(src-tauri/src/server.rs Status) — external 은 내장 서버를 띄우지 않을 때(배포 빌드, debug 의 외부 서버) */
export type ServerState = 'starting' | 'running' | 'failed' | 'stopped' | 'external'
/** url: 내장 서버 대신 쓰는 서버 주소(배포 빌드). 없으면 127.0.0.1:port */
export type ServerStatus = { state: ServerState; port: number; message: string | null; url?: string | null }
/** 창을 닫을 때: 매번 묻기 · 트레이로 숨기기(서버 유지) · 종료 */
export type CloseAction = 'ask' | 'tray' | 'quit'
/** 서버 설정(포트·창 닫기 동작) */
export type ServerSettings = {
  port: number
  closeAction: CloseAction
  /** 작업 폴더 경로·생성 후 스크립트를 같은 계정의 다른 PC 와 함께 쓴다(기본 꺼짐 — 이 PC 에만 저장) */
  sharePaths?: boolean
  /** 서버 설정 요청에 붙일 이 PC 의 식별자. 경로를 함께 쓰면 null */
  pcId?: string | null
  /** 이 버전 전에 만든 설정 파일인가 — 그때 함께 쓰는 값에만 둔 경로·스크립트를 이 PC 의 값으로 옮긴다(새로 설치하면 false) */
  legacyPaths?: boolean
  /** 옮기기를 마친 "계정 id@서버 주소" */
  pathsAdoptedFor?: string[]
  /** 설정 파일이 깨져 기본값으로 시작한 경우 등 */
  warning: string | null
}
/** 바꿀 값만 */
export type ServerSettingsInput = Partial<Pick<ServerSettings, 'port' | 'closeAction' | 'sharePaths'>> & {
  /** 옮기기를 마친 "계정 id@서버 주소"를 더한다 */
  pathsAdoptedKey?: string
}

/** Claude Code 하위 에이전트의 메타 파일(src-tauri/src/commands/agents.rs SubagentFile) — meta 는 meta.json 원문 */
export type SubagentFile = { id: string; meta: string; updatedMs: number }
/** Why: Claude Code 최신 세션 기록의 끝부분(src-tauri/src/commands/agents.rs claude_last_reply, #122) — tail 은 기록 원문, updatedMs 는 기록 시각 */
export type ClaudeReplyTail = { tail: string; updatedMs: number }

/** 토큰 수(src-tauri/src/commands/usage.rs Tokens). 합계에는 cacheRead 를 넣지 않는다 — 요청마다 대화 전체가 다시 세어진다 */
export type UsageTokens = { input: number; output: number; cacheWrite: number; cacheRead: number }
/** 한도 사용률. windowMinutes: 300 = 5시간, 10080 = 1주. resetsAtMs 는 모르면 0 */
export type UsageLimit = { usedPercent: number; windowMinutes: number; resetsAtMs: number }
/** limits 는 Codex 를 마지막으로 쓴 시점(limitsAtMs)의 값이다(없으면 빈 목록·0) */
export type CodexUsage = { tokens: UsageTokens; limits: UsageLimit[]; limitsAtMs: number }
/**
 * AI 별 사용량 — 그 컴퓨터의 기록에서 읽는다. null 은 그 도구의 기록 폴더가 없다는 뜻이다(쓰지 않는 도구).
 * unavailable: 원격 호스트에 python3 이 없어 읽지 못했다
 */
export type AgentUsage = { claude: UsageTokens | null; codex: CodexUsage | null; gemini: UsageTokens | null; unavailable?: 'python3' }

/** 새 버전 정보(src-tauri/src/update.rs UpdateInfo) */
export type UpdateInfo = { version: string; currentVersion: string; notes: string | null; date: string | null }
export type UpdateProgress = { downloaded: number; total: number | null }

export const KEYCHAIN_KEYS = {
  session: 'minmo.session',
  githubToken: 'minmo.github-token',
  pairToken: 'minmo.pair-token',
} as const

/** 데스크탑 전용 기능(PTY·키체인 등)을 더한 Tauri 호스트 — worktree·GitHub 공용 인터페이스를 모두 만족한다 */
export interface TauriApi extends WorktreeHost, GhHost {
  /** 이 구현이 어디서 도는가 */
  readonly runtime: RuntimeKind
  /** git <args> — non-zero 종료도 reject 하지 않고 code 로 돌려준다 */
  gitRun(args: string[], opts?: RunOptions): Promise<CmdResult>
  ghRun(args: string[], opts?: RunOptions & { stdin?: string }): Promise<CmdResult>
  /** gh 설치 + `gh auth status` 성공 여부 */
  ghAvailable(): Promise<boolean>

  ptySpawn(req: PtySpawnRequest): Promise<string>
  ptyWrite(id: string, data: string): Promise<void>
  /** by: 이 화면의 표시 — 뒤따르는 pty-resized 에 그대로 실린다 */
  ptyResize(id: string, cols: number, rows: number, by?: string): Promise<void>
  /** 이 PC 의 터미널이 Windows ConPTY 면 그 빌드 번호(아니면 null) */
  ptyWindows(): Promise<WindowsPty | null>
  ptyKill(id: string): Promise<void>
  /** cwd 가 path(또는 하위)인 PTY 를 모두 종료하고 종료 개수를 돌려준다 (worktree 삭제 전) */
  ptyKillByCwd(path: string, host?: string): Promise<number>
  onRemoteResync?(cb: (sameHost: boolean) => void): Unlisten
  onPtyData(cb: (e: PtyDataEvent) => void): Promise<Unlisten>
  /** 패널(key)의 터미널이 이미 떠 있으면 그 터미널(없으면 null) */
  ptyFind(key: string, cursor?: PtyCursor): Promise<PtyFound | null>
  /** 떠 있는 터미널 목록 — 이 화면이 열지 않은 패널의 것도 포함한다 */
  ptyList(): Promise<PtyInfo[]>
  /** 셸이 끝났다 */
  onPtyExit(cb: (id: string) => void): Promise<Unlisten>
  /** 터미널 크기가 바뀌었다(같은 터미널을 보는 다른 화면이 바꾼 경우 포함) */
  onPtyResized(cb: (e: PtyResizedEvent) => void): Promise<Unlisten>
  /** 끊긴 원격 터미널을 기다리지 않고 바로 다시 접속한다(실패한 뒤면 처음부터 다시) */
  ptyReconnect(id: string): Promise<void>
  ptyNetworkRestored(): Promise<number>
  /** 원격 터미널의 연결 상태가 바뀌었다 */
  onPtyLink(cb: (e: PtyLinkEvent) => void): Promise<Unlisten>

  /** 여러 화면(이 PC 의 창·붙은 기기)이 함께 쓰는 상태 — 이 PC 의 파일에 저장된다. origin 은 바꾼 화면 */
  sharedGet(key: string): Promise<SharedValue>
  /** base 는 마지막으로 본 판 번호 — 그 사이 다른 화면이 저장했으면 shared_conflict 로 reject 한다. 새 판 번호를 돌려준다 */
  sharedSet(key: string, value: string, origin: string, base: number): Promise<number>
  onSharedChanged(cb: (e: SharedChangedEvent) => void): Promise<Unlisten>

  /** 원격 접속 설정·기기 등록 — 이 PC 의 창에서만 쓴다 */
  remoteStatus(): Promise<RemoteStatus>
  remoteConfigure(input: RemoteConfigInput): Promise<RemoteStatus>
  /** 기기 등록 코드(6자리, 1회용)를 만든다 */
  remotePairStart(): Promise<{ code: string; expiresInSec: number }>
  remotePairCancel(): Promise<void>
  remoteDeviceRemove(id: string): Promise<RemoteStatus>
  /** 기기가 등록·접속·끊김 */
  onRemoteChanged(cb: () => void): Promise<Unlisten>
  onRemoteRpc(cb: (req: RemoteRpcRequest) => void): Promise<Unlisten>
  /** 다른 PC 등록·삭제 — 그 PC 의 화면에 뜬 6자리 코드로 이 PC 를 기기로 등록한다. 전체 목록을 돌려준다 */
  peersList(): Promise<Peer[]>
  /** 이 PC 의 이름(다른 PC 에 등록되는 이름·충돌 사본에 적는 이름) */
  deviceName(): Promise<string>
  peerAdd(input: PeerInput): Promise<Peer[]>
  peerRemove(id: string): Promise<Peer[]>
  /** 그 PC 의 화면을 별도 창으로 연다(이미 열려 있으면 앞으로). open 이 있으면 그 이슈의 터미널로 간다 */
  peerOpen(id: string, open?: PeerOpen): Promise<void>
  /** 같은 앱 화면을 새 창으로 연다(#105). scope 는 encodeScope 로 인코딩한 범위, title 은 창 제목에 붙일 이름 */
  windowOpen(scope: string | null, title: string | null): Promise<void>
  /** 이 PC 의 에이전트 현황(줄 목록)을 올려 둔다 — 이 PC 를 등록한 다른 PC 가 받아 간다 */
  agentsPublish(rows: unknown[]): Promise<void>
  /** 다른 PC 와의 동기화로 이 PC 서버의 설정·메모가 바뀌었다 — 화면이 다시 읽는다 */
  onSyncApplied(cb: () => void): Promise<Unlisten>
  remoteRpcReply(id: number, ok: boolean, value: unknown): Promise<void>

  /** Tailscale 도우미 — 이 PC 의 창에서만 쓴다. 실행되는 명령은 앱이 정해 둔 것뿐이다 */
  tailscaleStatus(): Promise<TailscaleStatus>
  /** 패키지 관리자로 설치한다(출력은 onTailscaleLog) */
  tailscaleInstall(): Promise<ScriptRunResult>
  tailscaleInstallCancel(): Promise<void>
  /** 로그인을 시작한다. url 은 브라우저로 열 주소(이미 로그인돼 있어 바로 연결되면 null) */
  tailscaleLogin(): Promise<{ url: string | null }>
  /** tailnet 안에서 HTTPS 로 연다/닫는다. enableUrl 은 tailnet 에서 HTTPS 를 먼저 켜야 할 때 그 주소 */
  tailscaleServe(on: boolean): Promise<{ status: TailscaleStatus; enableUrl: string | null }>
  onTailscaleLog(cb: (e: TailscaleLogEvent) => void): Promise<Unlisten>

  scriptRun(req: ScriptRunRequest): Promise<ScriptRunResult>
  scriptCancel(runId: string): Promise<void>
  onScriptLog(cb: (e: ScriptLogEvent) => void): Promise<Unlisten>

  /** 원격 호스트(SSH 프로필) — 이 PC 의 ssh 로 접속한다. 실패는 SshError 로 reject */
  sshHosts(): Promise<SshHostInfo[]>
  /** trustNew: 처음 보는 호스트 키를 known_hosts 에 등록하고 연결한다(사용자가 고른 경우만) */
  sshProbe(host: string, trustNew?: boolean): Promise<SshProbe>
  /** 호스트를 앱에 등록(같은 이름이면 수정)하고 전체 목록을 돌려준다 */
  sshHostSave(host: SshHostInput): Promise<SshHostInfo[]>
  sshHostRemove(alias: string): Promise<SshHostInfo[]>
  /** 원격에서 argv 실행. 원격 명령의 non-zero 는 code 로, ssh 자체의 실패(연결·인증)는 reject */
  sshExec(host: string, argv: string[], opts?: RunOptions & { stdin?: string }): Promise<CmdResult>
  sshScriptRun(host: string, req: ScriptRunRequest): Promise<ScriptRunResult>
  sshScriptCancel(runId: string): Promise<void>

  keychainGet(key: string): Promise<string | null>
  keychainSet(key: string, value: string): Promise<void>
  keychainDelete(key: string): Promise<void>

  homeDir(): Promise<string>
  platform(): Promise<Platform>
  isDirectory(path: string): Promise<boolean>
  pathExists(path: string): Promise<boolean>
  /** 재귀 삭제 — EC-10 "이번 실행이 새로 만든 경로" 정리에만 사용 */
  removeDir(path: string): Promise<void>
  /** src 의 파일을 dst 의 같은 상대 경로로 복사(기존 파일은 유지)하고 복사한 개수를 돌려준다. src 가 없으면 0 */
  copyTree(src: string, dst: string): Promise<number>
  /** src 아래의 상대 경로들(파일·폴더)을 dst 의 같은 위치로 복사 — 새 worktree 에 무시된 파일을 가져올 때 */
  copyPaths(src: string, dst: string, rels: string[], skipNames: string[]): Promise<number>
  /** root 아래 파일의 상대 경로('/' 구분, 정렬). root 가 없으면 [] */
  listFiles(root: string): Promise<string[]>
  /** srcRoot/rel → dstRoot/rel 복사(덮어씀). rel 은 상대 경로만 */
  copyFileInto(srcRoot: string, rel: string, dstRoot: string): Promise<void>
  removeFileIn(root: string, rel: string): Promise<void>
  /** 폴더를 OS 파일 탐색기로 연다(없으면 생성) */
  openDir(path: string): Promise<void>
  openHtmlFile(root: string, rel: string): Promise<void>
  previewLocalFile(path: string, action: 'text' | 'binary' | 'openHtml'): Promise<string>

  /** 파일 탭 — root(worktree) 아래의 상대 경로('/' 구분)만 다룬다. 실패 사유는 file_too_large 같은 코드로 시작한다 */
  listDir(root: string, rel: string): Promise<DirEntry[]>
  readImageFile(root: string, rel: string): Promise<string>
  readTextFile(root: string, rel: string): Promise<TextFile>
  /** expected 가 있으면 읽은 뒤 바뀌지 않았을 때만 저장(file_changed), create 면 새 파일만(file_exists). 새 version 을 돌려준다 */
  writeTextFile(root: string, rel: string, content: string, opts?: { expected?: string; create?: boolean }): Promise<string>
  createDir(root: string, rel: string): Promise<void>
  renamePath(root: string, from: string, to: string): Promise<void>
  removePath(root: string, rel: string): Promise<void>
  cleanupLegacyE2e(root: string): Promise<void>

  /** 이 터미널의 셸 아래에서 도는 프로세스 이름들(원격 세션은 빈 목록) — 에이전트 감지용 */
  ptyProcesses(id: string): Promise<string[]>
  ptyProcessesBatch(ids: string[]): Promise<Record<string, string[]>>
  /**
   * cwd(작업 폴더)에서 도는 Claude Code 의 가장 최근 세션의 하위 에이전트 메타 파일들(없으면 빈 목록).
   * sinceMs 이전에 마지막으로 바뀐 세션은 보지 않는다 — 이전 실행의 기록을 지금 것으로 보이지 않게
   */
  claudeSubagents(cwd: string, sinceMs: number): Promise<SubagentFile[]>
  /** Why: cwd(작업 폴더)에서 도는 Claude Code 의 최신 세션 기록 끝부분(없으면 null, #122) */
  claudeLastReply(cwd: string): Promise<ClaudeReplyTail | null>
  /** Why: TypeSafe Jev 판정(#122) — body 는 요청 JSON, 응답 JSON 원문을 돌려준다. API 키는 Rust 안에서만 읽는다 */
  jevDecide(body: string): Promise<string>
  jevKeyStatus(): Promise<boolean>
  jevKeySet(key: string): Promise<void>
  jevKeyDelete(): Promise<void>
  /** 이 컴퓨터의 AI 별 사용량 — sinceMs(화면의 오늘 자정) 이후의 토큰 수와 Codex 의 한도 사용률 */
  agentUsage(sinceMs: number): Promise<AgentUsage>
  /** OS 알림을 띄운다(권한이 없으면 조용히 넘어간다) */
  notify(title: string, body: string, target?: NotifyTarget): Promise<void>
  /** 사용자가 알림을 눌렀다(target 을 실어 보낸 알림만) */
  onNotifyClick(cb: (target: NotifyTarget) => void): Promise<Unlisten>
  /** 메인 창을 앞으로 가져온다(트레이로 숨겼거나 최소화했어도) */
  appShow(): Promise<void>
  /** opener: 외부 브라우저로 URL 열기 */
  openUrl(url: string): Promise<void>
  /** 이 PC 의 폴더 선택 창. 취소하면 null (원격 호스트의 폴더는 고를 수 없다) */
  pickFolder(defaultPath?: string): Promise<string | null>

  /** 내장 서버 — 앱과 함께 실행되며 설정은 Rust 쪽(server.json·키체인)이 갖는다 */
  serverStatus(): Promise<ServerStatus>
  onServerStatus(cb: (s: ServerStatus) => void): Promise<Unlisten>
  serverSettingsGet(): Promise<ServerSettings>
  /** 저장 후 포트가 바뀌었으면 서버를 다시 시작한다 */
  serverSettingsSave(input: ServerSettingsInput): Promise<ServerSettings>
  serverRestart(): Promise<void>
  serverOpenLogDir(): Promise<void>

  /** 창 닫기 요청(closeAction 이 ask 일 때) */
  onCloseRequested(cb: () => void): Promise<Unlisten>
  /** 닫기 선택 — remember 면 다음부터 묻지 않는다 */
  appClose(action: Exclude<CloseAction, 'ask'>, remember: boolean): Promise<void>

  /** 앱 버전(tauri.conf.json) */
  appVersion(): Promise<string>
  /** 새 버전이 있으면 그 정보, 없으면 null */
  appUpdateCheck(): Promise<UpdateInfo | null>
  /** 확인한 업데이트를 받아 설치하고 다시 시작한다(서버는 먼저 정상 종료). 돌아오면 실패 */
  appUpdateInstall(): Promise<void>
  onUpdateProgress(cb: (p: UpdateProgress) => void): Promise<Unlisten>
}

// Rust command 이름(src-tauri/src/commands/*.rs)과 1:1. 인자 키는 camelCase → Rust snake_case 로 자동 변환된다.
export const TAURI_COMMANDS = {
  gitRun: 'git_run',
  ghRun: 'gh_run',
  ghAvailable: 'gh_available',
  ptySpawn: 'pty_spawn',
  ptyWrite: 'pty_write',
  ptyResize: 'pty_resize',
  ptyWindows: 'pty_windows',
  ptyKill: 'pty_kill',
  ptyKillByCwd: 'pty_kill_by_cwd',
  ptyReconnect: 'pty_reconnect',
  ptyNetworkRestored: 'pty_network_restored',
  ptyProcesses: 'pty_processes',
  ptyProcessesBatch: 'pty_processes_batch',
  claudeSubagents: 'claude_subagents',
  claudeLastReply: 'claude_last_reply',
  jevDecide: 'jev_decide',
  jevKeyStatus: 'jev_key_status',
  jevKeySet: 'jev_key_set',
  jevKeyDelete: 'jev_key_delete',
  agentUsage: 'agent_usage',
  scriptRun: 'script_run',
  scriptCancel: 'script_cancel',
  sshHosts: 'ssh_hosts',
  sshProbe: 'ssh_probe',
  sshHostSave: 'ssh_host_save',
  sshHostRemove: 'ssh_host_remove',
  sshExec: 'ssh_exec',
  sshScriptRun: 'ssh_script_run',
  sshScriptCancel: 'ssh_script_cancel',
  keychainGet: 'keychain_get',
  keychainSet: 'keychain_set',
  keychainDelete: 'keychain_delete',
  homeDir: 'home_dir',
  platform: 'os_platform',
  isDirectory: 'is_directory',
  pathExists: 'path_exists',
  removeDir: 'remove_dir',
  copyTree: 'copy_tree',
  copyPaths: 'copy_paths',
  listFiles: 'list_files',
  copyFileInto: 'copy_file_into',
  removeFileIn: 'remove_file_in',
  openDir: 'open_dir',
  openHtmlFile: 'open_html_file',
  previewLocalFile: 'preview_local_file',
  listDir: 'fs_list_dir',
  readImageFile: 'fs_read_image',
  readTextFile: 'fs_read_text',
  writeTextFile: 'fs_write_text',
  createDir: 'fs_create_dir',
  renamePath: 'fs_rename',
  removePath: 'fs_remove',
  cleanupLegacyE2e: 'cleanup_legacy_e2e',
  serverStatus: 'server_status',
  serverSettingsGet: 'server_settings_get',
  serverSettingsSave: 'server_settings_save',
  serverRestart: 'server_restart',
  serverOpenLogDir: 'server_open_log_dir',
  appClose: 'app_close',
  appShow: 'app_show',
  appUpdateCheck: 'app_update_check',
  appUpdateInstall: 'app_update_install',
  ptyFind: 'pty_find',
  ptyList: 'pty_list',
  sharedGet: 'shared_get',
  sharedSet: 'shared_set',
  remoteStatus: 'remote_status',
  remoteConfigure: 'remote_configure',
  remotePairStart: 'remote_pair_start',
  remotePairCancel: 'remote_pair_cancel',
  remoteDeviceRemove: 'remote_device_remove',
  remoteRpcReply: 'remote_rpc_reply',
  peersList: 'peers_list',
  deviceName: 'device_name',
  peerAdd: 'peer_add',
  peerRemove: 'peer_remove',
  peerOpen: 'peer_open',
  windowOpen: 'window_open',
  tailscaleStatus: 'tailscale_status',
  tailscaleInstall: 'tailscale_install',
  tailscaleInstallCancel: 'tailscale_install_cancel',
  tailscaleLogin: 'tailscale_login',
  tailscaleServe: 'tailscale_serve',
  agentsPublish: 'agents_publish',
} as const

export const TAURI_EVENTS = {
  ptyData: 'pty-data',
  ptyExit: 'pty-exit',
  ptyResized: 'pty-resized',
  ptyLink: 'pty-link',
  scriptLog: 'script-log',
  serverStatus: 'server-status',
  closeRequested: 'close-requested',
  updateProgress: 'update-progress',
  sharedChanged: 'shared-changed',
  remoteChanged: 'remote-changed',
  remoteRpc: 'remote-rpc',
  tailscaleLog: 'tailscale-log',
  agentsChanged: 'agents-changed',
  syncApplied: 'sync-applied',
} as const

/** @tauri-apps/api invoke 기반 실제 구현 */
export function createTauriApi(): TauriApi {
  // 플러그인·core 모듈은 Tauri 런타임에서만 의미가 있으므로 지연 import 한다(웹 mock 번들 분리)
  const core = () => import('@tauri-apps/api/core')
  const event = () => import('@tauri-apps/api/event')
  const call = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => (await core()).invoke<T>(cmd, args)
  const C = TAURI_COMMANDS

  return {
    runtime: 'native',
    gitRun: (args, opts) => call(C.gitRun, { args, cwd: opts?.cwd ?? null, env: opts?.env ?? null }),
    ghRun: (args, opts) => call(C.ghRun, { args, cwd: opts?.cwd ?? null, env: opts?.env ?? null, stdin: opts?.stdin ?? null }),
    ghAvailable: () => call(C.ghAvailable),

    ptySpawn: (req) => call(C.ptySpawn, { cwd: req.cwd, cols: req.cols, rows: req.rows, remote: req.remote ?? null, key: req.key ?? null }),
    ptyFind: (key) => call(C.ptyFind, { key }),
    ptyList: () => call(C.ptyList),
    onPtyExit: async (cb) => (await event()).listen<string>(TAURI_EVENTS.ptyExit, (e) => cb(e.payload)),
    onPtyResized: async (cb) => (await event()).listen<PtyResizedEvent>(TAURI_EVENTS.ptyResized, (e) => cb(e.payload)),
    ptyReconnect: (id) => call(C.ptyReconnect, { id }),
    ptyNetworkRestored: () => call(C.ptyNetworkRestored),
    onPtyLink: async (cb) => (await event()).listen<PtyLinkEvent>(TAURI_EVENTS.ptyLink, (e) => cb(e.payload)),
    sharedGet: (key) => call(C.sharedGet, { key }),
    sharedSet: (key, value, origin, base) => call(C.sharedSet, { key, value, origin, base }),
    onSharedChanged: async (cb) => (await event()).listen<SharedChangedEvent>(TAURI_EVENTS.sharedChanged, (e) => cb(e.payload)),
    remoteStatus: () => call(C.remoteStatus),
    remoteConfigure: (input) => call(C.remoteConfigure, { input }),
    remotePairStart: () => call(C.remotePairStart),
    remotePairCancel: () => call(C.remotePairCancel),
    remoteDeviceRemove: (id) => call(C.remoteDeviceRemove, { id }),
    onRemoteChanged: async (cb) => (await event()).listen(TAURI_EVENTS.remoteChanged, () => cb()),
    onRemoteRpc: async (cb) => (await event()).listen<RemoteRpcRequest>(TAURI_EVENTS.remoteRpc, (e) => cb(e.payload)),
    remoteRpcReply: (id, ok, value) => call(C.remoteRpcReply, { id, ok, value: value ?? null }),
    peersList: () => call(C.peersList),
    deviceName: () => call(C.deviceName),
    peerAdd: (input) => call(C.peerAdd, { input }),
    peerRemove: (id) => call(C.peerRemove, { id }),
    peerOpen: (id, open) => call(C.peerOpen, { id, open: open ?? null }),
    windowOpen: (scope, title) => call(C.windowOpen, { scope, title }),
    tailscaleStatus: () => call(C.tailscaleStatus),
    tailscaleInstall: () => call(C.tailscaleInstall),
    tailscaleInstallCancel: () => call(C.tailscaleInstallCancel),
    tailscaleLogin: () => call(C.tailscaleLogin),
    tailscaleServe: (on) => call(C.tailscaleServe, { on }),
    onTailscaleLog: async (cb) => (await event()).listen<TailscaleLogEvent>(TAURI_EVENTS.tailscaleLog, (e) => cb(e.payload)),
    agentsPublish: (rows) => call(C.agentsPublish, { rows }),
    onSyncApplied: async (cb) => (await event()).listen(TAURI_EVENTS.syncApplied, () => cb()),
    ptyWrite: (id, data) => call(C.ptyWrite, { id, data }),
    ptyResize: (id, cols, rows, by) => call(C.ptyResize, { id, cols, rows, by: by ?? null }),
    ptyWindows: () => call(C.ptyWindows),
    ptyKill: (id) => call(C.ptyKill, { id }),
    ptyKillByCwd: (path, host) => call(C.ptyKillByCwd, { path, host: host ?? null }),
    onPtyData: async (cb) => (await event()).listen<PtyDataEvent>(TAURI_EVENTS.ptyData, (e) => cb(e.payload)),

    scriptRun: (req) => call(C.scriptRun, { runId: req.runId, cwd: req.cwd, script: req.script, env: req.env }),
    scriptCancel: (runId) => call(C.scriptCancel, { runId }),
    onScriptLog: async (cb) => (await event()).listen<ScriptLogEvent>(TAURI_EVENTS.scriptLog, (e) => cb(e.payload)),

    sshHosts: () => call(C.sshHosts),
    sshProbe: (host, trustNew) => call(C.sshProbe, { host, trustNew: trustNew ?? false }),
    sshHostSave: (host) => call(C.sshHostSave, { host }),
    sshHostRemove: (alias) => call(C.sshHostRemove, { alias }),
    sshExec: (host, argv, opts) => call(C.sshExec, { host, argv, cwd: opts?.cwd ?? null, env: opts?.env ?? null, stdin: opts?.stdin ?? null }),
    sshScriptRun: (host, req) => call(C.sshScriptRun, { host, runId: req.runId, cwd: req.cwd, script: req.script, env: req.env }),
    sshScriptCancel: (runId) => call(C.sshScriptCancel, { runId }),

    keychainGet: (key) => call(C.keychainGet, { key }),
    keychainSet: (key, value) => call(C.keychainSet, { key, value }),
    keychainDelete: (key) => call(C.keychainDelete, { key }),

    homeDir: () => call(C.homeDir),
    platform: () => call(C.platform),
    isDirectory: (path) => call(C.isDirectory, { path }),
    pathExists: (path) => call(C.pathExists, { path }),
    removeDir: (path) => call(C.removeDir, { path }),
    copyTree: (src, dst) => call(C.copyTree, { src, dst }),
    copyPaths: (src, dst, rels, skipNames) => call(C.copyPaths, { src, dst, rels, skipNames }),
    listFiles: (root) => call(C.listFiles, { root }),
    copyFileInto: (srcRoot, rel, dstRoot) => call(C.copyFileInto, { srcRoot, rel, dstRoot }),
    removeFileIn: (root, rel) => call(C.removeFileIn, { root, rel }),
    openDir: (path) => call(C.openDir, { path }),
    openHtmlFile: (root, rel) => call(C.openHtmlFile, { root, rel }),
    previewLocalFile: (path, action) => call(C.previewLocalFile, { path, action }),
    listDir: (root, rel) => call(C.listDir, { root, rel }),
    readImageFile: (root, rel) => call(C.readImageFile, { root, rel }),
    readTextFile: (root, rel) => call(C.readTextFile, { root, rel }),
    writeTextFile: (root, rel, content, opts) => call(C.writeTextFile, { root, rel, content, expected: opts?.expected ?? null, create: opts?.create ?? false }),
    createDir: (root, rel) => call(C.createDir, { root, rel }),
    renamePath: (root, from, to) => call(C.renamePath, { root, from, to }),
    removePath: (root, rel) => call(C.removePath, { root, rel }),
    cleanupLegacyE2e: (root) => call(C.cleanupLegacyE2e, { root }),

    ptyProcesses: (id) => call(C.ptyProcesses, { id }),
    ptyProcessesBatch: (ids) => call(C.ptyProcessesBatch, { ids }),
    claudeSubagents: (cwd, sinceMs) => call(C.claudeSubagents, { cwd, sinceMs: Math.max(0, Math.floor(sinceMs)) }),
    claudeLastReply: (cwd) => call(C.claudeLastReply, { cwd }),
    jevDecide: (body) => call(C.jevDecide, { body }),
    jevKeyStatus: () => call(C.jevKeyStatus),
    jevKeySet: (key) => call(C.jevKeySet, { key }),
    jevKeyDelete: () => call(C.jevKeyDelete),
    agentUsage: (sinceMs) => call(C.agentUsage, { sinceMs: Math.max(0, Math.floor(sinceMs)) }),
    notify: async (title, body, target) => {
      // 모든 창이 에이전트 상태를 추적한다 — OS 알림은 주 창만 띄워 한 번만 뜨게 한다(#105)
      if (!isPrimaryWindow()) return
      const n = await import('@tauri-apps/plugin-notification')
      let granted = await n.isPermissionGranted()
      if (!granted) granted = (await n.requestPermission()) === 'granted'
      // target 은 extra 에 실어 둔다 — 눌렀을 때 플러그인이 그대로 돌려준다
      if (granted) n.sendNotification({ title, body, ...(target ? { extra: target } : {}) })
    },
    // 플러그인은 듣는 쪽이 있을 때 띄운 알림의 클릭만 알려 준다 — 앱이 뜰 때 한 번 등록해 둔다
    onNotifyClick: async (cb) => {
      const n = await import('@tauri-apps/plugin-notification')
      const listener = await n.onAction((e) => {
        // tap = 알림 자체를 누름(버튼은 쓰지 않는다)
        const target = e.actionId === 'tap' ? parseNotifyTarget(e.notification?.extra) : null
        if (target) cb(target)
      })
      return () => void listener.unregister()
    },
    appShow: () => call(C.appShow),
    openUrl: async (url) => (await import('@tauri-apps/plugin-opener')).openUrl(url),
    pickFolder: async (defaultPath) => {
      const picked = await (await import('@tauri-apps/plugin-dialog')).open({ directory: true, multiple: false, ...(defaultPath ? { defaultPath } : {}) })
      return typeof picked === 'string' ? picked : null
    },
    serverStatus: () => call(C.serverStatus),
    onServerStatus: async (cb) => (await event()).listen<ServerStatus>(TAURI_EVENTS.serverStatus, (e) => cb(e.payload)),
    serverSettingsGet: () => call(C.serverSettingsGet),
    serverSettingsSave: (input) => call(C.serverSettingsSave, { input }),
    serverRestart: () => call(C.serverRestart),
    serverOpenLogDir: () => call(C.serverOpenLogDir),
    onCloseRequested: async (cb) => (await event()).listen(TAURI_EVENTS.closeRequested, () => cb()),
    appClose: (action, remember) => call(C.appClose, { action, remember }),

    appVersion: async () => (await import('@tauri-apps/api/app')).getVersion(),
    appUpdateCheck: () => call(C.appUpdateCheck),
    appUpdateInstall: () => call(C.appUpdateInstall),
    onUpdateProgress: async (cb) => (await event()).listen<UpdateProgress>(TAURI_EVENTS.updateProgress, (e) => cb(e.payload)),
  }
}

function hasTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

let instance: TauriApi | null = null

/**
 * 어디서 도는가: Tauri 창이면 native. 아니면 개발 서버·테스트(vite dev, vitest)는 mock,
 * 빌드한 화면을 일반 브라우저로 연 것(호스트가 내준 웹 화면)은 remote.
 */
export function runtimeKind(): RuntimeKind {
  if (import.meta.env.VITE_TAURI_MOCK === '1') return 'mock'
  // 호스트(다른 PC·이 PC 의 원격 접속 서버)가 내준 화면에는 표시가 있다(src-tauri/src/remote.rs). 다른 PC 의 minmo 앱이
  // 이 화면을 자기 창으로 열면 그 창에도 Tauri 런타임이 있으므로, 런타임 유무보다 이 표시를 먼저 본다
  if (typeof document !== 'undefined' && document.querySelector('meta[name="minmo-runtime"][content="remote"]')) return 'remote'
  if (hasTauriRuntime()) return 'native'
  return import.meta.env.PROD ? 'remote' : 'mock'
}

/** 원격 화면은 호스트에 붙은 뒤(features/remote/RemoteGate) 그 연결로 만든 구현을 여기에 꽂는다 */
export function setTauri(api: TauriApi) {
  instance = api
}

/** Tauri 창이 아니면 tauri.mock.ts 의 인메모리 가짜(또는 setTauri 로 꽂은 원격 구현)를 돌려준다 */
export function getTauri(): TauriApi {
  if (instance) return instance
  instance = runtimeKind() === 'native' ? createTauriApi() : createTauriMock()
  return instance
}
