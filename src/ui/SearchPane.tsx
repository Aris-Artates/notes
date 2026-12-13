import { FileText, Search } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { openNote, useApp, vault } from '../app'
import { basename, dirname } from '../core/markdown'
import { matchQuery } from '../core/ranking'
import type { Note } from '../core/types'
import { cx } from './kit'

interface Hit {
  note: Note
  score: number
  snippet?: string
}

function search(query: string, notes: Note[]): Hit[] {
  const q = query.trim().toLowerCase()
  if (!q) {
    const touched = (n: Note) => Math.max(vault.usage(n.id)?.lastOpenedAt ?? 0, n.updatedAt)
    return [...notes].sort((a, b) => touched(b) - touched(a)).slice(0, 12).map((note) => ({ note, score: 0 }))
  }
  const terms = q.split(/\s+/)
  const hits: Hit[] = []
  for (const note of notes) {
    const title = matchQuery(q, note.path)
    const body = note.content.toLowerCase()
    const inBody = terms.every((t) => body.includes(t))
    if (!title && !inBody) continue
    let snippet: string | undefined
    if (inBody) {
      const at = body.includes(q) ? body.indexOf(q) : body.indexOf(terms[0])
      const start = Math.max(0, at - 40)
      snippet = (start ? '…' : '') + note.content.slice(start, at + 90).replace(/\s+/g, ' ').trim()
    }
    hits.push({ note, snippet, score: title * 10 + Number(inBody) * (body.includes(q) ? 4 : 2) })
  }
  return hits.sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt).slice(0, 50)
}

/** Full-text search over every space. The palette on a computer, the Search tab on a phone. */
export function SearchPane({ onDone }: { onDone?: () => void }) {
  const version = useApp((s) => s.version)
  const spaces = useApp((s) => s.spaces)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const late = useDeferredValue(query)
  const list = useRef<HTMLUListElement>(null)
  const hits = useMemo(() => {
    void version
    return search(late, vault.all())
  }, [late, version])
  useEffect(() => setActive(0), [late])
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const open = (h?: Hit) => {
    if (!h) return
    openNote(h.note.id)
    onDone?.()
  }
  const place = (n: Note) => [spaces.find((s) => s.id === n.spaceId)?.name, dirname(n.path)].filter(Boolean).join(' / ')
  return (
    <div className="flex h-full min-h-0 flex-col">
      <label className="flex shrink-0 items-center gap-2.5 border-b border-line px-4">
        <Search size={17} className="shrink-0 text-soft" />
        <span className="sr-only">Search all notes</span>
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, hits.length - 1))
            else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0))
            else if (e.key === 'Enter') open(hits[active])
            else return
            e.preventDefault()
          }}
          placeholder="Search all notes"
          className="min-h-13 min-w-0 flex-1 bg-transparent placeholder:text-soft focus:outline-none"
        />
      </label>
      <ul ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {hits.map((h, i) => (
          <li key={h.note.id}>
            <button
              type="button"
              data-active={i === active || undefined}
              onPointerMove={(e) => e.pointerType === 'mouse' && setActive(i)}
              onClick={() => open(h)}
              className={cx('flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left', i === active && 'bg-blue-wash')}
            >
              <FileText size={16} className="mt-1 shrink-0 text-soft" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{basename(h.note.path)}</span>
                <span className="block truncate text-sm text-soft">{h.snippet ?? place(h.note)}</span>
              </span>
            </button>
          </li>
        ))}
        {!hits.length && <li className="px-3 py-6 text-soft">Nothing matches “{late}”.</li>}
      </ul>
    </div>
  )
}
