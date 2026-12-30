import type { KeyboardEvent } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'

import { useReposStore } from '../../store/repos'
import { useUiStore } from '../../store/ui'

export type RepoList = { type: 'org' | 'group'; id: string; items: string[] }
export type RepoDrop = { list: RepoList; full?: string }

export const orgListId = (hostId: string, owner: string) => JSON.stringify([hostId, owner.toLowerCase()])

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function orderRepos<T extends { repo: { owner: string; name: string } }>(items: T[], order: string[] | undefined): T[] {
  if (!order?.length) return items
  const ranks = new Map(order.map((key, i) => [key.toLowerCase(), i]))
  const rank = ({ repo }: T) => ranks.get(`${repo.owner}/${repo.name}`.toLowerCase()) ?? order.length
  return [...items].sort((a, b) => rank(a) - rank(b))
}

function put(items: string[], full: string, over?: string): string[] {
  const index = over ? items.findIndex((k) => same(k, over)) : -1
  const next = items.filter((k) => !same(k, full))
  next.splice(index < 0 ? next.length : index, 0, full)
  return next
}

export function canDrop(source: RepoDrop, target: RepoDrop) {
  return !!source.full && (target.list.type === 'group' || (source.list.type === 'org' && source.list.id === target.list.id))
}

export function dropRepo(source: RepoDrop, target: RepoDrop) {
  const { full, list } = source
  if (!full || !canDrop(source, target)) return
  const { groups, repoOrder } = useReposStore.getState()
  if (target.list.type === 'org') {
    if (!target.full || same(full, target.full)) return
    const visible = new Set(target.list.items.map((k) => k.toLowerCase()))
    const next = put(target.list.items, full, target.full)
    let i = 0
    const saved = (repoOrder[list.id] ?? []).map((k) => (visible.has(k.toLowerCase()) ? next[i++] : k))
    useReposStore.setState({ repoOrder: { ...repoOrder, [list.id]: [...saved, ...next.slice(i)] } })
    return
  }

  const id = target.list.id
  const group = groups[id]
  if (!group) return
  const next = { ...groups }
  if (list.type === 'group' && list.id !== id) {
    const prev = groups[list.id]
    if (!prev || !prev.repos.some((k) => same(k, full))) return
    next[list.id] = { ...prev, repos: prev.repos.filter((k) => !same(k, full)) }
  }
  const existing = group.repos.find((k) => same(k, full))
  const repos = existing && list.id !== id ? group.repos : put(group.repos, existing ?? full, target.full)
  next[id] = { ...group, repos }
  useReposStore.setState({ groups: next })
  useUiStore.getState().setExpanded(`group:${id}`, true)
}

export function useRepoDrag(list: RepoList | undefined, full: string) {
  const id = JSON.stringify([list?.type, list?.id, full])
  const data = { list, full }
  const drag = useDraggable({ id, data, disabled: !list })
  const drop = useDroppable({ id, data, disabled: !list })
  const over =
    drop.isOver && drop.active?.data.current && !drag.isDragging && list && canDrop(drop.active.data.current as RepoDrop, { full, list })
  return {
    header: { ref: drop.setNodeRef, 'data-repo-over': over || undefined, 'data-dragging': drag.isDragging || undefined },
    handle: list
      ? {
          ref: drag.setNodeRef,
          ...drag.listeners,
          'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
          title: '끌어서 순서 변경 또는 그룹에 넣기 · Alt + ↑/↓',
          onKeyDown: (event: KeyboardEvent) => {
            if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
            event.preventDefault()
            const i = list.items.findIndex((k) => same(full, k))
            const over = list.items[i + (event.key === 'ArrowUp' ? -1 : 1)]
            if (over) dropRepo({ list, full }, { list, full: over })
          },
        }
      : {},
  }
}
