import { memo } from 'react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

const REMARK_PLUGINS = [remarkGfm, remarkBreaks]

// Why: 다시 조회하는 동안 본문이 같으면 마크다운을 다시 파싱하지 않는다.
export const IssueMarkdown = memo(function IssueMarkdown({ body, components }: { body: string; components: Components }) {
  return (
    <div className="markdown">
      <Markdown remarkPlugins={REMARK_PLUGINS} components={components} skipHtml>
        {body}
      </Markdown>
    </div>
  )
})
