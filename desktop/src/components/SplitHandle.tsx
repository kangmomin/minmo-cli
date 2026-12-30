import { useRef } from 'react'
import type { PointerEvent } from 'react'

type Props = {
  label: string
  dir: 'row' | 'col'
  ratio: number
  rect?: { x: number; y: number; w: number; h: number }
  min?: number
  max?: number
  reset?: number
  resize(value: number, commit: boolean): void
}

export function SplitHandle({ label, dir, ratio, rect = { x: 0, y: 0, w: 1, h: 1 }, min = 0.1, max = 0.9, reset = 0.5, resize }: Props) {
  const drag = useRef<{ id: number; start: number; initial: number; span: number } | null>(null)
  const vertical = dir === 'row'
  const { x, y, w, h } = rect
  const bound = (value: number) => Math.max(min, Math.min(max, value))
  const pct = (v: number) => `${v * 100}%`
  const coord = (event: PointerEvent) => (vertical ? event.clientX : event.clientY)
  function change(e: PointerEvent<HTMLDivElement>, commit: boolean) {
    const move = drag.current
    if (!move || e.pointerId !== move.id) return
    if (commit) drag.current = null
    resize(bound(move.initial + (coord(e) - move.start) / move.span), commit)
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={Math.round(min * 100)}
      aria-valuemax={Math.round(max * 100)}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuetext={`${Math.round(ratio * 100)}%`}
      title={`${label} · 끌기 또는 방향키로 조절 · 두 번 클릭으로 초기화`}
      className="absolute z-20 flex touch-none items-center justify-center outline-none select-none after:bg-border hover:after:bg-ring focus-visible:after:bg-ring active:after:bg-ring aria-[orientation=vertical]:w-2 aria-[orientation=vertical]:-translate-x-1/2 aria-[orientation=vertical]:cursor-col-resize aria-[orientation=vertical]:after:h-full aria-[orientation=vertical]:after:w-0.5 aria-[orientation=horizontal]:h-2 aria-[orientation=horizontal]:-translate-y-1/2 aria-[orientation=horizontal]:cursor-row-resize aria-[orientation=horizontal]:after:h-0.5 aria-[orientation=horizontal]:after:w-full"
      style={
        vertical ? { left: pct(x + w * ratio), top: pct(y), height: pct(h) } : { top: pct(y + h * ratio), left: pct(x), width: pct(w) }
      }
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return
        const box = e.currentTarget.parentElement?.getBoundingClientRect()
        if (!box) return
        const span = vertical ? box.width * w : box.height * h
        if (span < 1) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, start: coord(e), initial: ratio, span }
      }}
      onPointerMove={(e) => change(e, false)}
      onPointerUp={(e) => change(e, true)}
      onLostPointerCapture={() => {
        const move = drag.current
        drag.current = null
        if (move) resize(move.initial, true)
      }}
      onDoubleClick={() => resize(reset, true)}
      onKeyDown={(e) => {
        const delta = e.shiftKey ? 0.01 : 0.05
        const smaller = vertical ? 'ArrowLeft' : 'ArrowUp'
        const bigger = vertical ? 'ArrowRight' : 'ArrowDown'
        const next =
          e.key === smaller
            ? ratio - delta
            : e.key === bigger
              ? ratio + delta
              : e.key === 'Home'
                ? min
                : e.key === 'End'
                  ? max
                  : e.key === 'Enter'
                    ? reset
                    : null
        if (next === null) return
        e.preventDefault()
        resize(bound(next), true)
      }}
    />
  )
}
