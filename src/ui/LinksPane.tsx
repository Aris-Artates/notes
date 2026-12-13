import { useDeferredValue, useMemo } from 'react'
import { openNote, useApp, useNote, useNotes } from '../app'
import { basename, dirname, headings, resolveLink, wikilinks } from '../core/markdown'
import type { Note } from '../core/types'

const plain = (line: string) =>
  line
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/^\s*(?:[#>*+-]+|\d+\.)\s*/, '')
    .replace(/[*_`]/g, '')
    .trim()

export function LinksPane() {
  const note = useDeferredValue(useNote(useApp((s) => s.noteId)))
  const notes = useDeferredValue(useNotes())
  const { back, out, outline } = useMemo(() => {
    if (!note) return { back: [], out: [], outline: [] }
    const back: { note: Note; lines: string[] }[] = []
    for (const n of notes) {
      if (n.id === note.id) continue
      const hits = wikilinks(n.content).filter((l) => resolveLink(l.target, notes)?.id === note.id)
      if (!hits.length) continue
      const text = n.content.split('\n')
      back.push({ note: n, lines: [...new Set(hits.map((h) => plain(text[h.line])))] })
    }
    const out = new Map<string, Note>()
    for (const l of wikilinks(note.content)) {
      const n = resolveLink(l.target, notes)
      if (n && n.id !== note.id) out.set(n.id, n)
    }
    return { back: back.sort((a, b) => b.note.updatedAt - a.note.updatedAt), out: [...out.values()], outline: headings(note.content) }
  }, [note, notes])

  if (!note) return <p className="p-5 text-soft">Open a note to see what links to it.</p>
  return (
    <div className="space-y-6 px-4 py-4">
      <section>
        <h2 className="mb-1.5 px-1 font-bold">Linked from</h2>
        {back.length ? (
          <ul className="space-y-1">
            {back.map((b) => (
              <li key={b.note.id}>
                <button type="button" onClick={() => openNote(b.note.id)} className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-sunk">
                  <span className="block truncate font-semibold text-blue">{basename(b.note.path)}</span>
                  {b.lines.slice(0, 3).map((l) => (
                    <span key={l} className="line-clamp-2 text-sm text-soft">
                      {l}
                    </span>
                  ))}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-1 text-sm text-soft">No notes link here yet. Type @ in another note to add one.</p>
        )}
      </section>
      {out.length > 0 && (
        <section>
          <h2 className="mb-1.5 px-1 font-bold">Links to</h2>
          <ul>
            {out.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => openNote(n.id)}
                  className="flex min-h-8 w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left hover:bg-sunk pointer-coarse:min-h-11"
                >
                  <span className="truncate font-semibold text-blue">{basename(n.path)}</span>
                  <span className="truncate text-sm text-soft">{dirname(n.path)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {outline.length > 1 && (
        <section>
          <h2 className="mb-1.5 px-1 font-bold">Outline</h2>
          <ul className="text-soft">
            {outline.map((h) => (
              <li key={h.line} className="truncate py-0.5 pr-2" style={{ paddingLeft: 8 + (h.level - 1) * 12 }}>
                {plain(h.text)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
