/** The ranked file list behind every @: in the editor, and in the voice dock while recording continues. */
import { FilePlus, FileText } from 'lucide-react'
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { createQuietly, editable, ranker, useApp, useNotes, vault } from '../app'
import { basename, dirname, linkTo, safeName } from '../core/markdown'
import type { Ranked } from '../core/ranking'
import type { Note } from '../core/types'
import { cx } from './kit'

export interface PickerHandle {
  key(k: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Tab'): boolean
}

interface Props {
  ref?: Ref<PickerHandle>
  context: string
  query: string
  spoken?: boolean
  excludeId?: string
  /** Rows are taller in the voice dock, where they are tapped with a thumb. */
  roomy?: boolean
  onPick: (link: string, title: string) => void
  onEmpty?: () => void
}

export function MentionPicker({ ref, context, query, spoken, excludeId, roomy, onPick, onEmpty }: Props) {
  const notes = useNotes()
  const weights = useApp((s) => s.settings.weights)
  const showScores = useApp((s) => s.settings.showScores)
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  const rows = useMemo(() => {
    ranker.update(notes)
    return ranker.rank({ context, query, spoken, excludeId, usage: vault.usage, weights, limit: 40 })
  }, [notes, context, query, spoken, excludeId, weights])

  const name = safeName(query)
  const canCreate = !!query.trim() && !spoken && !query.includes('  ') && editable({ spaceId: useApp.getState().spaceId, path: 'x.md' })
  const exact = rows.some((r) => basename(r.note.path).toLowerCase() === name.toLowerCase())
  const offerNew = canCreate && !exact && (rows.length > 0 || query.trim().split(/\s+/).length <= 4)
  const count = rows.length + Number(offerNew)

  useEffect(() => setActive(0), [query, spoken])
  useEffect(() => {
    if (!count) onEmpty?.()
  }, [count, onEmpty])
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const pick = (r: Ranked<Note>) => onPick(linkTo(r.note, notes), basename(r.note.path))
  const make = async () => {
    const current = excludeId ? vault.get(excludeId) : undefined
    const note = await createQuietly(name, current ? dirname(current.path) : '')
    onPick(linkTo(note, vault.inSpace(note.spaceId)), basename(note.path))
  }

  useImperativeHandle(ref, () => ({
    key(k) {
      if (!count) return false
      if (k === 'ArrowDown') setActive((a) => (a + 1) % count)
      else if (k === 'ArrowUp') setActive((a) => (a - 1 + count) % count)
      else if (active < rows.length) pick(rows[active])
      else void make()
      return true
    },
  }))

  const row = (selected: boolean) =>
    cx('flex w-full items-center gap-3 rounded-lg px-2.5 text-left', roomy ? 'min-h-14 py-2' : 'min-h-10 py-1.5 pointer-coarse:min-h-12', selected && 'bg-blue-wash')

  return (
    <div ref={list} role="listbox" aria-label="Link a note" className="p-1">
      {rows.map((r, i) => (
        <button
          key={r.note.id}
          type="button"
          role="option"
          aria-selected={i === active}
          tabIndex={-1}
          // Keeps focus, and the phone keyboard, where they are.
          onPointerDown={(e) => e.pointerType === 'mouse' && e.preventDefault()}
          onPointerMove={(e) => e.pointerType === 'mouse' && setActive(i)}
          onClick={() => pick(r)}
          className={row(i === active)}
        >
          <FileText size={roomy ? 20 : 16} className="shrink-0 text-soft" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{basename(r.note.path)}</span>
            <span className="block truncate text-sm text-soft">
              {dirname(r.note.path) || 'Top level'}
              {r.because.length > 0 && <span className="text-blue"> · {r.because.join(', ')}</span>}
            </span>
          </span>
          {showScores && <Score r={r} />}
        </button>
      ))}
      {offerNew && (
        <button
          type="button"
          role="option"
          aria-selected={active === rows.length}
          tabIndex={-1}
          onPointerDown={(e) => e.pointerType === 'mouse' && e.preventDefault()}
          onClick={() => void make()}
          className={row(active === rows.length)}
        >
          <FilePlus size={16} className="shrink-0 text-soft" />
          <span className="truncate">
            Create “<b>{name}</b>”
          </span>
        </button>
      )}
      {!count && <p className="px-3 py-4 text-soft">No notes to link yet.</p>}
    </div>
  )
}

function Score({ r }: { r: Ranked<Note> }) {
  const parts = [
    ['Recency', r.recency],
    ['Frequency', r.frequency],
    ['Context', r.context],
  ] as const
  return (
    <span className="flex shrink-0 items-center gap-2" title={parts.map(([n, v]) => `${n} ${v.toFixed(2)}`).join(', ')}>
      <span className="flex w-12 flex-col gap-0.5">
        {parts.map(([n, v]) => (
          <span key={n} className="h-1 rounded-full bg-line">
            <span className="block h-1 rounded-full bg-blue" style={{ width: `${v * 100}%` }} />
          </span>
        ))}
      </span>
      <span className="w-8 text-right font-mono text-sm tabular-nums">{r.score.toFixed(2)}</span>
    </span>
  )
}
