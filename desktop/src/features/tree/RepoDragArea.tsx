import { DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, useSensor, useSensors } from '@dnd-kit/core'
import { FolderGit2Icon } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { repoLabelOf, splitFullName, useReposStore } from '../../store/repos'
import { dropRepo } from './repoOrder'
import type { RepoDrop } from './repoOrder'

export function RepoDragArea({ children }: { children: ReactNode }) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  )
  const [label, setLabel] = useState('')
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={({ active }) => {
        const { full } = active.data.current as RepoDrop
        if (full) setLabel(repoLabelOf(useReposStore.getState(), ...splitFullName(full)))
      }}
      onDragCancel={() => setLabel('')}
      onDragEnd={({ active, over }) => {
        setLabel('')
        if (active.data.current && over?.data.current) dropRepo(active.data.current as RepoDrop, over.data.current as RepoDrop)
      }}
    >
      {children}
      {createPortal(
        <DragOverlay dropAnimation={null}>
          {label && (
            <div className="flex items-center gap-1 rounded border bg-popover px-2 py-1 text-sm text-popover-foreground shadow-md">
              <FolderGit2Icon className="size-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  )
}
