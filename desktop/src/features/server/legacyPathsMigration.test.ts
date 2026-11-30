import { describe, expect, it, vi } from 'vitest'

import type { ServerSettings } from '../../lib/tauri'
import { adoptKey, migrateLegacyPaths } from './legacyPathsMigration'

const PC = '11111111-1111-4111-8111-111111111111'
const KEY = adoptKey('u1', 'http://127.0.0.1:8787')

function setup(settings: Partial<ServerSettings>, adopt: () => Promise<{ copied: number }> = async () => ({ copied: 2 })) {
  const view: ServerSettings = { port: 8787, closeAction: 'ask', sharePaths: false, pcId: PC, legacyPaths: true, pathsAdoptedFor: [], warning: null, ...settings }
  return {
    tauri: { serverSettingsGet: vi.fn(async () => view), serverSettingsSave: vi.fn(async () => view) },
    api: { adoptDeviceSettings: vi.fn(adopt) },
    queryClient: { invalidateQueries: vi.fn(async () => {}) },
  }
}

describe('migrateLegacyPaths', () => {
  it('이 버전 전에 만든 설정 파일이면 이 계정·서버의 값을 이 PC 로 옮기고 기록한다', async () => {
    const ops = setup({})
    expect(await migrateLegacyPaths(ops, KEY)).toBe('adopted')
    expect(ops.api.adoptDeviceSettings).toHaveBeenCalledTimes(1)
    expect(ops.tauri.serverSettingsSave).toHaveBeenCalledWith({ pathsAdoptedKey: KEY })
    expect(ops.queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['settings'] })
  })

  it('다른 계정이나 다른 서버로 옮긴 기록은 이 계정·서버를 건너뛰게 하지 않는다', async () => {
    const ops = setup({ pathsAdoptedFor: [adoptKey('u2', 'http://127.0.0.1:8787'), adoptKey('u1', 'https://hosted.example')] })
    expect(await migrateLegacyPaths(ops, KEY)).toBe('adopted')
  })

  it('이미 옮겼으면 다시 부르지 않는다', async () => {
    const ops = setup({ pathsAdoptedFor: [KEY] })
    expect(await migrateLegacyPaths(ops, KEY)).toBe('skipped')
    expect(ops.api.adoptDeviceSettings).not.toHaveBeenCalled()
  })

  it('새로 설치했으면(legacyPaths false) 옮기지 않는다 — 함께 쓰는 지금 값에서 시작한다', async () => {
    const ops = setup({ legacyPaths: false })
    expect(await migrateLegacyPaths(ops, KEY)).toBe('skipped')
    expect(ops.api.adoptDeviceSettings).not.toHaveBeenCalled()
  })

  it('경로를 다른 PC 와 함께 쓰면(pcId 없음) 옮기지 않는다', async () => {
    const ops = setup({ sharePaths: true, pcId: null })
    expect(await migrateLegacyPaths(ops, KEY)).toBe('skipped')
    expect(ops.api.adoptDeviceSettings).not.toHaveBeenCalled()
    expect(ops.tauri.serverSettingsSave).not.toHaveBeenCalled()
  })

  it('서버가 실패하면 기록하지 않는다 — 다시 시도할 수 있다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ops = setup({}, async () => {
      throw new Error('404')
    })
    expect(await migrateLegacyPaths(ops, KEY)).toBe('failed')
    expect(ops.tauri.serverSettingsSave).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
