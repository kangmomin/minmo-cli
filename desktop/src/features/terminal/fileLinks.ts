import type { IBuffer, ILink, Terminal } from '@xterm/xterm'
import { findFiles, linkDestination, localLinkFile, previewFile } from '../files/filePreview'
import type { FileMatch, PreviewFile } from '../files/filePreview'

function wrappedLine(buffer: IBuffer, row: number, cols: number) {
  const maxRows = Math.max(1, Math.ceil(4096 / cols))
  let first = row
  while (first > 0 && buffer.getLine(first)?.isWrapped && row - first < maxRows) first--
  if (buffer.getLine(first)?.isWrapped) return null
  let text = ''
  const cells: { x: number; y: number; width: number }[] = []
  for (let i = first; i < first + maxRows; i++) {
    const line = buffer.getLine(i)
    if (!line) return null
    const next = buffer.getLine(i + 1)
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x)
      if (!cell || cell.getWidth() === 0) continue
      // Why: 폭이 두 칸인 글자가 다음 줄로 밀릴 때 줄 끝에 생긴 빈 칸은 파일명에 포함하지 않는다.
      if (x + 1 === cols && !cell.getChars() && next?.isWrapped && next.getCell(0)?.getWidth() === 2) continue
      const chars = cell.getChars() || ' '
      text += chars
      const pos = { x: x + 1, y: i + 1, width: cell.getWidth() }
      for (let j = 0; j < chars.length; j++) cells.push(pos)
    }
    if (!next?.isWrapped) return { text: text.trimEnd(), cells, first, last: i }
  }
  return null
}

// Why: CLI가 직접 개행한 줄은 xterm의 isWrapped에 표시되지 않는다. 주변 행은 링크의
// 경계만 확인하고, 클릭 범위는 현재 줄에 실제로 그려진 글자에만 배정한다.
function context(buffer: IBuffer, start: number, step: -1 | 1) {
  let text = ''
  for (let i = 1; i <= 8; i++) {
    const y = start + i * step
    const line = buffer.getLine(y)
    if (!line) break
    const next = buffer.getLine(y + 1)
    const gap = next?.isWrapped && next.getCell(0)?.getWidth() === 2 && !line.getCell(line.length - 1)?.getChars()
    const part = line.translateToString(!next?.isWrapped, 0, gap ? line.length - 1 : line.length)
    if (!part.trim() || text.length + part.length > 4096) break
    if (step < 0) text = part + (next?.isWrapped ? '' : '\n') + text
    else text += (line.isWrapped ? '' : '\n') + part
  }
  return text
}

function joinPath(token: string, root: string, localRoots?: readonly string[]) {
  if (!token.includes('\n')) return token
  const windows = /^[a-z]:[\\/]/i.test(root)
  const normalize = (path: string) => (windows ? path.replace(/\\/g, '/').toLowerCase() : path)
  const prefixes = [root, ...(localRoots ?? [])].map(normalize)
  const parts = token.trim().split(/\n[ \t]*/)
  let path = parts[0]
  for (const part of parts.slice(1)) {
    // Why: 단어 경계에서 사라진 공백은 작업 폴더 이름으로 확인할 수 있을 때만 복원한다.
    const head = normalize(
      path
        .replace(/^file:\/\/(?:localhost)?(?=\/)/i, '')
        .replace(/^\/(?=[a-z]:\/)/i, '')
        .replace(/%20/g, ' '),
    )
    if (prefixes.some((prefix) => prefix.startsWith(head + ' '))) path += ' '
    path += part
  }
  return path
}

function renderedStart(text: string, paren: number, root: string) {
  let end = paren
  while (text[end - 1] === ' ') end--
  // Why: 들여쓴 (경로)가 한 행을 새로 시작하면 바로 윗줄에서 제목을 찾는다.
  if (end < paren && text[end - 1] === '\n') end--
  let boundary = end
  while (boundary > 0 && !/[\n|│()[\],，;；]/.test(text[boundary - 1])) boundary--
  const title = text.slice(boundary, end)
  let start = boundary
  // Why: 'a.md 문서 (경로)'에서 a.md는 별도 링크다. 'SPEC.md (경로)'에서는 SPEC.md가 제목이다.
  for (const match of findFiles(title, root)) {
    const after = match.start + match.text.length
    if (after < title.length) start = boundary + after
  }
  return start
}

export function isAbsoluteFileLink(path: string) {
  return /^(?:[a-z]:[\\/]|[/\\]|file:)/i.test(path.trimStart())
}

function terminalMatches(
  buffer: IBuffer,
  line: { text: string; first: number; last: number },
  root: string,
  localRoots?: readonly string[],
) {
  const before = context(buffer, line.first, -1)
  const text = before + line.text + context(buffer, line.last, 1)
  const out: (FileMatch | { start: number; text: string; file: null })[] = []
  let cursor = 0
  function ordinary(end: number) {
    for (const match of findFiles(line.text.slice(cursor, end), root, localRoots)) out.push({ ...match, start: cursor + match.start })
  }
  // Why: Codex는 작업 폴더 내부의 링크를 '제목 (상대 경로)'로 줄여 표시하기도 한다.
  const opener = /!?\[[^[\]]*\](?:\n *)?\(|(?<!\S)\(/g
  const lineEnd = before.length + line.text.length
  let m: RegExpExecArray | null
  while ((m = opener.exec(text))) {
    if (m.index >= lineEnd && !/^\n +$/.test(text.slice(lineEnd, m.index))) break
    const dest = linkDestination(text, opener.lastIndex)
    if (!dest) continue
    const rendered = m[0] === '('
    const path = joinPath(dest.token, root, localRoots)
    const file = (localRoots ? localLinkFile : previewFile)(root, path, !rendered)
    const absolute = isAbsoluteFileLink(path)
    if (rendered && !absolute) {
      // Why: 설명·버전·목록은 독립적으로 읽되, 거부된 상대 경로의 일부를 별도 파일로 열지 않는다.
      if (!file && !/(?:^|[/\\])(?:\.\.|\.git)(?:[/\\]|$)|%2e/i.test(path)) continue
      if (/[,;，；]\s|[|│]|\]\(/.test(path) || /^v?\d+(?:\.\d+)+$/i.test(path)) continue
    }
    opener.lastIndex = dest.end
    if (dest.end <= before.length) continue
    const start = rendered ? renderedStart(text, m.index, root) : m.index
    if (start >= lineEnd) continue
    const from = Math.max(cursor, start - before.length)
    const end = Math.min(line.text.length, dest.end - before.length)
    ordinary(from)
    const label = line.text.slice(from, end).trim()
    if (label && (file || absolute)) out.push({ start: line.text.indexOf(label, from), text: label, file })
    // Why: 거부된 목적지의 뒷부분도 독립된 파일명으로 다시 해석하지 않는다.
    cursor = end
  }
  ordinary(line.text.length)
  return out
}

export function fileLinks(
  t: Terminal,
  row: number,
  root: string,
  open: (file: PreviewFile) => void,
  blocked?: () => void,
  localRoots?: readonly string[],
): ILink[] {
  const buffer = t.buffer.active
  const line = wrappedLine(buffer, row - 1, t.cols)
  if (!line) return []
  const links: ILink[] = []
  for (const match of terminalMatches(buffer, line, root, localRoots)) {
    if (!match.file && !blocked) continue
    const start = line.cells[match.start]
    const end = line.cells[match.start + match.text.length - 1]
    if (!start || !end || row < start.y || row > end.y) continue
    links.push({
      text: match.text,
      range: { start: { x: start.x, y: start.y }, end: { x: end.x + end.width - 1, y: end.y } },
      activate: (e) => {
        if (!e.ctrlKey && !e.metaKey) return
        if (match.file) open(match.file)
        else blocked?.()
      },
    })
  }
  return links
}
