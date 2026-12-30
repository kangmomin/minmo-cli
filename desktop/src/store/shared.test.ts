// 함께 쓰는 상태 — 지운 기능(E2E 큐, #92)의 공유 키 `e2e` 는 더 이상 읽거나 쓰지 않는다(#111 CT-03)
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createFakeTauri } from '../test/fakes'
import { fileDrafts } from '../features/files/fileDrafts'
import { useReposStore } from './repos'
import { useSessionStore } from './session'
import { useSetupStore } from './setup'
import { applySharedRepos, bindSharedStores } from './shared'
import { useUiStore } from './ui'

let stop: (() => void) | null = null

afterEach(() => {
  stop?.()
  stop = null
})

describe('다른 창에서 세션을 닫을 때', () => {
  const key = 'original-123456789abc'
  const id = `org/app#${key}`
  function setup() {
    const { tauri } = createFakeTauri()
    useReposStore.getState().setSessionName(id, '확인용')
    useSetupStore.getState().setTarget(id, { owner: 'org', repo: 'app', key, number: null, title: '확인용' })
    useSetupStore.getState().setOpen(id, { phase: 'ready', branch: 'main', path: '/w/app', pathChanged: false })
    useUiStore.getState().selectIssue(id)
    useUiStore.getState().openTerminal(id)
    stop = bindSharedStores(tauri)
  }

  it('열려 있는 화면과 선택을 함께 닫는다', () => {
    setup()
    applySharedRepos({ sessionNames: {} })
    expect(useSetupStore.getState().open[id]).toBeUndefined()
    expect(useSetupStore.getState().targets[id]).toBeUndefined()
    expect(useUiStore.getState().panes[id]).toBeUndefined()
    expect(useUiStore.getState().selectedIssueId).toBeNull()
  })

  it('다른 기기에서 닫아도 이 화면의 미저장 파일에 접근할 수 있다', () => {
    setup()
    fileDrafts.set(id, 'a.md', { text: 'old+', saved: 'old', version: '1' })
    applySharedRepos({ sessionNames: {} })
    expect(useSetupStore.getState().open[id]?.phase).toBe('ready')
    expect(useReposStore.getState().sessionNames[id]).toBe('확인용')
    expect(useSessionStore.getState().notice).toContain('저장하지 않은 파일')
    fileDrafts.clearScope(id)
    applySharedRepos({ sessionNames: {} })
  })
})

describe('공유 키 (#111)', () => {
  it('CT-03 호스트에 e2e 값이 남아 있어도 e2e 키를 읽거나 쓰지 않는다', async () => {
    const sharedGet = vi.fn(async (key: string) => (key === 'e2e' ? { value: '{"run":{}}', rev: 3 } : { value: null, rev: 0 }))
    const sharedSet = vi.fn(async (_key: string, _value: string, _origin: string, base: number) => base + 1)
    const { tauri } = createFakeTauri({ sharedGet, sharedSet })
    stop = bindSharedStores(tauri)
    // 남은 키(repos·hosts·ui)를 다 읽을 때까지 기다린 뒤 확인한다
    await waitFor(() => expect(sharedGet.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['repos', 'hosts', 'ui'])))
    expect(sharedGet.mock.calls.map((c) => c[0])).not.toContain('e2e')
    expect(sharedSet.mock.calls.map((c) => c[0])).not.toContain('e2e')
  })
})
