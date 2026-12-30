// 파일 탭의 편집 상태(메모리). 탭·이슈를 오가도 저장 안 한 내용과 열어 둔 파일이 유지되게 컴포넌트 밖에 둔다.

import type { TauriApi } from '../../lib/tauri'

/** 연 파일의 편집 상태: saved = 마지막으로 읽거나 저장한 내용, text = 지금 편집 중인 내용 */
export type Draft = { text: string; saved: string; version: string }

/** 파일의 줄바꿈 방식 — 많이 쓰인 쪽 */
export function eolOf(text: string): '\r\n' | '\n' {
  let crlf = 0
  let lf = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (text[i - 1] === '\r') crlf++
    else lf++
  }
  return crlf > lf ? '\r\n' : '\n'
}

/** 편집기는 줄바꿈을 \n 으로 다룬다 — 저장할 내용은 파일의 원래 줄바꿈으로 되돌린다 */
export const withEol = (text: string, eol: '\r\n' | '\n') => (eol === '\n' ? text : text.replace(/\r?\n/g, '\r\n'))

const drafts = new Map<string, Draft>()
const openFiles = new Map<string, string>()

const key = (scope: string, rel: string) => `${scope}\n${rel}`

export type DraftSnapshot = Map<string, Draft>
const listeners = new Set<() => void>()
const dirtyLocks = new Map<string, { release(): void; done: Promise<void> }>()
const lockName = (scope: string) => `minmo:file-drafts:${scope}`

function releaseDraftLock(scope: string) {
  const lock = dirtyLocks.get(scope)
  if (!lock) return
  dirtyLocks.delete(scope)
  lock.release()
  return lock.done
}

function dirty(scope: string) {
  return [...drafts].filter(([k, d]) => k.startsWith(`${scope}\n`) && d.text !== d.saved).map(([k]) => k.slice(scope.length + 1))
}

/** Why: 같은 호스트 화면끼리는 파일명·내용을 전송하지 않고 Web Locks로 편집 중임을 알린다. */
function notify(scope: string) {
  for (const listener of listeners) listener()
  if (typeof navigator === 'undefined' || !navigator.locks) return
  if (!dirty(scope).length) {
    void releaseDraftLock(scope)
  } else if (!dirtyLocks.has(scope)) {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const done = navigator.locks.request(lockName(scope), { mode: 'shared' }, () => held).then(
      () => undefined,
      () => {
        if (dirtyLocks.get(scope)?.release === release) dirtyLocks.delete(scope)
      },
    )
    dirtyLocks.set(scope, { release, done })
  }
}

/** Why: 삭제를 검사하는 동안 이 창의 초안만 잠시 제외한다. 두 창이 동시에 자기 잠금을 놓지 않도록 먼저 검사 순서를 정한다. */
export async function withDraftGuard<T>(scope: string, remove: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return remove()
  const busy = '다른 창에서 편집하거나 삭제 중입니다. 그 창의 파일을 먼저 확인하세요.'
  return navigator.locks.request(`minmo:file-removal:${scope}`, { ifAvailable: true }, async (guard) => {
    if (!guard) throw new Error(busy)
    await releaseDraftLock(scope)
    // Why: 창을 닫아도 브라우저에서 공유 잠금이 풀리는 데 시간이 걸린다. 잠금을 강제로 빼앗지는 않는다.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 300)
    try {
      return await navigator.locks.request(lockName(scope), { signal: controller.signal }, () => {
        clearTimeout(timer)
        return remove()
      })
    } catch (e) {
      if (controller.signal.aborted) throw new Error(busy)
      throw e
    } finally {
      clearTimeout(timer)
      notify(scope)
    }
  })
}

export function withDraftGuards<T>(scopes: string[], apply: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return apply()
  const ids = [...new Set(scopes)].sort()
  const next = (i: number): Promise<T> => i === ids.length ? apply() : withDraftGuard(ids[i], () => next(i + 1))
  return next(0)
}

export const fileDrafts = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  snapshot(scope: string): DraftSnapshot {
    return new Map(dirty(scope).map((rel) => [rel, drafts.get(key(scope, rel))!]))
  },
  assertCurrent(scope: string, snapshot: DraftSnapshot) {
    const files = dirty(scope)
    if (files.length !== snapshot.size || files.some((rel) => snapshot.get(rel) !== drafts.get(key(scope, rel)))) {
      throw new Error('저장하지 않은 파일이 달라졌습니다. 편집 내용을 다시 확인하세요.')
    }
  },
  get: (scope: string, rel: string) => drafts.get(key(scope, rel)),
  set(scope: string, rel: string, d: Draft) {
    const old = drafts.get(key(scope, rel))
    drafts.set(key(scope, rel), d)
    if ((old?.text !== old?.saved) !== (d.text !== d.saved)) notify(scope)
  },
  delete(scope: string, rel: string) {
    drafts.delete(key(scope, rel))
    notify(scope)
  },
  /** 이름을 바꾸거나 지운 경로(하위 포함)의 편집 상태를 옮기거나 버린다 */
  move(scope: string, from: string, to: string | null) {
    const open = openFiles.get(scope)
    if (open === from || open?.startsWith(`${from}/`)) fileDrafts.setOpenFile(scope, to === null ? null : to + open.slice(from.length))
    for (const [k, d] of [...drafts]) {
      const prefix = `${scope}\n`
      if (!k.startsWith(prefix)) continue
      const rel = k.slice(prefix.length)
      if (rel !== from && !rel.startsWith(`${from}/`)) continue
      drafts.delete(k)
      if (to !== null) drafts.set(key(scope, to + rel.slice(from.length)), d)
    }
    notify(scope)
  },
  dirty,
  openFile: (scope: string) => openFiles.get(scope) ?? null,
  setOpenFile(scope: string, rel: string | null) {
    if (rel === null) openFiles.delete(scope)
    else openFiles.set(scope, rel)
  },
  async saveAll(tauri: Pick<TauriApi, 'writeTextFile'>, scope: string, root: string, snapshot: DraftSnapshot) {
    fileDrafts.assertCurrent(scope, snapshot)
    for (const [rel, draft] of snapshot) {
      if (fileDrafts.get(scope, rel) !== draft) throw new Error(`${rel} 편집 내용이 달라졌습니다. 파일 탭에서 확인하세요.`)
      try {
        const version = await tauri.writeTextFile(root, rel, draft.text, { expected: draft.version })
        const current = fileDrafts.get(scope, rel)
        if (current?.version === draft.version) fileDrafts.set(scope, rel, { text: current.text, saved: draft.text, version })
      } catch (e) {
        throw new Error(`${rel} 파일을 저장하지 못했습니다. ${fileError(e).message}`)
      }
    }
    if (dirty(scope).length) throw new Error('저장 중 추가로 변경된 파일이 있습니다. 파일 탭에서 확인하세요.')
  },
  clearScope(scope: string, approved?: DraftSnapshot) {
    for (const [k, d] of drafts) {
      if (!k.startsWith(`${scope}\n`)) continue
      if (approved && d.text !== d.saved && approved.get(k.slice(scope.length + 1)) !== d) continue
      drafts.delete(k)
    }
    openFiles.delete(scope)
    notify(scope)
  },
  /** 테스트용 */
  clear() {
    drafts.clear()
    openFiles.clear()
    for (const lock of dirtyLocks.values()) lock.release()
    dirtyLocks.clear()
  },
}

/** "file_changed: 설명" 형태의 오류에서 코드와 설명을 나눈다 */
export function fileError(e: unknown): { code: string | null; message: string } {
  const text = e instanceof Error ? e.message : String(e)
  const m = /^(file_[a-z_]+): ([\s\S]*)$/.exec(text)
  return m ? { code: m[1], message: m[2] } : { code: null, message: text }
}

export const parentOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
export const nameOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1)
export const joinRel = (dir: string, name: string) => (dir === '' ? name : `${dir}/${name}`)

/** 새 이름 검사 — 경로 구분자나 상위 폴더 표기는 받지 않는다. 문제가 없으면 null */
export function nameProblem(name: string): string | null {
  const n = name.trim()
  if (n === '') return '이름을 입력하세요'
  if (n === '.' || n === '..' || /[\\/\n]/.test(n)) return '이름에 / \\ 를 쓸 수 없습니다'
  if (n === '.git') return '.git 은 쓸 수 없습니다'
  return null
}
