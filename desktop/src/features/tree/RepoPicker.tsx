import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { useId, useState } from 'react'

import type { GitHubOwner } from '@minmo/core'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { LOCAL_OWNER, repoKey, repoLabelOf, splitFullName, useReposStore } from '../../store/repos'
import { githubErrorMessage, useOwners, useRepos } from './useTree'

type Toggle = (full: string, on: boolean) => void
const has = (sel: string[], full: string) => sel.some((s) => s.toLowerCase() === full.toLowerCase())

export function RepoPicker({ sel, toggle, exclude }: { sel: string[]; toggle: Toggle; exclude?: string }) {
  const uid = useId()
  const local = useReposStore((s) => s.local)
  const nicknames = useReposStore((s) => s.nicknames)
  const added = useReposStore((s) => s.added)
  const owners = useOwners()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const labelOf = (full: string) => {
    const [o, r] = splitFullName(full)
    return o === LOCAL_OWNER ? repoLabelOf({ local, nicknames }, o, r) : full
  }
  const matches = (full: string) =>
    full.toLowerCase() !== exclude &&
    (q === '' || [full, labelOf(full), nicknames[repoKey(...splitFullName(full))] ?? ''].some((n) => n.toLowerCase().includes(q)))
  const localRepos = Object.keys(local).map((rid) => `${LOCAL_OWNER}/${rid}`)
  const foreign = added

  return (
    <div className="grid gap-2">
      <Label htmlFor={`${uid}-q`}>저장소 검색</Label>
      <Input id={`${uid}-q`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="이름·별칭 일부" spellCheck={false} />
      <div
        className="max-h-80 overflow-y-auto rounded border p-1"
        role="group"
        aria-label={exclude ? '복사할 저장소' : '그룹에 넣을 저장소'}
      >
        {!exclude && sel.length > 0 && q === '' && (
          <PickSection title={`고른 저장소 (${sel.length})`} items={sel} sel={sel} toggle={toggle} labelOf={labelOf} />
        )}
        {localRepos.some(matches) && (
          <PickSection title="로컬 저장소" items={localRepos.filter(matches)} sel={sel} toggle={toggle} labelOf={labelOf} />
        )}
        {owners.isLoading && <p className="p-2 text-xs text-muted-foreground">조직 불러오는 중…</p>}
        {owners.isError && <p className="p-2 text-xs text-destructive">{githubErrorMessage(owners.error)}</p>}
        {owners.data?.map((o) => (
          <OwnerPicker key={o.login} owner={o} sel={sel} toggle={toggle} query={q} exclude={exclude} />
        ))}
        {foreign.some(matches) && (
          <PickSection title="직접 추가한 저장소" items={foreign.filter(matches)} sel={sel} toggle={toggle} labelOf={labelOf} />
        )}
      </div>
    </div>
  )
}

function PickSection(props: { title: string; items: string[]; sel: string[]; toggle: Toggle; labelOf(full: string): string }) {
  return (
    <div className="py-0.5">
      <p className="px-1 py-0.5 text-xs font-medium text-muted-foreground">{props.title}</p>
      <div className="ml-3 grid gap-0.5">
        {props.items.map((full) => (
          <PickRow key={full} full={full} label={props.labelOf(full)} checked={has(props.sel, full)} toggle={props.toggle} />
        ))}
      </div>
    </div>
  )
}

function PickRow({ full, label, checked, toggle }: { full: string; label: string; checked: boolean; toggle: Toggle }) {
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <input id={id} type="checkbox" className="size-4 accent-primary" checked={checked} onChange={(e) => toggle(full, e.target.checked)} />
      <Label htmlFor={id} className="font-normal" title={full}>
        {label}
      </Label>
    </div>
  )
}

function OwnerPicker({
  owner,
  sel,
  toggle,
  query,
  exclude,
}: {
  exclude?: string
  owner: GitHubOwner
  sel: string[]
  toggle: Toggle
  query: string
}) {
  const [open, setOpen] = useState(false)
  const expanded = open || query !== ''
  const repos = useRepos(owner, expanded)
  const nicknames = useReposStore((s) => s.nicknames)
  const shown = (repos.data ?? []).filter(
    (r) =>
      repoKey(r.owner, r.name) !== exclude &&
      (query === '' || [r.name, r.owner, nicknames[repoKey(r.owner, r.name)] ?? ''].some((n) => n.toLowerCase().includes(query))),
  )
  if (query !== '' && repos.data && shown.length === 0) return null

  return (
    <div className="py-0.5">
      <div className="flex items-center gap-1">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`${owner.login} 저장소 ${expanded ? '접기' : '펼치기'}`}
          aria-expanded={expanded}
          onClick={() => setOpen(!open)}
        >
          {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
        <span className="text-sm font-medium">{owner.login}</span>
      </div>
      {expanded && (
        <div className="ml-9 grid gap-0.5">
          {repos.isLoading && <p className="text-xs text-muted-foreground">불러오는 중…</p>}
          {repos.isError && <p className="text-xs text-destructive">{githubErrorMessage(repos.error)}</p>}
          {shown.map((r) => {
            const full = `${r.owner}/${r.name}`
            return (
              <PickRow
                key={r.name}
                full={full}
                label={nicknames[repoKey(r.owner, r.name)] ?? r.name}
                checked={has(sel, full)}
                toggle={toggle}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
