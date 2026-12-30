import { Children, createContext, isValidElement, memo, useContext, useMemo, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import type { Components, ExtraProps } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

import { useDeps } from '../../app/deps'
import { PreviewLink } from './PreviewLink'

const FOCUS_OUTLINE =
  'outline-none focus-visible:outline-solid focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring'
const InLink = createContext(false)
const LinkContext = createContext<{ sourceFile?: string; reportOpenFailure(href: string | null): void }>({
  reportOpenFailure: () => undefined,
})

function linkUrl(url: string) {
  if (/^[^/:?#]+\.[a-z0-9_+-]{1,16}:\d+(?::\d+)?$/i.test(url)) return url
  return /^(?:file:\/\/|[a-z]:[\\/])/i.test(url) ? url : defaultUrlTransform(url)
}

const REMARK_PLUGINS = [remarkGfm, remarkBreaks]

export function MarkdownBody({ body, sourceFile }: { body: string; sourceFile?: string }) {
  const [openFailed, setOpenFailed] = useState<string | null>(null)
  const links = useMemo(() => ({ sourceFile, reportOpenFailure: setOpenFailed }), [sourceFile])
  return (
    <LinkContext.Provider value={links}>
      {/* Why: 아래로 스크롤한 채 링크를 눌러도 보이게 스크롤 영역 위에 붙인다(배경은 그대로 background — 대비 유지) */}
      {openFailed !== null && (
        <p role="alert" className="sticky top-0 z-10 mb-3 break-all bg-background py-1 text-sm text-destructive">
          브라우저를 열지 못했습니다 — {openFailed}
        </p>
      )}
      <MarkdownContent body={body} />
    </LinkContext.Provider>
  )
}

// Why: 다시 조회하는 동안 본문이 같으면 마크다운을 다시 파싱하지 않는다.
const MarkdownContent = memo(function MarkdownContent({ body }: { body: string }) {
  return (
    <div className="markdown">
      <Markdown urlTransform={linkUrl} remarkPlugins={REMARK_PLUGINS} components={COMPONENTS} skipHtml>
        {body}
      </Markdown>
    </div>
  )
})

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const { tauri } = useDeps()
  const { sourceFile, reportOpenFailure } = useContext(LinkContext)
  const content = <InLink.Provider value>{children}</InLink.Provider>
  if (!href || !/^https?:/i.test(href))
    return (
      <PreviewLink href={href} sourceFile={sourceFile}>
        {content}
      </PreviewLink>
    )
  return (
    <a
      href={href}
      title="외부 브라우저에서 엽니다"
      onClick={(e) => {
        e.preventDefault()
        reportOpenFailure(null)
        void tauri.openUrl(href).catch(() => reportOpenFailure(href))
      }}
    >
      {content}
    </a>
  )
}

function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const nested = useContext(InLink)
  const { sourceFile } = useContext(LinkContext)
  const label = alt ? `이미지: ${alt}` : '이미지'
  return nested ? (
    <span>{label}</span>
  ) : (
    <PreviewLink href={src} sourceFile={sourceFile}>
      {label}
    </PreviewLink>
  )
}

// Why: GFM 체크리스트의 체크박스에는 이름이 없다 — 항목 글자와 label 로 묶어 이름을 준다.
// 하위 목록은 label 밖에 둔다(label 안에 label 이 생기거나 바깥 체크박스 이름에 하위 항목이 붙지 않게)
function MarkdownListItem({ node: _node, className, children, ...rest }: ComponentProps<'li'> & ExtraProps) {
  if (!className?.split(' ').includes('task-list-item'))
    return (
      <li className={className} {...rest}>
        {children}
      </li>
    )
  const items = Children.toArray(children)
  const nestedAt = items.findIndex((c) => isValidElement(c) && (c.type === 'ul' || c.type === 'ol'))
  return (
    <li className={className} {...rest}>
      <label>{nestedAt === -1 ? items : items.slice(0, nestedAt)}</label>
      {nestedAt === -1 ? null : items.slice(nestedAt)}
    </li>
  )
}

type HastNode = { type: string; tagName?: string; value?: string; children?: HastNode[] }
const textOf = (n: HastNode): string => (n.type === 'text' ? (n.value ?? '') : (n.children ?? []).map(textOf).join(''))
const findTag = (n: HastNode, tag: string): HastNode | undefined =>
  n.tagName === tag ? n : (n.children ?? []).reduce<HastNode | undefined>((found, c) => found ?? findTag(c, tag), undefined)

function MarkdownTable({ node, children }: { node?: HastNode; children?: ReactNode }) {
  const row = node && findTag(node, 'tr')
  const headers = (row?.children ?? [])
    .filter((c) => c.tagName === 'th')
    .map((c) => textOf(c).trim())
    .filter(Boolean)
  return (
    // Why: 넓은 표를 키보드로 가로 스크롤하게 포커스를 받는다. 표가 여럿이어도 구분되게 머리 칸 글자를 이름에 넣고, 랜드마크가 늘지 않게 region 대신 group
    <div
      tabIndex={0}
      role="group"
      aria-label={headers.length > 0 ? `표: ${headers.join(', ')}` : '표'}
      className={`overflow-x-auto ${FOCUS_OUTLINE}`}
    >
      <table>{children}</table>
    </div>
  )
}

const COMPONENTS: Components = { a: MarkdownLink, img: MarkdownImage, li: MarkdownListItem, table: MarkdownTable }
