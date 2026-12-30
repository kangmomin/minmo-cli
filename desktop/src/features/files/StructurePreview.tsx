import { memo } from 'react'
import type { ReactNode } from 'react'
import { parse as parseToml } from 'smol-toml'
import { parseAllDocuments } from 'yaml'

type Format = 'xml' | 'yaml' | 'toml'

function parse(text: string, format: Format): unknown {
  if (format === 'toml') return parseToml(text, { integersAsBigInt: 'asNeeded', maxDepth: 100 })
  if (format === 'xml') {
    const xml = new DOMParser().parseFromString(text, 'application/xml')
    if (xml.getElementsByTagName('parsererror').length || xml.doctype) throw new Error()
    return xml
  }
  const docs = parseAllDocuments(text, { intAsBigInt: true, logLevel: 'silent' })
  const values = docs.map((doc) => {
    if (doc.errors.length) throw new Error()
    return doc.toJS({ maxAliasCount: 50, mapAsMap: true })
  })
  return values.length === 1 ? values[0] : values
}

type Entry = [string, unknown]
function entries(value: object): Entry[] {
  if (value instanceof Node) {
    const list: Entry[] = []
    if (value instanceof Element) {
      for (const attr of value.attributes) list.push(['@' + attr.name, attr.value])
    }
    for (const child of value.childNodes) {
      if (child instanceof Element) list.push([child.tagName, child])
      else if (child instanceof Text && child.data.trim()) list.push(['#text', child.data])
    }
    return list
  }
  if (value instanceof Map)
    return Array.from(value, ([key, item]) => {
      if (typeof key === 'object' && key !== null) throw new Error()
      return [String(key), item]
    })
  return Object.entries(value)
}

function tree(value: unknown) {
  // Why: YAML 별칭의 순환 참조나 과도하게 깊은 중첩이 화면을 멈추지 않게 한다.
  let remaining = 10000
  function item(label: string, current: unknown, depth: number, index: number): ReactNode {
    if (--remaining < 0 || depth > 100) throw new RangeError()
    if (current !== null && typeof current === 'object' && !(current instanceof Date)) {
      const nodes = entries(current)
      const children = nodes.map(([key, v], i) => item(key, v, depth + 1, i))
      if (!depth && children.length) return children
      return (
        <li key={index}>
          <details open={depth < 3}>
            <summary className="cursor-pointer font-medium text-foreground">
              {label}{' '}
              <span className="text-xs text-muted-foreground">
                {Array.isArray(current)
                  ? '[' + nodes.length + ']'
                  : current instanceof Node
                    ? '(' + nodes.length + ')'
                    : '{' + nodes.length + '}'}
              </span>
            </summary>
            <ul className="ml-2 border-l pl-3">{children}</ul>
          </details>
        </li>
      )
    }
    const displayed =
      current instanceof Date ? current.toISOString() : typeof current === 'string' ? JSON.stringify(current) : String(current)
    return (
      <li key={index} className="py-0.5">
        {label && <span className="mr-3 font-medium">{label}</span>}
        <span className="text-primary">{displayed}</span>
      </li>
    )
  }
  return item('', value, 0, 0)
}

export default memo(function StructurePreview({ format, text }: { format: Format; text: string }) {
  try {
    return (
      <ul aria-label={format.toUpperCase() + ' 구조'} className="font-mono text-sm leading-relaxed break-words select-text">
        {tree(parse(text.replace(/^\uFEFF/, ''), format))}
      </ul>
    )
  } catch {
    return (
      <>
        <p role="status" className="mb-2 text-sm text-muted-foreground">
          {format.toUpperCase()} 구조를 표시할 수 없어 원문을 표시합니다.
        </p>
        <pre className="font-mono text-sm select-text">{text}</pre>
      </>
    )
  }
})
