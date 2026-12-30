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

const driveRoot = /^[a-z]:[\\/]/i

function localPath(raw: string, windows: boolean) {
  let path = raw
  if (/^file:/i.test(path)) {
    const authority = /^file:\/\/(?:localhost)?(?=\/)/i.exec(path)
    if (!authority) return null
    path = path.slice(authority[0].length)
  }
  return windows ? path.replace(/^\/(?=[a-z]:\/)/i, '') : path
}

function rootPrefix(root: string) {
  return root.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
}

export function previewFile(root: string, raw: string, explicit = false, sourceFile?: string): PreviewFile | null {
  let token = raw.trim()
  if (explicit && token.startsWith('<') && token.endsWith('>')) token = token.slice(1, -1)
  const windows = driveRoot.test(root)
  const uri = /^file:/i.test(token)
  let path = localPath(token, windows)
  if (path === null) return null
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
    const prefix = rootPrefix(root)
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

// Why: 따옴표 없는 절대 경로도 알고 있는 작업 폴더 안의 공백까지는 한 경로로 읽는다.
function workspacePathEnd(text: string, token: string, end: number, prefix: string) {
  const windows = driveRoot.test(prefix)
  const first = localPath(token, windows)
  if (!first || first.length !== prefix.indexOf(' ')) return end
  const start = end - first.length
  const head = text.slice(start, start + prefix.length).replace(/\\/g, '/')
  if (windows ? head.toLowerCase() !== prefix.toLowerCase() : head !== prefix) return end
  const tail = /[^\s"'<>|\x60()[\]{}]+/uy
  tail.lastIndex = start + prefix.length
  return tail.test(text) ? tail.lastIndex : end
}

// Why: 터미널에서 긴 줄을 훑을 때 URL이나 상위 경로의 일부를 상대 경로로 다시 인식하지 않는다.
export function findFiles(text: string, root: string): FileMatch[] {
  const out: FileMatch[] = []
  const pattern = /(!?\[[^[\]\r\n]*\]\()|<([^<>\r\n]+)>|["'\x60]([^"'\x60\r\n]+)["'\x60]|[^\s"'<>|\x60()[\]{}]+/gu
  const angleDestination = /[ \t]*<([^<>\r\n]+)>(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\)))?[ \t]*\)/y
  const prefix = root.includes(' ') ? rootPrefix(root) : null
  let m: RegExpExecArray | null
  while ((m = pattern.exec(text))) {
    if (m[1]) {
      const dest = pattern.lastIndex
      angleDestination.lastIndex = dest
      const angle = angleDestination.exec(text)
      let token: string
      if (angle) {
        token = angle[1]
        pattern.lastIndex = angleDestination.lastIndex
      } else {
        let depth = 1
        let i = dest
        for (; i < text.length && text[i] !== '\n' && text[i] !== '\r'; i++) {
          if (text[i] === '(') depth++
          if (text[i] === ')' && --depth === 0) break
        }
        pattern.lastIndex = i + 1
        if (depth !== 0) continue
        token = text.slice(dest, i)
      }
      const file = previewFile(root, token, true)
      if (file) out.push({ start: m.index, text: text.slice(m.index, pattern.lastIndex), file })
      continue
    }
    const enclosed = m[2] ?? m[3]
    if (!enclosed && prefix && text[pattern.lastIndex] === ' ') {
      pattern.lastIndex = workspacePathEnd(text, m[0], pattern.lastIndex, prefix)
    }
    const token = enclosed ?? text.slice(m.index, pattern.lastIndex).replace(/[.,;:!?，。]+$/, '')
    const file = previewFile(root, token)
    if (file) out.push({ start: m.index + (enclosed ? 1 : 0), text: token, file })
  }
  return out
}
