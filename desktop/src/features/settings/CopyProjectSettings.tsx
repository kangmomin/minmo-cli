import { useQuery } from '@tanstack/react-query'
import { CopyIcon } from 'lucide-react'
import { useState } from 'react'

import type { SettingsRecord } from '@minmo/api-client'
import { useDeps } from '../../app/deps'
import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { queryKeys } from '../../lib/queryKeys'
import { repoKey, repoLabelOf, splitFullName, useReposStore } from '../../store/repos'
import { RepoPicker } from '../tree/RepoPicker'

interface Props {
  owner: string
  repo: string
  disabled: boolean
  onCopy(record: SettingsRecord): void
}

export function CopyProjectSettings({ owner, repo, disabled, onCopy }: Props) {
  const { api } = useDeps()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [copied, setCopied] = useState('')
  const [fromOwner, fromRepo] = selected ? splitFullName(selected) : ['', '']
  const source = { kind: 'project' as const, owner: fromOwner, repo: fromRepo }
  const label = useReposStore((s) => selected && repoLabelOf(s, fromOwner, fromRepo))
  const values = useQuery({
    queryKey: queryKeys.settings(source),
    queryFn: () => api.getSettings(source),
    enabled: open && !!selected,
    retry: false,
    staleTime: 0,
  })
  return (
    <div className="grid gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={disabled}
        onClick={() => {
          setSelected('')
          setOpen(true)
        }}
      >
        <CopyIcon /> 다른 저장소 설정 가져오기
      </Button>
      {copied && (
        <p role="status" className="text-xs text-muted-foreground">
          {copied}에서 가져왔습니다. 스크립트와 경로를 확인한 뒤 저장하세요.
        </p>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-auto">
          <DialogHeader>
            <DialogTitle>다른 저장소 설정 가져오기</DialogTitle>
            <DialogDescription>
              브랜치, 작업 폴더 경로, 생성 후 스크립트, 부분 체크아웃과 무시된 파일 설정을 입력란에 복사합니다. 상속 항목은 현재 저장소의
              상위 설정을 따릅니다. 원본 경로와 별칭, 연결 호스트는 유지됩니다.
            </DialogDescription>
          </DialogHeader>
          <RepoPicker sel={selected ? [selected] : []} exclude={repoKey(owner, repo)} toggle={(full, on) => setSelected(on ? full : '')} />
          {selected && (
            <p className="truncate text-sm" title={selected}>
              선택한 저장소 · {label}
            </p>
          )}
          {selected && values.isError && (
            <p role="alert" className="text-sm text-destructive">
              설정을 불러올 수 없습니다. 연결 상태를 확인하세요.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              취소
            </Button>
            <Button
              type="button"
              disabled={disabled || !selected || !values.data || values.isFetching || values.isError}
              onClick={() => {
                if (!values.data || !selected) return
                onCopy(values.data)
                setCopied(label)
                setOpen(false)
              }}
            >
              가져오기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
