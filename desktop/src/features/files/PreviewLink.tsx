import { useContext } from 'react'
import type { ReactNode } from 'react'

import { findFiles, localLinkFile, OpenPreviewContext, previewFile, PreviewLocationContext } from './filePreview'
import type { PreviewFile } from './filePreview'

function LinkButton({ file, children }: { file: PreviewFile; children: ReactNode }) {
  const open = useContext(OpenPreviewContext)
  const location = useContext(PreviewLocationContext)
  if (!open || !location) return <span>{children}</span>
  return (
    <button
      type="button"
      className="cursor-pointer text-left text-primary underline underline-offset-2 hover:decoration-2"
      title={`${file.externalPath ?? file.rel} · 사이드 탭에서 열기`}
      onClick={() => open(location, file)}
    >
      {children}
    </button>
  )
}

export function PreviewLink({ href, children, sourceFile }: { href?: string; children: ReactNode; sourceFile?: string }) {
  const location = useContext(PreviewLocationContext)
  const parse = sourceFile && /^(?:[a-z]:)?[/]/i.test(sourceFile) ? localLinkFile : previewFile
  const file = location && href && parse(location.root, href, true, sourceFile)
  return file ? <LinkButton file={file}>{children}</LinkButton> : <span>{children}</span>
}

export function PreviewText({ text }: { text: string }) {
  const location = useContext(PreviewLocationContext)
  if (!location) return text
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, text: label, file } of findFiles(text, location.root)) {
    parts.push(
      text.slice(from, start),
      <LinkButton key={start} file={file}>
        {label}
      </LinkButton>,
    )
    from = start + label.length
  }
  return (
    <>
      {parts}
      {text.slice(from)}
    </>
  )
}
