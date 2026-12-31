import { tokenizer, TokenType } from '@csstools/css-tokenizer'
import { defaultTreeAdapter as dom, html, parse, serializeOuter } from 'parse5'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { useEffect, useState } from 'react'

import { useDeps } from '../../app/deps'
import type { TauriApi } from '../../lib/tauri'
import { imageType, previewFile } from './filePreview'

const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const excluded = new Set('script noscript iframe frame frameset object embed portal base meta template title noembed noframes'.split(' '))
const attributes = new Set(
  (
    'id class style lang dir title hidden role alt width height colspan rowspan scope align valign ' +
    'open checked selected disabled placeholder type value start reversed max min low high optimum media'
  ).split(' '),
)

async function pageSource(tauri: TauriApi, root: string | null, rel: string, text: string, signal: AbortSignal) {
  // Why: 실제 문서에 넣기 전에 네트워크 요청 없이 파싱하고, 로컬 자료만 기존 호스트의 경로 검사를 거쳐 읽는다.
  const page = parse(text)
  const cache = new Map<string, string>()
  let remaining = 12 * 1024 * 1024
  let incomplete = false

  async function read(path: string, mime?: string) {
    signal.throwIfAborted()
    if (root === null) return ''
    if (!cache.has(path)) {
      if (cache.size >= 32 || remaining <= 0) {
        incomplete = true
        return ''
      }
      try {
        const value = mime
          ? 'data:' + mime + ';base64,' + (await tauri.readImageFile(root, path))
          : (await tauri.readTextFile(root, path)).content
        cache.set(path, value)
      } catch {
        cache.set(path, '')
        incomplete = true
      }
    }
    const value = cache.get(path)!
    remaining -= value.length
    if (remaining < 0) incomplete = true
    return remaining < 0 ? '' : value
  }

  function local(url: string, from: string) {
    const path = url.trim().split(/[?#]/, 1)[0]
    if (!path || /^(?:[a-z][\w+.-]*:|[/\\]{2})/i.test(path)) return
    if (root === null) {
      incomplete = true
      return
    }
    if (path.startsWith('/')) return previewFile(root, path.slice(1), true)?.rel
    return previewFile(root, path, true, from)?.rel
  }

  async function image(url: string, from: string) {
    if (/^data:image\/[\w+.-]+;base64,[\w+/=\s]+$/i.test(url)) return url
    const path = local(url, from)
    const mime = path && imageType(path)
    return path && mime ? read(path, mime) : ''
  }

  async function css(source: string, from: string) {
    let result = ''
    let start = 0
    // Why: 따옴표가 있는 url()은 함수와 문자열, 없는 url()은 URL 토큰 하나로 파싱된다.
    const parser = tokenizer({ css: source })
    let quotedUrl = false
    while (true) {
      const token = parser.nextToken()
      if (token[0] === TokenType.EOF) break
      if (token[0] === TokenType.Whitespace || token[0] === TokenType.Comment) continue
      if (token[0] === TokenType.URL || (quotedUrl && token[0] === TokenType.String)) {
        const src = await image(token[4].value, from)
        result += source.slice(start, token[2]) + (token[0] === TokenType.URL ? 'url("' + src + '")' : '"' + src + '"')
        start = token[3] + 1
      }
      quotedUrl = token[0] === TokenType.Function && token[4].value.toLowerCase() === 'url'
    }
    return (result + source.slice(start)).replace(/<\/style/gi, '<\\/style')
  }

  async function visit(el: Tree.Element) {
    const attr = (name: string) => el.attrs.find((a) => a.name === name)?.value ?? ''
    if (el.tagName === 'link') {
      const path = local(attr('href'), rel)
      if (!attr('rel').toLowerCase().split(/\s+/).includes('stylesheet') || !path || !/\.css$/i.test(path)) {
        dom.detachNode(el)
        return
      }
      el.tagName = el.nodeName = 'style'
      dom.insertText(el, await css(await read(path), path))
    } else if (el.tagName === 'style') {
      for (const child of el.childNodes) {
        if (dom.isTextNode(child)) child.value = await css(child.value, rel)
      }
    }
    const src = el.tagName === 'img' ? await image(attr('src'), rel) : ''
    el.attrs = el.attrs.filter((a) => attributes.has(a.name) || /^(aria|data)-/.test(a.name))
    if (src) el.attrs.push({ name: 'src', value: src })
    const style = el.attrs.find((a) => a.name === 'style')
    if (style) style.value = await css(style.value, rel)
    for (const child of [...el.childNodes]) {
      if (dom.isElementNode(child) && child.namespaceURI === html.NS.HTML && !excluded.has(child.tagName)) await visit(child)
      else if (!dom.isTextNode(child)) dom.detachNode(child)
    }
  }

  const doc = page.childNodes.find(dom.isElementNode)!
  await visit(doc)
  const head = doc.childNodes.find((n): n is Tree.Element => dom.isElementNode(n) && n.tagName === 'head')!
  const meta = dom.createElement('meta', html.NS.HTML, [
    { name: 'http-equiv', value: 'Content-Security-Policy' },
    { name: 'content', value: policy },
  ])
  head.childNodes.unshift(meta)
  return { source: '<!DOCTYPE html>' + serializeOuter(doc), incomplete }
}

export default function HtmlPreview({ root, rel, text }: { root: string | null; rel: string; text: string }) {
  const { tauri } = useDeps()
  const [page, setPage] = useState<Awaited<ReturnType<typeof pageSource>> | 'error'>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void pageSource(tauri, root, rel, text, signal).then(
      (result) => {
        if (!signal.aborted) setPage(result)
      },
      () => {
        if (!signal.aborted) setPage('error')
      },
    )
    return () => controller.abort()
  }, [tauri, root, rel, text])

  if (!page)
    return (
      <p role="status" className="text-sm">
        페이지 불러오는 중…
      </p>
    )
  if (page === 'error')
    return (
      <>
        <p role="alert">페이지를 표시할 수 없어 원문을 표시합니다.</p>
        <pre className="text-sm">{text}</pre>
      </>
    )
  return (
    <div className="flex h-full flex-col gap-1">
      {page.incomplete && (
        <p role="status" className="text-xs text-muted-foreground">
          일부 이미지 또는 스타일을 불러오지 못했습니다.
        </p>
      )}
      <iframe
        title="HTML 미리보기"
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={page.source}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  )
}
