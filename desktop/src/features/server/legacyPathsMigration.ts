// 예전 버전 설정의 마이그레이션 — PC 별 설정(9f8d636) 전에는 작업 폴더 경로·생성 후 스크립트가 다른 PC 와 함께 쓰는 값에만 있었다.
// 이 PC 의 행이 없으면 서버는 함께 쓰는 값을 상속하므로, 다른 PC 가 그 값을 고치면 이 PC 의 경로도 바뀐다.
// 그래서 이 버전 전에 만든 설정 파일(legacyPaths)이면 계정·서버마다 한 번, 지금 값을 이 PC 의 값으로 복사한다.
// 새로 설치한 PC 는 옮기지 않는다 — 함께 쓰는 지금 값에서 시작하는 것이 원래 동작이다.
import type { ApiClient } from '@minmo/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useDeps } from '../../app/deps'
import { queryKeys } from '../../lib/queryKeys'
import type { TauriApi } from '../../lib/tauri'
import { isPrimaryWindow } from '../../lib/windowScope'
import { useServerStore } from '../../store/server'
import { useSessionStore } from '../../store/session'

type Ops = {
  tauri: Pick<TauriApi, 'serverSettingsGet' | 'serverSettingsSave'>
  api: Pick<ApiClient, 'adoptDeviceSettings'>
  queryClient: Pick<QueryClient, 'invalidateQueries'>
}

/** 서버의 값은 계정·서버마다 따로다 — 옮긴 기록도 그 둘로 나눈다 */
export const adoptKey = (userId: string, baseUrl: string) => `${userId}@${baseUrl}`

/**
 * 옮길 대상이면 한 번 옮긴다. 옮겼으면 'adopted', 대상이 아니면 'skipped', 실패하면 'failed'.
 * 실패하면(서버가 아직 이 경로를 모름·오프라인 등) 기록을 남기지 않는다 — 다시 시도해도 된다(서버 쪽은 여러 번 불러도 같다)
 */
export async function migrateLegacyPaths({ tauri, api, queryClient }: Ops, key: string): Promise<'adopted' | 'skipped' | 'failed'> {
  try {
    const s = await tauri.serverSettingsGet()
    if (!s.legacyPaths || !s.pcId || s.pathsAdoptedFor?.includes(key)) return 'skipped'
    await api.adoptDeviceSettings()
    await tauri.serverSettingsSave({ pathsAdoptedKey: key })
    await Promise.all([queryClient.invalidateQueries({ queryKey: ['settings'] }), queryClient.invalidateQueries({ queryKey: queryKeys.effectiveAll })])
    return 'adopted'
  } catch (e) {
    console.warn('[minmo] 예전 경로 설정을 이 PC 로 옮기지 못했습니다 — 다시 연결하면 다시 시도합니다', e)
    return 'failed'
  }
}

/** 이 창에서 시도 중이거나 마친 키 — 실패하면 지워 다시 시도하게 한다 */
const tried = new Set<string>()

/** 테스트용 */
export function resetLegacyPathsMigration() {
  tried.clear()
}

/** 앱 전역 훅(Workspace 에서 한 번) — 로그인한 뒤 주 창에서, 계정·서버·PC 식별자를 안 다음에 시도한다 */
export function useLegacyPathsMigration() {
  const { tauri, api } = useDeps()
  const queryClient = useQueryClient()
  const pcId = useServerStore((s) => s.pcId)
  const baseUrl = useServerStore((s) => s.baseUrl)
  const userId = useSessionStore((s) => s.me?.id ?? null)
  useEffect(() => {
    if (tauri.runtime !== 'native' || !isPrimaryWindow() || !pcId || !baseUrl || !userId) return
    const key = adoptKey(userId, baseUrl)
    if (tried.has(key)) return
    tried.add(key)
    void migrateLegacyPaths({ tauri, api, queryClient }, key).then((r) => {
      if (r === 'failed') tried.delete(key)
    })
  }, [tauri, api, queryClient, pcId, baseUrl, userId])
}
