import { FolderOpenIcon, PlusIcon } from 'lucide-react'
import { useContext, useId, useState } from 'react'
import type { IssueTarget, SessionKind } from '@minmo/core'

import { useHost } from '../../app/host'
import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { normalizeNickname, useReposStore } from '../../store/repos'
import { useSetupStore } from '../../store/setup'
import { useUiStore } from '../../store/ui'
import { useIssueActions } from '../issue/useWorktree'
import { IssuePickContext } from './issuePick'

const adjectives = ['푸른', '맑은', '빛나는', '고요한', '작은', '포근한', '반짝이는', '가벼운']
const nouns = ['바다', '구름', '숲', '여우', '고래', '별', '달', '새벽']

function createSession(owner: string, repo: string, kind: SessionKind, name: string): IssueTarget {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  const suffix = Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('')
  const title =
    normalizeNickname(name) || `${adjectives[bytes[0] % adjectives.length]} ${nouns[bytes[1] % nouns.length]} ${suffix.slice(-4)}`
  return { owner, repo, key: `${kind}-${suffix}`, number: null, title }
}

export function SessionButtons({ owner, repo, plain }: { owner: string; repo: string; plain: boolean }) {
  const [kind, setKind] = useState<'original' | 'session' | null>(null)
  const host = useHost()
  const actions = useIssueActions()
  const pick = useContext(IssuePickContext)
  const input = useId()
  function open(name: string) {
    if (!kind) return
    const mode = plain ? (kind === 'original' ? 'folder-original' : 'folder') : kind
    const target = createSession(owner, repo, mode, name)
    const id = host.issueId(owner, repo, target.key)
    useReposStore.getState().setSessionName(id, target.title)
    setKind(null)
    const launch = () => {
      useUiStore.getState().setTab('terminal')
      void actions.open(target).then(() => {
        const ui = useUiStore.getState()
        if (!pick && ui.selectedIssueId === id && !ui.startedTerminals[id] && useSetupStore.getState().open[id]?.phase === 'ready')
          ui.openTerminal(id)
      })
    }
    if (pick) pick(id, launch)
    else launch()
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-1 px-1 py-0.5">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-1.5 text-xs"
          aria-label="원본 세션 열기"
          onClick={() => setKind('original')}
        >
          <FolderOpenIcon className="size-3.5" /> 원본
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-1.5 text-xs"
          aria-label="이슈 없는 세션 열기"
          onClick={() => setKind('session')}
        >
          <PlusIcon className="size-3.5" /> 이슈 없는 세션
        </Button>
      </div>
      <Dialog
        open={kind !== null}
        onOpenChange={(v) => {
          if (!v) setKind(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{kind === 'original' ? '원본 세션 열기' : '이슈 없는 세션 열기'}</DialogTitle>
            <DialogDescription>
              {plain
                ? 'Git을 사용하지 않는 폴더입니다. 각 세션은 같은 폴더에서 별도 터미널을 사용합니다.'
                : kind === 'original'
                  ? '원본 폴더에서 작업합니다. 다른 원본 세션과 파일을 공유합니다.'
                  : '이슈를 만들지 않고 새 브랜치와 별도 작업 폴더에서 시작합니다.'}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              open(String(new FormData(e.currentTarget).get('name') ?? ''))
            }}
          >
            <Label htmlFor={input}>세션 이름</Label>
            <Input id={input} name="name" autoComplete="off" placeholder="비워 두면 무작위로 정합니다" maxLength={50} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setKind(null)}>
                취소
              </Button>
              <Button type="submit">세션 열기</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
