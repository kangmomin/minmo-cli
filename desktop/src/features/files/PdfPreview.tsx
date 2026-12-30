import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url'
import { useEffect, useRef, useState } from 'react'

import { Button } from '../../components/ui/button'

GlobalWorkerOptions.workerSrc = workerUrl

export default function PdfPreview({ base64 }: { base64: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [problem, setProblem] = useState('')
  const [number, setNumber] = useState(1)
  const [zoom, setZoom] = useState(100)

  useEffect(() => {
    const assets = new URL('/pdfjs/', window.location.href).href
    const task = getDocument({
      data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
      cMapUrl: assets + 'cmaps/',
      standardFontDataUrl: assets + 'standard_fonts/',
      iccUrl: assets + 'iccs/',
      wasmUrl: assets + 'wasm/',
      useWasm: false,
      maxImageSize: 32 * 1024 * 1024,
    })
    let active = true
    void task.promise.then(
      (document) => {
        if (active) setPdf(document)
      },
      (error: Error) => {
        if (active) setProblem(error.name === 'PasswordException' ? '암호가 필요한 PDF는 미리 볼 수 없습니다.' : 'PDF를 읽을 수 없습니다.')
      },
    )
    return () => {
      active = false
      void task.destroy()
    }
  }, [base64])

  if (problem)
    return (
      <p role="alert" className="text-sm text-destructive">
        {problem}
      </p>
    )
  if (!pdf)
    return (
      <p role="status" className="text-sm">
        PDF 불러오는 중…
      </p>
    )
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center justify-center gap-1 text-xs">
        <Button size="sm" variant="outline" disabled={number <= 1} onClick={() => setNumber(number - 1)}>
          이전
        </Button>
        <span role="status" className="px-1 tabular-nums">
          {number} / {pdf.numPages}쪽
        </span>
        <Button size="sm" variant="outline" disabled={number >= pdf.numPages} onClick={() => setNumber(number + 1)}>
          다음
        </Button>
        <Button size="sm" variant="ghost" aria-label="PDF 축소" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}>
          −
        </Button>
        <Button size="sm" variant="ghost" aria-label="PDF 너비 맞춤" onClick={() => setZoom(100)}>
          {zoom}%
        </Button>
        <Button size="sm" variant="ghost" aria-label="PDF 확대" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}>
          +
        </Button>
      </div>
      <Page key={number} pdf={pdf} number={number} zoom={zoom} />
    </div>
  )
}

function Page({ pdf, number, zoom }: { pdf: PDFDocumentProxy; number: number; zoom: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const target = canvas.current!
    let active = true
    let render: RenderTask | undefined
    void pdf
      .getPage(number)
      .then(async (page) => {
        if (!active) return
        const { width, height } = page.getViewport({ scale: 1 })
        // Why: 문서에서 지정한 용지 크기와 무관하게 한 페이지의 캔버스 메모리를 제한한다.
        const scale = Math.min(2048 / width, 4096 / height)
        const viewport = page.getViewport({ scale })
        target.width = Math.ceil(viewport.width)
        target.height = Math.ceil(viewport.height)
        render = page.render({ canvas: target, viewport })
        await render.promise
        page.cleanup()
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      render?.cancel()
    }
  }, [pdf, number])
  if (failed) return <p role="alert">이 페이지를 표시할 수 없습니다.</p>
  return (
    <div tabIndex={0} className="min-h-0 flex-1 overflow-auto bg-muted">
      <canvas
        ref={canvas}
        role="img"
        aria-label={'PDF ' + number + '쪽'}
        className="mx-auto h-auto max-w-none bg-white"
        style={{ width: zoom + '%' }}
      />
    </div>
  )
}
