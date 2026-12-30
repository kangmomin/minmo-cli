import { createContext } from 'react'

export type PreviewFile = { rel: string; line?: number }
export type PreviewLocation = { scope: string; root: string }
export type OpenPreview = (location: PreviewLocation, file: PreviewFile) => void
export const OpenPreviewContext = createContext<OpenPreview | null>(null)
export const MovePreviewContext = createContext<((location: PreviewLocation, from: string, to: string | null) => void) | null>(null)
export const PreviewLocationContext = createContext<PreviewLocation | null>(null)

const images = new Map(
  Object.entries({
    png: 'png',
    apng: 'apng',
    jpg: 'jpeg',
    jpeg: 'jpeg',
    gif: 'gif',
    webp: 'webp',
    svg: 'svg+xml',
    avif: 'avif',
    bmp: 'bmp',
    ico: 'x-icon',
  }),
)

export function imageType(rel: string): string | null {
  const subtype = images.get(rel.split('.').at(-1)?.toLowerCase() ?? '')
  return subtype && rel.includes('.') ? 'image/' + subtype : null
}

export function previewFile(root: string, raw: string, explicit = false): PreviewFile | null {
  let path = raw.trim()
  const driveRoot = /^[a-z]:[\\/]/i
  const windows = driveRoot.test(root)
  const uri = /^file:/i.test(path)
  if (uri) {
    const authority = /^file:\/\/(?:localhost)?(?=\/)/i.exec(path)
    if (!authority) return null
    path = path.slice(authority[0].length)
    if (windows) path = path.replace(/^\/(?=[a-z]:\/)/i, '')
  }
  const suffix = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+)?)$/i.exec(path)
  if (suffix) path = path.slice(0, suffix.index)
  if (/%[a-f\d]{2}/i.test(path)) {
    try {
      path = decodeURIComponent(path)
    } catch {
      return null
    }
  }
  if (!windows && path.includes('\\')) return null
  path = path.replace(/\\/g, '/')
  if (path.startsWith('//') || /[\p{Cc}?#]/u.test(path)) return null
  if (path.startsWith('/') || driveRoot.test(path)) {
    const prefix = root.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
    if (!(windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix))) return null
    path = path.slice(prefix.length)
  } else if (uri) return null

  const parts = path.split('/').filter((part) => part !== '.')
  if (parts.some((p) => !p || p === '..' || p.includes(':') || p.toLowerCase() === '.git' || (windows && /[. ]$/.test(p)))) return null
  const rel = parts.join('/')
  if (!rel || (!explicit && !uri && !/(?:\.[a-z0-9_+-]{1,16}|(?:^|\/)(?:Makefile|Dockerfile|LICENSE|README))$/i.test(rel))) return null
  const line = suffix && Number(suffix[1] ?? suffix[2])
  return line && Number.isSafeInteger(line) ? { rel, line } : { rel }
}

export type FileMatch = { start: number; text: string; file: PreviewFile }

// Why: 터미널에서 긴 줄을 훑을 때 URL이나 상위 경로의 일부를 상대 경로로 다시 인식하지 않는다.
export function findFiles(text: string, root: string): FileMatch[] {
  const out: FileMatch[] = []
  const pattern = /(!?\[[^[\]\r\n]*\]\()|["'\x60]([^"'\x60\r\n]+)["'\x60]|[^\s"'<>|\x60()[\]{}]+/gu
  let m: RegExpExecArray | null
  while ((m = pattern.exec(text))) {
    let token: string
    let start: number
    if (m[1]) {
      start = pattern.lastIndex
      let depth = 1
      let i = start
      for (; i < text.length && text[i] !== '\n' && text[i] !== '\r'; i++) {
        if (text[i] === '(') depth++
        if (text[i] === ')' && --depth === 0) break
      }
      pattern.lastIndex = i + 1
      if (depth !== 0) continue
      token = text.slice(start, i)
    } else {
      token = m[2] ?? m[0].replace(/[.,;:!?，。]+$/, '')
      start = m.index + (m[2] ? 1 : 0)
    }
    const file = previewFile(root, token, !!m[1])
    if (file) out.push({ start, text: token, file })
  }
  return out
}
