import Papa from 'papaparse'
import { memo, useState } from 'react'

import { Button } from '../../components/ui/button'

function formatJson(text: string) {
  // Why: 다시 직렬화하면 큰 정수나 중복 키가 바뀐다. 문법만 검사하고 문자열 밖의 공백만 편집한다.
  JSON.parse(text)
  let depth = 0
  let padding = 0
  function newline() {
    padding += 1 + depth * 2
    if (padding > 8 * 1024 * 1024) throw new RangeError()
    return '\n' + '  '.repeat(depth)
  }
  return text.replace(/"(?:\\.|[^"\\])*"|\{\s*\}|\[\s*\]|[{}[\],:]|\s+/g, (token) => {
    switch (token[0]) {
      case '"':
        return token
      case ':':
        return ': '
      case ',':
        return ',' + newline()
      case '{':
      case '[':
        if (token.length > 1) return token[0] + token.at(-1)
        depth++
        return token + newline()
      case '}':
      case ']':
        depth--
        return newline() + token
      default:
        return ''
    }
  })
}

function Table({ rows }: { rows: string[][] }) {
  const [page, setPage] = useState(0)
  const headers = rows[0]
  const count = rows.length - 1
  const size = Math.max(1, Math.min(200, Math.floor(5000 / headers.length)))
  const start = page * size
  return (
    <>
      {count > size && (
        <div className="sticky top-0 left-0 flex items-center justify-between gap-1 bg-background pb-2 text-xs">
          <Button size="sm" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
            이전
          </Button>
          <span role="status">
            {start + 1}–{Math.min(start + size, count)} / {count}행
          </span>
          <Button size="sm" variant="outline" disabled={start + size >= count} onClick={() => setPage(page + 1)}>
            다음
          </Button>
        </div>
      )}
      <table className="w-max min-w-full border-collapse text-sm whitespace-pre-wrap [&_td]:border [&_th]:border [&_td]:px-2 [&_th]:px-2 [&_td]:py-1 [&_th]:py-1">
        <thead className="bg-muted text-left">
          <tr>
            {headers.map((value, i) => (
              <th key={i} scope="col">
                {value}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(start + 1, start + 1 + size).map((row, i) => (
            <tr key={i} className="even:bg-muted/30">
              {row.map((value, j) => (
                <td key={j}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

export default memo(function DataPreview({ format, text }: { format: 'json' | 'csv' | 'tsv'; text: string }) {
  const content = text.replace(/^\uFEFF/, '')
  let problem = ''
  if (format === 'json') {
    try {
      return (
        <pre className="font-mono text-sm select-text">
          <code>{formatJson(content)}</code>
        </pre>
      )
    } catch (e) {
      problem = e instanceof RangeError ? '들여쓰기 결과가 너무 커서' : 'JSON 문법이 올바르지 않아'
    }
  } else {
    const { data, errors, meta } = Papa.parse<string[]>(content, { delimiter: format === 'csv' ? ',' : '\t' })
    // Why: 빈 행도 한 열짜리 표에서는 데이터다. 파일 끝의 개행으로 생긴 행만 제외한다.
    if (content.endsWith(meta.linebreak)) data.pop()
    if (errors.length || data.some((row) => row.length !== data[0].length)) problem = '표 형식이 올바르지 않아'
    else if (!data.length) return <p className="text-sm text-muted-foreground">표시할 데이터가 없습니다.</p>
    else if (data[0].length > 5000) problem = '열이 너무 많아'
    else return <Table rows={data} />
  }
  return (
    <>
      <p role="status" className="mb-2 text-sm text-muted-foreground">
        {problem} 원문을 표시합니다.
      </p>
      <pre className="font-mono text-sm select-text">{text}</pre>
    </>
  )
})
