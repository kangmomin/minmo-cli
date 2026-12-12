// 지운 기능(E2E 큐, #92)이 작업 폴더에 남긴 .minmo/e2e 정리 (#111 CT-05)
import { act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CORE_ID } from '../../lib/defaultWorkspace'
import type { SshProbe } from '../../lib/tauri'
import { useHostsStore } from '../../store/hosts'
import { useSetupStore } from '../../store/setup'
import { createFakeTauri, ok } from '../../test/fakes'
import { makeDeps, renderHookWithDeps } from '../../test/render'
import { cleanupLegacyE2e, resetLegacyE2eCleanup, useLegacyE2eCleanup } from './legacyE2eCleanup'

const PATH = '/w/o-r-1'
// 일반 파일·링크·비어 있지 않은 부모의 보존은 fs.rs와 sshHost.test.ts에서 실제 호스트 구현으로 검증한다.
describe('cleanupLegacyE2e', () => {
  it('전용 정리 작업만 요청한다. 실패하더라도 일반 삭제로 대체하지 않는다', async () => {
    const ops = { cleanupLegacyE2e: vi.fn().mockRejectedValue(new Error('permission denied')), removePath: vi.fn() }
    await expect(cleanupLegacyE2e(ops, PATH)).resolves.toBeUndefined()
    expect(ops.cleanupLegacyE2e).toHaveBeenCalledWith(PATH)
    expect(ops.removePath).not.toHaveBeenCalled()
  })
})

describe('useLegacyE2eCleanup', () => {
  const PROBE: SshProbe = { platform: 'linux', home: '/home/dev', git: 'git version 2.43.0', tmux: false }
  const LOCAL = 'o/r#1'
  const LOCAL2 = 'o/r#2'
  const REMOTE = 'ssh:dev|o/r#3'
  const ready = (id: string, path: string) => act(() => useSetupStore.getState().setOpen(id, { phase: 'ready', path, branch: 'b', pathChanged: false }))

  beforeEach(() => {
    resetLegacyE2eCleanup()
    useSetupStore.setState({ open: {}, logs: {} })
    useHostsStore.setState({ probes: {} })
  })

  function setup() {
    const { tauri } = createFakeTauri({ sshExec: vi.fn(async () => ok('')) })
    renderHookWithDeps(() => useLegacyE2eCleanup(), makeDeps({ tauri }))
    return tauri
  }

  it('작업 폴더가 열리면 한 번 정리하고, 같은 폴더를 다시 열어도 다시 하지 않는다', async () => {
    const tauri = setup()
    ready(LOCAL, '/w/1')
    await vi.waitFor(() => expect(tauri.cleanupLegacyE2e).toHaveBeenCalledWith('/w/1'))
    const before = vi.mocked(tauri.cleanupLegacyE2e).mock.calls.length
    act(() => useSetupStore.getState().setOpen(LOCAL, { phase: 'opening' }))
    ready(LOCAL, '/w/1')
    // 다른 이슈가 열리면 그 폴더만 정리한다
    ready(LOCAL2, '/w/2')
    await vi.waitFor(() => expect(tauri.cleanupLegacyE2e).toHaveBeenCalledWith('/w/2'))
    const paths = vi
      .mocked(tauri.cleanupLegacyE2e)
      .mock.calls.slice(before)
      .map((c) => c[0])
    expect(paths.every((p) => p === '/w/2')).toBe(true)
  })

  it('준비 로그만 늘어나면 다시 훑지 않는다', async () => {
    const tauri = setup()
    ready(LOCAL, '/w/1')
    await vi.waitFor(() => expect(tauri.cleanupLegacyE2e).toHaveBeenCalledWith('/w/1'))
    const listed = vi.mocked(tauri.cleanupLegacyE2e).mock.calls.length
    act(() => useSetupStore.getState().appendLog({ issueId: LOCAL, step: 'script', status: 'start' }))
    await act(async () => {})
    expect(vi.mocked(tauri.cleanupLegacyE2e).mock.calls.length).toBe(listed)
  })

  it('원격 이슈인데 연결 정보가 없으면 이 PC 에서 지우지 않고, 연결되면 원격에서 정리한다', async () => {
    const tauri = setup()
    ready(REMOTE, '/home/dev/w/3')
    await act(async () => {})
    expect(tauri.cleanupLegacyE2e).not.toHaveBeenCalled()
    act(() => useHostsStore.getState().setProbe('dev', PROBE))
    // 원격 ops 는 ssh 로 스크립트를 돌린다 — 그 호스트·작업 폴더로 부른다
    await vi.waitFor(() => expect(tauri.sshExec).toHaveBeenCalled())
    const call = vi.mocked(tauri.sshExec).mock.calls[0]
    expect(call[0]).toBe('dev')
    expect(call[1]).toContain('/home/dev/w/3')
    expect(tauri.cleanupLegacyE2e).not.toHaveBeenCalled()
  })

  // #120 EC-13 — 기본의 작업 폴더는 그 호스트의 홈이다. 홈의 ~/.minmo 는 지운 기능의 결과 폴더가 아니다
  it('EC-13 기본(작업 폴더 = 홈)은 정리하지 않는다 — 다른 이슈의 작업 폴더는 그대로 정리한다', async () => {
    const tauri = setup()
    ready(DEFAULT_CORE_ID, '/home/u')
    ready(LOCAL, '/w/1')
    await vi.waitFor(() => expect(tauri.cleanupLegacyE2e).toHaveBeenCalledWith('/w/1'))
    await act(async () => {})
    expect(vi.mocked(tauri.listDir).mock.calls.map((c) => c[0])).not.toContain('/home/u')
    expect(tauri.cleanupLegacyE2e).not.toHaveBeenCalledWith('/home/u')
  })

  it('정리가 실패해도 오류가 밖으로 나오지 않는다', async () => {
    const { tauri } = createFakeTauri({ cleanupLegacyE2e: vi.fn(async () => Promise.reject(new Error('boom'))) })
    renderHookWithDeps(() => useLegacyE2eCleanup(), makeDeps({ tauri }))
    ready(LOCAL, '/w/1')
    await vi.waitFor(() => expect(tauri.cleanupLegacyE2e).toHaveBeenCalled())
    expect(tauri.removePath).not.toHaveBeenCalled()
  })
})
