import { createContext } from 'react'

// Why: externalPath가 있으면 rel은 표시용 파일명이다. 외부 파일은 확인 후 해당 절대 경로로만 읽는다.
export type PreviewFile = { rel: string; line?: number; raw?: boolean; externalPath?: string }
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
const fileEnding = /(?:\.[a-z0-9_+-]{1,16}|(?:^|\/)(?:Makefile|Dockerfile|LICENSE|README))$/i
const lineSuffix = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+)?)$/i
const punctuation = /[.,;:!?，。]+$/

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
  const suffix = lineSuffix.exec(path)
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
  if (!rel || (!explicit && !uri && !fileEnding.test(rel))) return null
  const line = suffix && Number(suffix[1] ?? suffix[2])
  return line && Number.isSafeInteger(line) ? { rel, line } : { rel }
}

export type FileMatch = { start: number; text: string; file: PreviewFile }

// Why: previewFile의 작업 폴더 제한은 그대로 두고 사용자가 누른 로컬 링크만 별도로 분류한다.
export function localLinkFile(root: string, raw: string, explicit = false, externalSource?: string): PreviewFile | null {
  const token = raw.trim().replace(/^<([^<>]+)>$/, '$1')
  const path = localPath(token, true)
  if (!path) return null
  const relative = externalSource && !driveRoot.test(path) && !/^[/\\]/.test(path)
  if (!relative) {
    const inside = previewFile(root, raw, explicit)
    if (inside) return inside
  }
  const base = relative ? externalSource : path
  const volume = driveRoot.test(base) ? base.slice(0, 2) + '/' : !driveRoot.test(root) && base.startsWith('/') ? '/' : null
  if (!volume) return null
  const file = previewFile(volume, token, explicit, relative ? externalSource.slice(volume.length) : undefined)
  if (!file || /[\u202a-\u202e\u2066-\u2069]/u.test(file.rel)) return null
  return { ...file, rel: file.rel.split('/').at(-1)!, externalPath: volume + file.rel }
}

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

// Why: 미등록 폴더에도 공백이 있을 수 있다. 뒷부분만 현재 작업 폴더의 파일로 열지 않도록 파일명까지 찾는다.
function plainPathEnd(text: string, start: number, end: number) {
  const head = text.slice(start, end)
  if (!/^(?:[a-z]:[\\/]|[/\\]|file:\/\/)/i.test(head)) return end
  const complete = (s: string) => fileEnding.test(s.replace(/\\/g, '/').replace(punctuation, '').replace(lineSuffix, ''))
  if (complete(head) || punctuation.test(head) || /[/\\]$/.test(head)) return end
  const tail = / +([^\s"'<>|\x60()[\]{}]+)/uy
  tail.lastIndex = end
  let word: RegExpExecArray | null
  while ((word = tail.exec(text))) {
    // Why: 셸 프롬프트와 명령 옵션 뒤의 상대 파일명은 독립된 링크다.
    if (/^(?:[$%#❯➜→»]|&&?|\|\|?|--?[\w-]*)$/u.test(word[1])) break
    if (/^(?:[a-z][\w+.-]*:|[/\\])/i.test(word[1].replace(lineSuffix, ''))) break
    if (complete(word[1])) return tail.lastIndex
    if (punctuation.test(word[1])) break
  }
  return end
}

// Why: dest는 여는 괄호 바로 다음 위치다. <...> 안의 괄호는 경로의 일부다.
export function linkDestination(text: string, dest: number) {
  const angleDestination = /\s*<([^<>]+)>(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/y
  angleDestination.lastIndex = dest
  const angle = angleDestination.exec(text)
  if (angle) return { token: angle[1], end: angleDestination.lastIndex }
  let depth = 1
  for (let i = dest; i < text.length; i++) {
    if (text[i] === '(') depth++
    if (text[i] === ')' && --depth === 0) return { token: text.slice(dest, i), end: i + 1 }
  }
  return null
}

// Why: 터미널에서 긴 줄을 훑을 때 URL이나 상위 경로의 일부를 상대 경로로 다시 인식하지 않는다.
export function findFiles(text: string, root: string, localRoots?: readonly string[]): FileMatch[] {
  const out: FileMatch[] = []
  // Why: 일반 문서의 미완성 링크는 다음 줄을 삼키지 않는다. CLI 개행 복원은 터미널에서만 한다.
  if (/[\r\n]/.test(text)) {
    for (const line of text.matchAll(/[^\r\n]+/g)) {
      for (const match of findFiles(line[0], root, localRoots)) out.push({ ...match, start: line.index + match.start })
    }
    return out
  }
  const pattern = /(!?\[[^[\]\r\n]*\]\()|<([^<>\r\n]+)>|["'\x60]([^"'\x60\r\n]+)["'\x60]|[^\s"'<>|\x60()[\]{}]+/gu
  const parse = localRoots ? localLinkFile : previewFile
  const prefixes = [root, ...(localRoots ?? [])].filter((path) => path.includes(' ')).map(rootPrefix)
  let m: RegExpExecArray | null
  while ((m = pattern.exec(text))) {
    if (m[1]) {
      const dest = linkDestination(text, pattern.lastIndex)
      if (!dest) break
      pattern.lastIndex = dest.end
      const file = parse(root, dest.token, true)
      if (file) out.push({ start: m.index, text: text.slice(m.index, pattern.lastIndex), file })
      continue
    }
    const enclosed = m[2] ?? m[3]
    if (!enclosed && text[pattern.lastIndex] === ' ') {
      const end = pattern.lastIndex
      for (const prefix of prefixes) pattern.lastIndex = Math.max(pattern.lastIndex, workspacePathEnd(text, m[0], end, prefix))
      if (localRoots) pattern.lastIndex = plainPathEnd(text, m.index, pattern.lastIndex)
    }
    const token = enclosed ?? text.slice(m.index, pattern.lastIndex).replace(punctuation, '')
    const file = parse(root, token)
    if (file) out.push({ start: m.index + (enclosed ? 1 : 0), text: token, file })
  }
  return out
}
