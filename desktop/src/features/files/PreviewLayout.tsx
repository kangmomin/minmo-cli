import { useMutation, useQuery } from '@tanstack/react-query'
import { ExternalLinkIcon, FileTextIcon, ImageIcon, RefreshCwIcon, XIcon } from 'lucide-react'
import { Component, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { useDeps } from '../../app/deps'
import { useHost } from '../../app/host'
import { SplitHandle } from '../../components/SplitHandle'
import { Button } from '../../components/ui/button'
import { cn } from '../../lib/utils'
import { useUiStore } from '../../store/ui'
import { useNarrow } from '../terminal/TerminalKeyBar'
import { nameOf } from './fileDrafts'
import { imageType, MovePreviewContext, OpenPreviewContext, previewFormat, PreviewLocationContext } from './filePreview'
import type { OpenPreview, PreviewFile, PreviewLocation } from './filePreview'

type Tabs = { files: PreviewFile[]; active: string; selectedAt: number; focusToken: number }

const MarkdownBody = lazy(() => import('./MarkdownBody').then((m) => ({ default: m.MarkdownBody })))
const DataPreview = lazy(() => import('./DataPreview'))
const HtmlPreview = lazy(() => import('./HtmlPreview'))
const PdfPreview = lazy(() => import('./PdfPreview'))
const StructurePreview = lazy(() => import('./StructurePreview'))
const CodePreview = lazy(() => import('./CodePreview'))

const keyOf = ({ scope, root }: PreviewLocation) => JSON.stringify([scope, root])

export function PreviewLayout({ location, children }: { location: PreviewLocation | null; children: ReactNode }) {
  const [tabs, setTabs] = useState<Record<string, Tabs>>({})
  const narrow = useNarrow()
  const saved = useUiStore((s) => s.previewRatio)
  const [draft, setDraft] = useState<number | null>(null)
  const ratio = draft ?? saved
  const key = location && keyOf(location)
  const savedTabs = key ? tabs[key] : undefined
  const seq = useUiStore((s) => s.selectSeq)
  const token = useUiStore((s) => s.focusRequest?.token ?? 0)
  const requested = savedTabs?.selectedAt === seq && savedTabs.focusToken === token
  const current = !narrow || requested ? savedTabs : undefined
  const focus = useRef<HTMLElement | null>(null)
  // Why: 이 함수가 바뀌면 모든 터미널이 다시 마운트된다. 터미널마다 자기 호스트와 작업 폴더를 함께 넘긴다.
  const open = useCallback<OpenPreview>((where, file) => {
    const id = keyOf(where)
    const { selectSeq: selectedAt, focusRequest } = useUiStore.getState()
    if (document.activeElement instanceof HTMLElement && !document.activeElement.closest('[data-file-preview]'))
      focus.current = document.activeElement
    setTabs((prev) => {
      const files = prev[id]?.files ?? []
      const next = files.some((f) => f.rel === file.rel) ? files.map((f) => (f.rel === file.rel ? file : f)) : [...files, file]
      return { ...prev, [id]: { files: next, active: file.rel, selectedAt, focusToken: focusRequest?.token ?? 0 } }
    })
  }, [])

  const move = useCallback((where: PreviewLocation, from: string, to: string | null) => {
    const id = keyOf(where)
    setTabs((prev) => {
      const group = prev[id]
      if (!group) return prev
      const affected = (rel: string) => rel === from || rel.startsWith(`${from}/`)
      const rename = (rel: string) => (to === null ? null : to + rel.slice(from.length))
      const entries = new Map<string, PreviewFile>()
      for (const file of group.files) {
        const rel = affected(file.rel) ? rename(file.rel) : file.rel
        if (rel !== null) entries.set(rel, { ...file, rel })
      }
      const files = [...entries.values()]
      const next = { ...prev }
      if (files.length === 0) delete next[id]
      else next[id] = { ...group, files, active: affected(group.active) ? (rename(group.active) ?? files[0].rel) : group.active }
      return next
    })
  }, [])

  function close(rel: string) {
    if (!key || !current) return
    const i = current.files.findIndex((f) => f.rel === rel)
    const files = current.files.filter((f) => f.rel !== rel)
    const next = { ...tabs }
    if (files.length) {
      const active = current.active === rel ? (files[i] ?? files.at(-1)!).rel : current.active
      next[key] = { ...current, active, files }
    } else {
      delete next[key]
      const prev = focus.current
      requestAnimationFrame(() => {
        if (prev?.isConnected) prev.focus({ preventScroll: true })
      })
    }
    setTabs(next)
  }

  return (
    <OpenPreviewContext.Provider value={open}>
      <MovePreviewContext.Provider value={move}>
        <PreviewLocationContext.Provider value={location}>
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto" inert={!!current && narrow}>
              {children}
            </div>
            {current && location && (
              <>
                {!narrow && (
                  <SplitHandle
                    label="파일 미리보기 크기 조절"
                    dir="row"
                    ratio={ratio}
                    reset={0.6}
                    min={0.3}
                    max={0.8}
                    resize={(value, commit) => {
                      setDraft(commit ? null : value)
                      if (commit) useUiStore.getState().setPreviewRatio(value)
                    }}
                  />
                )}
                <aside
                  aria-label="파일 미리보기"
                  data-file-preview
                  data-file-preview-overlay={narrow || undefined}
                  className="flex min-h-0 min-w-0 shrink-0 flex-col border-l bg-background max-md:absolute max-md:inset-0 max-md:z-30"
                  style={narrow ? undefined : { width: `${(1 - ratio) * 100}%` }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      close(current.active)
                    }
                  }}
                >
                  <PreviewTabs
                    key={key}
                    requested={requested}
                    location={location}
                    tabs={current}
                    select={(file) => open(location, file)}
                    close={close}
                  />
                </aside>
              </>
            )}
          </div>
        </PreviewLocationContext.Provider>
      </MovePreviewContext.Provider>
    </OpenPreviewContext.Provider>
  )
}

function PreviewTabs({
  tabs,
  location,
  select,
  close,
  requested,
}: {
  requested: boolean
  tabs: Tabs
  location: PreviewLocation
  select(file: PreviewFile): void
  close(rel: string): void
}) {
  const uid = useId()
  const gap = useUiStore((s) => s.tabGap)
  const selected = useRef<HTMLButtonElement>(null)
  const { files, active } = tabs
  const index = files.findIndex((f) => f.rel === active)
  const file = files[index]
  useEffect(() => {
    if (requested) selected.current?.focus({ preventScroll: true })
    selected.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active, requested])
  return (
    <>
      <div
        role="tablist"
        aria-label="미리보기 탭"
        className="flex shrink-0 items-center overflow-x-auto border-b bg-muted/50 p-1"
        style={{ gap }}
      >
        {files.map((f, i) => {
          const Icon = imageType(f.rel) ? ImageIcon : FileTextIcon
          return (
            <div
              key={f.rel}
              className={cn('flex max-w-[min(14rem,90%)] shrink-0 items-center rounded', i === index && 'bg-background shadow-sm')}
            >
              <button
                type="button"
                className="flex min-w-0 items-center gap-1 rounded py-1.5 pr-1 pl-2 text-xs hover:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                role="tab"
                id={`${uid}-${i}`}
                ref={i === index ? selected : null}
                aria-selected={i === index}
                aria-controls={`${uid}-panel`}
                tabIndex={i === index ? 0 : -1}
                title={f.rel}
                onClick={() => select(f)}
                onKeyDown={(e) => {
                  const n =
                    e.key === 'ArrowLeft'
                      ? i - 1
                      : e.key === 'ArrowRight'
                        ? i + 1
                        : e.key === 'Home'
                          ? 0
                          : e.key === 'End'
                            ? files.length - 1
                            : null
                  if (n !== null) {
                    e.preventDefault()
                    select(files[(n + files.length) % files.length])
                  } else if (e.key === 'Delete') close(f.rel)
                }}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{nameOf(f.rel)}</span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-6 shrink-0"
                aria-label={`${f.rel} 미리보기 닫기`}
                onClick={() => close(f.rel)}
              >
                <XIcon />
              </Button>
            </div>
          )
        })}
      </div>
      <div id={`${uid}-panel`} role="tabpanel" aria-labelledby={`${uid}-${index}`} className="flex min-h-0 flex-1 flex-col">
        <FileContent key={file.rel} location={location} file={file} select={select} />
      </div>
    </>
  )
}

// Why: 긴 체크리스트나 큰 문서 트리는 원문보다 훨씬 많은 메모리와 DOM 노드를 사용한다.
function largeDocument(text: string) {
  if (text.length > 256 * 1024) return true
  let lines = 1
  for (const c of text) {
    if (c === '\n' && ++lines > 4000) return true
  }
  return false
}

function FileContent({ location, file, select }: { location: PreviewLocation; file: PreviewFile; select(file: PreviewFile): void }) {
  const { tauri } = useDeps()
  const { root, scope } = location
  const { rel, line } = file
  const mime = imageType(rel)
  const format = previewFormat(rel)
  const local = useHost().alias === null && tauri.runtime !== 'remote'
  const browser = useMutation({ mutationFn: () => tauri.openHtmlFile(root, rel), retry: false })
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const [zoom, setZoom] = useState(false)
  const mark = useRef<HTMLElement>(null)
  const result = useQuery({
    queryKey: ['preview', scope, root, rel],
    queryFn: async () => {
      // Why: 기존 호스트의 readImageFile은 작업 폴더 안의 바이너리를 최대 5MiB까지 Base64로 읽는다.
      if (format === 'pdf') return tauri.readImageFile(root, rel)
      if (mime) return `data:${mime};base64,${await tauri.readImageFile(root, rel)}`
      return (await tauri.readTextFile(root, rel)).content
    },
    retry: false,
    gcTime: 0,
  })
  const failed = !result.isError && failedAt === result.dataUpdatedAt
  const large = useMemo(() => {
    if (!format || !['markdown', 'html', 'xml', 'toml', 'yaml'].includes(format)) return false
    return largeDocument(result.data ?? '')
  }, [format, result.data])
  const raw = !format || (format !== 'pdf' && (file.raw ?? (!!line || large)))
  useEffect(() => {
    mark.current?.scrollIntoView?.({ block: 'center' })
  }, [line, result.data, raw])
  return (
    <>
      <div className="@container flex min-w-0 flex-wrap items-center gap-2 border-b px-2 py-1">
        <span className="flex-1 truncate font-mono text-xs text-muted-foreground select-all" title={rel}>
          {rel}
          {line ? `:${line}` : ''}
        </span>
        {format === 'html' && local && result.isSuccess && (
          <Button
            size="sm"
            variant="ghost"
            aria-label="브라우저에서 열기"
            title="브라우저에서 열기 · 원본 파일의 스크립트가 실행될 수 있습니다"
            disabled={browser.isPending}
            onClick={() => browser.mutate()}
          >
            <ExternalLinkIcon />
            <span className="hidden @xs:inline">브라우저에서 열기</span>
          </Button>
        )}
        {format && format !== 'pdf' && result.isSuccess && (
          <Button size="sm" variant="ghost" onClick={() => select({ ...file, raw: !raw })}>
            {raw ? '서식 보기' : '원문 보기'}
          </Button>
        )}
        {mime && (
          <Button size="sm" variant="ghost" onClick={() => setZoom(!zoom)}>
            {zoom ? '맞춤' : '원본 크기'}
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="미리보기 새로고침"
          disabled={result.isFetching}
          onClick={() => void result.refetch()}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      {browser.isError && (
        <p role="alert" className="px-3 py-1 text-sm break-words text-destructive">
          브라우저에서 열 수 없습니다. {String(browser.error)}
        </p>
      )}
      <div
        key={raw ? 'source' : 'formatted'}
        tabIndex={0}
        role="group"
        aria-label="파일 내용"
        className="min-h-0 flex-1 overflow-auto p-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {result.isPending ? (
          <p role="status" className="text-sm">
            불러오는 중…
          </p>
        ) : result.isError || failed ? (
          <p role="alert" className="text-sm break-words text-destructive">
            미리보기를 열 수 없습니다.{' '}
            {failed
              ? '이미지 형식을 확인하세요.'
              : format === 'pdf' && String(result.error).includes('file_too_large')
                ? 'PDF 파일은 5MiB까지 지원합니다.'
                : String(result.error)}
          </p>
        ) : mime ? (
          <img
            alt={nameOf(rel)}
            src={result.data}
            onError={() => setFailedAt(result.dataUpdatedAt)}
            className={cn('mx-auto', zoom ? 'max-w-none' : 'max-h-full max-w-full object-contain')}
          />
        ) : !raw && format ? (
          <PreviewBoundary key={result.dataUpdatedAt} text={format === 'pdf' ? null : result.data}>
            <Suspense
              fallback={
                <p role="status" className="text-sm">
                  서식 불러오는 중…
                </p>
              }
            >
              <FormattedPreview format={format} rel={rel} root={root} text={result.data} />
            </Suspense>
          </PreviewBoundary>
        ) : (
          <>
            {large && !line && file.raw === undefined && (
              <p role="status" className="mb-2 text-sm text-muted-foreground">
                큰 문서라 원문을 먼저 표시합니다. 서식 보기에는 시간이 걸릴 수 있습니다.
              </p>
            )}
            <pre className="w-max min-w-full font-mono text-sm select-text">
              <code>{line ? highlight(result.data, line, mark) : result.data}</code>
            </pre>
          </>
        )}
      </div>
    </>
  )
}

function FormattedPreview({
  format,
  rel,
  root,
  text,
}: {
  format: NonNullable<ReturnType<typeof previewFormat>>
  rel: string
  root: string
  text: string
}) {
  switch (format) {
    case 'markdown':
      return <MarkdownBody body={text} sourceFile={rel} />
    case 'html':
      return <HtmlPreview root={root} rel={rel} text={text} />
    case 'pdf':
      return <PdfPreview base64={text} />
    case 'code':
      return <CodePreview rel={rel} text={text} />
    case 'xml':
    case 'toml':
    case 'yaml':
      return <StructurePreview format={format} text={text} />
    default:
      return <DataPreview format={format} text={text} />
  }
}

class PreviewBoundary extends Component<{ text: string | null; children: ReactNode }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    if (this.props.text === null)
      return (
        <p role="alert" className="text-sm text-destructive">
          PDF를 표시할 수 없습니다.
        </p>
      )
    return (
      <>
        <p role="alert" className="mb-2 text-sm text-muted-foreground">
          서식을 불러올 수 없어 원문을 표시합니다.
        </p>
        <pre className="font-mono text-sm select-text">{this.props.text}</pre>
      </>
    )
  }
}

function highlight(text: string, line: number, mark: React.RefObject<HTMLElement | null>) {
  let start = 0
  for (let i = 1; i < line; i++) {
    start = text.indexOf('\n', start) + 1
    if (start === 0) return text
  }
  const next = text.indexOf('\n', start)
  const end = next < 0 ? text.length : next
  return (
    <>
      {text.slice(0, start)}
      <mark ref={mark} className="bg-amber-300/40 text-inherit">
        {text.slice(start, end)}
      </mark>
      {text.slice(end)}
    </>
  )
}
