import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { useEffect, useRef } from 'react'

import { useUiStore } from '../../store/ui'
import { editorTheme, languageFor } from './CodeEditor'

export default function CodePreview({ rel, text }: { rel: string; text: string }) {
  const host = useRef<HTMLDivElement>(null)
  const theme = useUiStore((s) => s.theme)
  const fontSize = useUiStore((s) => s.fontSize)
  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: text,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ 'aria-label': `${rel} 읽기 전용`, tabindex: '0' }),
        lineNumbers(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        ...languageFor(rel),
        ...editorTheme(theme),
      ],
    })
    return () => view.destroy()
  }, [rel, text, theme])
  return <div ref={host} style={{ fontSize }} className="h-full select-text [&_.cm-editor]:h-full" />
}
