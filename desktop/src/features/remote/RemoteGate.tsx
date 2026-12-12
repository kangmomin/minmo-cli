// 원격 화면의 문지기 — 호스트에 붙고(처음이면 기기 등록) 나서 앱을 띄운다. 끊기면 다시 붙는다.
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { maintainConnection } from '../../lib/remoteConnection'
import { setTauri } from '../../lib/tauri'
import { consumeHash } from './deepLink'
import { PairError, RemoteConnection, createRemoteTauri, pairDevice, remoteFetch, storeDeviceToken, storedDeviceToken } from '../../lib/tauri.remote'

type Phase = 'connecting' | 'pair' | 'ready' | 'lost'

/** 기기 이름의 기본값 — 호스트의 기기 목록에서 알아볼 수 있게 */
export function defaultDeviceName(ua: string = navigator.userAgent): string {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux PC' : '기기'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ''
  return browser ? `${os} · ${browser}` : os
}

export function pairErrorMessage(e: unknown): string {
  if (e instanceof PairError) {
    if (e.code === 'pair_wrong_code') return e.left ? `코드가 맞지 않습니다(남은 시도 ${e.left}번)` : '코드를 여러 번 틀려 무효가 되었습니다 — 호스트에서 새 코드를 받으세요'
    if (e.code === 'pair_not_open') return '등록 코드가 만료되었거나 이미 사용되었습니다 — 호스트의 [설정] → [원격 접속] 에서 새 코드를 받으세요'
    if (e.code === 'not_enabled') return '호스트에서 원격 접속이 꺼져 있습니다'
  }
  return '호스트에 연결할 수 없습니다'
}

export function RemoteGate({ children, origin = window.location.origin }: { children: ReactNode; origin?: string }) {
  const [phase, setPhase] = useState<Phase>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')
  const [name, setName] = useState(defaultDeviceName)
  const [waiting, setWaiting] = useState<'retry' | 'slow' | null>(null)
  const retry = useRef<(() => void) | null>(null)
  // 토큰이 바뀌면(등록 직후) 다시 붙는다
  const [token, setToken] = useState(() => {
    // 다른 PC 의 minmo 앱이 이 화면을 자기 안에 열 때는 주소의 # 뒤에 기기 토큰을 붙여 준다 — 등록 화면을 건너뛴다
    // 받은 토큰은 아직 저장하지 않는다 — 실제로 붙은 뒤에 저장한다(엉뚱한 토큰이 든 링크가 등록을 지우지 못하게)
    return consumeHash() ?? storedDeviceToken()
  })
  // 떠 있는 동안 # 뒤가 바뀌면(다른 이슈를 열라는 요청) 다시 읽는다
  useEffect(() => {
    const onHash = () => {
      const given = consumeHash()
      if (given && given !== storedDeviceToken()) setToken(given)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (!token) {
      setPhase('pair')
      return
    }
    const conn = new RemoteConnection(`${origin.replace(/^http/, 'ws')}/ws`, token)
    const baseFetch = globalThis.fetch
    let proxy: typeof fetch | undefined
    setPhase('connecting')
    const control = maintainConnection(conn, {
      opened() {
        if (!proxy) {
          storeDeviceToken(token)
          proxy = remoteFetch(origin, storedDeviceToken, baseFetch.bind(globalThis))
          globalThis.fetch = proxy
          setTauri(createRemoteTauri(conn))
        }
        setPhase('ready')
        setWaiting(null)
      },
      lost() {
        setPhase(proxy ? 'lost' : 'connecting')
        setWaiting('retry')
      },
      slow() {
        setWaiting('slow')
      },
      retrying() {
        setWaiting(null)
      },
      rejected() {
        const stored = storedDeviceToken()
        if (stored && stored !== token) {
          setToken(stored)
          return
        }
        storeDeviceToken(null)
        setError('이 기기의 등록이 해제되었습니다. 다시 등록하세요')
        setToken(null)
      },
    })
    retry.current = control.retryNow
    return () => {
      retry.current = null
      control.stop()
      if (proxy && globalThis.fetch === proxy) globalThis.fetch = baseFetch
    }
  }, [origin, token])

  async function onPair(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const t = await pairDevice(origin, code.replace(/\D/g, ''), name.trim())
      storeDeviceToken(t)
      setToken(t)
    } catch (err) {
      setError(pairErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const reconnect = waiting && (
    <Button type="button" size="sm" variant="outline" className="shrink-0 text-foreground" onClick={() => retry.current?.()}>
      지금 다시 연결
    </Button>
  )

  if (phase === 'ready' || phase === 'lost') {
    return (
      <>
        {children}
        {phase === 'lost' && (
          <div role="status" className="fixed inset-x-0 top-0 z-[100] flex flex-wrap items-center justify-center gap-2 border-b bg-amber-100 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <span>호스트에 다시 연결하는 중… 터미널 입력은 전송되지 않습니다.</span>
            {reconnect}
          </div>
        )}
      </>
    )
  }

  return (
    <main className="flex h-full items-center justify-center p-6">
      {phase === 'connecting' ? (
        <div role="status" className="flex flex-col items-center gap-3">
          <h1 className="sr-only">minmo 원격 접속</h1>
          <p className="text-sm text-muted-foreground">
            {waiting === 'retry' ? '호스트에 연결할 수 없습니다. 잠시 후 다시 시도합니다.' : waiting === 'slow' ? '호스트의 응답을 기다리는 중…' : '호스트에 연결하는 중…'}
          </p>
          {reconnect}
        </div>
      ) : (
        <form onSubmit={onPair} className="grid w-full max-w-sm gap-4">
          <div>
            <h1 className="text-lg font-semibold">minmo — 기기 등록</h1>
            <p className="mt-1 text-sm text-muted-foreground">호스트 PC 의 minmo 에서 [설정] → [원격 접속] → [기기 등록] 을 눌러 나온 6자리 코드를 입력하세요.</p>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="pair-code">등록 코드</Label>
            <Input id="pair-code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className="font-mono text-lg tracking-widest" autoFocus required />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="pair-name">이 기기의 이름</Label>
            <Input id="pair-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || code.replace(/\D/g, '').length !== 6}>
            {busy ? '등록하는 중…' : '등록'}
          </Button>
        </form>
      )}
    </main>
  )
}
