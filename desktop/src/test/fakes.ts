// 테스트 전용 fake (TauriApi · ApiClient · GitHubClient). 모든 메서드는 vi.fn 이라 호출 검사가 가능하다.
import { vi } from 'vitest'
import type { Mock } from 'vitest'

import { ApiError } from '@minmo/api-client'
import type { ApiClient, ApiErrorCode, Notes } from '@minmo/api-client'

import type { GitHubClient } from '@minmo/core'
import type { PtyLinkEvent, ServerSettings, ServerStatus, TailscaleStatus, TauriApi, UpdateProgress } from '../lib/tauri'
import { ok } from '../lib/tauri.mock'

export type Mocked<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : T[K] }

export { fail, ok } from '../lib/tauri.mock'

/** base 를 overrides 로 덮고 모든 메서드를 vi.fn 으로 감싼다 */
function mockAll<T extends object>(base: T, overrides: Partial<T>): Mocked<T> {
  const merged = { ...base, ...overrides }
  return Object.fromEntries(Object.entries(merged).map(([k, fn]) => [k, typeof fn === 'function' ? vi.fn(fn as (...a: unknown[]) => unknown) : fn])) as unknown as Mocked<T>
}

export function createFakeTauri(overrides: Partial<TauriApi> = {}) {
  const keychain = new Map<string, string>()
  const serverListeners = new Set<(s: ServerStatus) => void>()
  const closeListeners = new Set<() => void>()
  const progressListeners = new Set<(p: UpdateProgress) => void>()
  const linkListeners = new Set<(e: PtyLinkEvent) => void>()
  const base: TauriApi = {
    runtime: 'mock',
    gitRun: async () => ok(),
    ghRun: async () => ok(),
    ghAvailable: async () => false,
    ptySpawn: async () => 'pty-1',
    ptyWrite: async () => {},
    ptyResize: async () => {},
    ptyWindows: async () => null,
    ptyKill: async () => {},
    ptyKillByCwd: async () => 0,
    ptyFind: async () => null,
    ptyList: async () => [],
    onPtyExit: async () => () => {},
    onPtyResized: async () => () => {},
    ptyReconnect: async () => {},
    ptyNetworkRestored: async () => 0,
    onPtyLink: async (cb) => {
      linkListeners.add(cb)
      return () => {
        linkListeners.delete(cb)
      }
    },
    sharedGet: async () => ({ value: null, rev: 0 }),
    sharedSet: async (_key, _value, _origin, base) => base + 1,
    onSharedChanged: async () => () => {},
    remoteStatus: async () => ({ enabled: false, lan: false, port: 8790, addresses: [], devices: [], error: null }),
    remoteConfigure: async () => ({ enabled: false, lan: false, port: 8790, addresses: [], devices: [], error: null }),
    remotePairStart: async () => ({ code: '123456', expiresInSec: 120 }),
    remotePairCancel: async () => {},
    remoteDeviceRemove: async () => ({ enabled: false, lan: false, port: 8790, addresses: [], devices: [], error: null }),
    onRemoteChanged: async () => () => {},
    onRemoteRpc: async () => () => {},
    remoteRpcReply: async () => {},
    peersList: async () => [],
    deviceName: async () => 'test-pc (minmo)',
    peerAdd: async () => [],
    peerRemove: async () => [],
    agentsPublish: async () => {},
    onSyncApplied: async () => () => {},
    peerOpen: async () => {},
    windowOpen: async () => {},
    tailscaleStatus: async () => TAILSCALE_MISSING,
    tailscaleInstall: async () => ({ exitCode: 0, cancelled: false }),
    tailscaleInstallCancel: async () => {},
    tailscaleLogin: async () => ({ url: null }),
    tailscaleServe: async () => ({ status: TAILSCALE_MISSING, enableUrl: null }),
    onTailscaleLog: async () => () => {},
    sshHosts: async () => [],
    sshHostSave: async () => [],
    sshHostRemove: async () => [],
    sshProbe: async () => ({ platform: 'linux', home: '/home/r', git: 'git version 2.43.0', tmux: true }),
    sshExec: async () => ok(),
    sshScriptRun: async () => ({ exitCode: 0, cancelled: false }),
    sshScriptCancel: async () => {},
    onPtyData: async () => () => {},
    scriptRun: async () => ({ exitCode: 0, cancelled: false }),
    scriptCancel: async () => {},
    onScriptLog: async () => () => {},
    keychainGet: async (k) => keychain.get(k) ?? null,
    keychainSet: async (k, v) => {
      keychain.set(k, v)
    },
    keychainDelete: async (k) => {
      keychain.delete(k)
    },
    homeDir: async () => '/home/u',
    platform: async () => 'linux',
    isDirectory: async () => false,
    readImageFile: async () => '',
    pathExists: async () => false,
    removeDir: async () => {},
    copyTree: async () => 0,
    copyPaths: async () => 0,
    listFiles: async () => [],
    copyFileInto: async () => {},
    removeFileIn: async () => {},
    openDir: async () => {},
    openHtmlFile: async () => {},
    previewLocalFile: async () => '',
    listDir: async () => [],
    readTextFile: async () => ({ content: '', version: 'v0' }),
    writeTextFile: async () => 'v1',
    createDir: async () => {},
    renamePath: async () => {},
    removePath: async () => {},
    cleanupLegacyE2e: async () => {},
    ptyProcesses: async () => [],
    ptyProcessesBatch: async (ids) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, (await overrides.ptyProcesses?.(id)) ?? []]))),
    claudeSubagents: async () => [],
    claudeLastReply: async () => null,
    jevDecide: async () => '',
    jevKeyStatus: async () => false,
    jevKeySet: async () => {},
    jevKeyDelete: async () => {},
    agentUsage: async () => ({ claude: null, codex: null, gemini: null }),
    notify: async () => {},
    onNotifyClick: async () => () => {},
    appShow: async () => {},
    openUrl: async () => {},
    pickFolder: async () => null,
    serverStatus: async () => ({ state: 'running', port: 8787, message: null }),
    onServerStatus: async (cb) => {
      serverListeners.add(cb)
      return () => {
        serverListeners.delete(cb)
      }
    },
    serverSettingsGet: async () => SERVER_SETTINGS,
    serverSettingsSave: async () => SERVER_SETTINGS,
    serverRestart: async () => {},
    serverOpenLogDir: async () => {},
    onCloseRequested: async (cb) => {
      closeListeners.add(cb)
      return () => {
        closeListeners.delete(cb)
      }
    },
    appClose: async () => {},
    appVersion: async () => '0.4.0',
    appUpdateCheck: async () => null,
    appUpdateInstall: async () => {},
    onUpdateProgress: async (cb) => {
      progressListeners.add(cb)
      return () => {
        progressListeners.delete(cb)
      }
    },
  }
  const tauri = mockAll(base, overrides)
  return {
    tauri,
    keychain,
    emitServerStatus(s: ServerStatus) {
      for (const l of [...serverListeners]) l(s)
    },
    emitCloseRequested() {
      for (const l of [...closeListeners]) l()
    },
    emitUpdateProgress(p: UpdateProgress) {
      for (const l of [...progressListeners]) l(p)
    },
    /** 원격 터미널의 연결 상태 이벤트(pty-link)를 Rust 가 낸 것처럼 넣는다 — onPtyLink 를 덮어쓰지 않았을 때만 닿는다 */
    emitPtyLink(e: PtyLinkEvent) {
      for (const l of [...linkListeners]) l(e)
    },
  }
}

export const TAILSCALE_MISSING: TailscaleStatus = {
  state: 'missing',
  name: null,
  ips: [],
  httpsUrl: null,
  httpsConflict: false,
  install: { command: 'winget install --id Tailscale.Tailscale -e', auto: true, downloadUrl: 'https://tailscale.com/download' },
  installing: false,
  error: null,
}

export const SERVER_SETTINGS: ServerSettings = {
  port: 8787,
  closeAction: 'ask',
  warning: null,
}

const unexpected = (name: string) => async () => {
  throw new Error(`unexpected api call: ${name}`)
}

export function createFakeApi(overrides: Partial<ApiClient> = {}): Mocked<ApiClient> {
  const base: ApiClient = {
    healthz: unexpected('healthz'),
    startDeviceLogin: unexpected('startDeviceLogin'),
    pollDeviceLogin: unexpected('pollDeviceLogin'),
    me: unexpected('me'),
    getGithubToken: unexpected('getGithubToken'),
    logout: unexpected('logout'),
    getSettings: unexpected('getSettings'),
    putSettings: unexpected('putSettings'),
    getEffective: unexpected('getEffective'),
    getNotes: unexpected('getNotes'),
    putNotes: unexpected('putNotes'),
    // 트리는 항상 보일 저장소를 조회하므로 기본은 "선택 없음 = 전체 표시"
    getVisibleRepos: async () => ({ repos: null, updatedAt: null }),
    putVisibleRepos: unexpected('putVisibleRepos'),
    issueCliCode: unexpected('issueCliCode'),
    syncExport: unexpected('syncExport'),
    syncImport: unexpected('syncImport'),
    adoptDeviceSettings: unexpected('adoptDeviceSettings'),
    exchangeCliCode: unexpected('exchangeCliCode'),
    listSessions: unexpected('listSessions'),
    revokeSession: unexpected('revokeSession'),
  }
  return mockAll(base, overrides)
}

export function createFakeGitHub(overrides: Partial<GitHubClient> = {}): Mocked<GitHubClient> {
  const base: GitHubClient = {
    source: async () => 'gh',
    listOwners: async () => [],
    listRepos: async () => [],
    listIssues: async () => [],
    searchIssues: async () => [],
    listRecentIssues: async () => [],
    latestNumber: async () => 0,
    defaultBranch: async () => 'main',
    getRepo: async (owner, name) => ({ owner, name, defaultBranch: 'main' }),
    getIssue: async (_o, _r, number) => ({ number, title: `issue ${number}`, state: 'open', htmlUrl: '', assignees: [], body: '' }),
    openPrForBranch: async () => null,
    createPr: async () => ({ number: 1, url: 'https://github.com/o/r/pull/1' }),
    createRepo: async (input) => ({ owner: input.org ?? 'me', name: input.name, defaultBranch: 'main' }),
    createIssue: async (_o, _r, title) => ({ number: 1, title, state: 'open', htmlUrl: '', assignees: [] }),
    updateIssue: async (_o, _r, number, input) => ({ number, title: input.title ?? `issue ${number}`, state: 'open', htmlUrl: '', assignees: [] }),
    closeIssue: async (_o, _r, number) => ({ number, title: `issue ${number}`, state: 'closed', htmlUrl: '', assignees: [] }),
    assignIssue: async (_o, _r, number, login) => ({ number, title: `issue ${number}`, state: 'open', htmlUrl: '', assignees: [login] }),
    unassignIssue: async (_o, _r, number) => ({ number, title: `issue ${number}`, state: 'open', htmlUrl: '', assignees: [] }),
  }
  return mockAll(base, overrides)
}

export const apiError = (status: number, code: ApiErrorCode, extra: { field?: string; current?: Notes } = {}) =>
  new ApiError({ status, code, ...extra })

/** 수동 resolve 가능한 promise */
export function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 대기 중인 microtask/타이머 0 을 비운다 */
export const flush = async (times = 5) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0))
}
