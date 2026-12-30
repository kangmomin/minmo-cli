import { createContext } from 'react'

export type PreviewFile = { rel: string; line?: number; raw?: boolean }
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

export function previewFormat(rel: string) {
  if (/\.(?:md|markdown|mdx)$/i.test(rel)) return 'markdown'
  if (/\.html?$/i.test(rel)) return 'html'
  if (/\.pdf$/i.test(rel)) return 'pdf'
  if (/\.ya?ml$/i.test(rel)) return 'yaml'
  if (/\.toml$/i.test(rel)) return 'toml'
  if (/\.xml$/i.test(rel)) return 'xml'
  if (/\.(?:[cm]?[jt]s|[jt]sx|s?css|vue|svelte|py|go|rs)$/i.test(rel)) return 'code'
  if (/\.json$/i.test(rel)) return 'json'
  if (/\.csv$/i.test(rel)) return 'csv'
  if (/\.tsv$/i.test(rel)) return 'tsv'
  return null
}

export function previewFile(root: string, raw: string, explicit = false, sourceFile?: string): PreviewFile | null {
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
  const absolute = path.startsWith('/') || driveRoot.test(path)
  if (absolute) {
    const prefix = root.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
    if (!(windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix))) return null
    path = path.slice(prefix.length)
  } else if (uri) return null

  const relativeLink = sourceFile && !absolute
  const parts = relativeLink ? sourceFile.split('/').slice(0, -1) : []
  for (const part of path.split('/')) {
    if (part === '.') continue
    if (part === '..') {
      if (!relativeLink || !parts.pop()) return null
      continue
    }
    if (!part || part.includes(':') || part.toLowerCase() === '.git' || (windows && /[. ]$/.test(part))) return null
    parts.push(part)
  }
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
