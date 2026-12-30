// Why: 이슈 탭(#116)은 GitHub 이슈 본문을 마크다운으로 렌더해 읽기 전용으로만 보인다
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import type { IssueTarget } from '@minmo/core'

import { useDeps } from '../../app/deps'
import { Button } from '../../components/ui/button'
import { queryKeys } from '../../lib/queryKeys'
import { isLocalOwner } from '../../store/repos'
import { githubErrorMessage } from '../tree/useTree'

// Why: 링은 box-shadow 라 스크롤하면 자식의 배경(코드·표 머리)에 가려진다 — 내용 위에 그려지는 outline 으로 보인다.
// 포커스 때만 실선 outline 을 둔다(고대비 모드에서도 outline 은 시스템 색으로 남고, 포커스가 없을 때 테두리가 생기지 않는다)
const FOCUS_OUTLINE = 'outline-none focus-visible:outline-solid focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ring'

export function IssueTab({ target }: { target: IssueTarget }) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div ref={ref} tabIndex={0} role="region" aria-label="이슈 본문" className={`h-full overflow-auto p-4 ${FOCUS_OUTLINE}`}>
      {target.number === null ? (
        <p className="text-sm text-muted-foreground">★기타에는 이슈 본문이 없습니다.</p>
      ) : isLocalOwner(target.owner) ? (
        <p className="text-sm text-muted-foreground">로컬 저장소의 작업에는 본문이 없습니다.</p>
      ) : (
        <GitHubIssueBody owner={target.owner} repo={target.repo} number={target.number} focusContent={() => ref.current?.focus()} />
      )}
    </div>
  )
}

function GitHubIssueBody({ owner, repo, number, focusContent }: { owner: string; repo: string; number: number; focusContent(): void }) {
  const { github } = useDeps()
  // Why: GitHub 조회는 자동으로 다시 하지 않는다 — [다시 시도]·트리 [새로고침]으로만 다시 받는다
  const issue = useQuery({
    queryKey: queryKeys.githubIssueBody(owner, repo, number),
    queryFn: () => github.getIssue(owner, repo, number),
    staleTime: Infinity,
    retry: false,
    retryOnMount: false,
  })
  // Why: 이슈 탭을 열 때만 마크다운 모듈을 본문과 함께 요청해 원격 첫 화면의 전송량을 줄인다.
  const [renderer, setRenderer] = useState<typeof import('../files/MarkdownBody') | 'failed' | null>(null)
  useEffect(() => {
    if (renderer !== null) return
    let cancelled = false
    void import('../files/MarkdownBody').then(
      (module) => { if (!cancelled) setRenderer(module) },
      () => { if (!cancelled) setRenderer('failed') },
    )
    return () => { cancelled = true }
  }, [renderer])
  const loading = issue.data === undefined ? !issue.isError || issue.isFetching : !isBlank(issue.data.body) && !renderer
  return (
    <>
      {/* Why: live region 은 미리 접근성 트리에 있어야 바뀐 글자를 읽는다 — 영역은 항상 두고(숨기지 않음, 비면 높이 0) 글자만 바꾼다 */}
      <p role="status" className="text-sm text-muted-foreground">
        {loading ? '불러오는 중…' : ''}
      </p>
      {issue.data === undefined ? (
        issue.isError && (
          <div className="grid justify-items-start gap-3">
            <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">
              {githubErrorMessage(issue.error)}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={issue.isFetching}
              onClick={() => {
                // Why: 조회가 끝나면 버튼이 사라지므로 포커스를 먼저 내용 영역으로 옮겨 잃지 않게 한다
                focusContent()
                void issue.refetch()
              }}
            >
              다시 시도
            </Button>
          </div>
        )
      ) : isBlank(issue.data.body) ? (
        <p className="text-sm text-muted-foreground">본문이 없습니다.</p>
      ) : renderer === 'failed' ? (
        <div className="grid min-w-0 justify-items-start gap-3">
          <p role="alert" className="text-sm text-destructive">본문 서식을 불러오지 못했습니다.</p>
          <Button size="sm" variant="outline" onClick={() => {
            focusContent()
            setRenderer(null)
          }}>
            다시 시도
          </Button>
          <details className="w-full text-sm">
            <summary className="cursor-pointer">원문 보기</summary>
            <pre className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{issue.data.body}</pre>
          </details>
        </div>
      ) : renderer && (
        <renderer.MarkdownBody body={issue.data.body} />
      )}
    </>
  )
}

// Why: 이슈 템플릿의 HTML 주석은 skipHtml 로 숨으므로, 주석만 남은 본문도 빈 본문으로 본다
const isBlank = (body: string) => body.replace(/<!--[\s\S]*?-->/g, '').trim() === ''
