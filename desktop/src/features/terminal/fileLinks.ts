import type { IBuffer, ILink, Terminal } from '@xterm/xterm'
import { findFiles } from '../files/filePreview'
import type { PreviewFile } from '../files/filePreview'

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
    if (!next?.isWrapped) return { text, cells }
  }
  return null
}

export function fileLinks(t: Terminal, row: number, root: string, open: (file: PreviewFile) => void): ILink[] {
  const line = wrappedLine(t.buffer.active, row - 1, t.cols)
  if (!line) return []
  const links: ILink[] = []
  for (const match of findFiles(line.text, root)) {
    const start = line.cells[match.start]
    const end = line.cells[match.start + match.text.length - 1]
    if (!start || !end || row < start.y || row > end.y) continue
    links.push({
      text: match.text,
      range: { start: { x: start.x, y: start.y }, end: { x: end.x + end.width - 1, y: end.y } },
      activate: (e) => {
        if (e.ctrlKey || e.metaKey) open(match.file)
      },
    })
  }
  return links
}
