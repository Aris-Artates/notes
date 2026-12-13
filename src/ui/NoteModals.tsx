import { useEffect, useMemo, useState } from 'react'
import { cloud, deleteNotes, editable, message, moveFolder, moveNote, newNote, openNote, useApp, useNotes, vault } from '../app'
import { diffLines } from '../core/diff'
import { basename, dirname, joinPath, safeFolder } from '../core/markdown'
import type { Revision } from '../core/types'
import { ago, Button, cx, inputClass, Modal } from './kit'

const REASON: Record<Revision['reason'], string> = {
  edit: 'Earlier version',
  conflict: 'Lost to a newer edit',
  delete: 'Before deletion',
  restore: 'Before a restore',
  external: 'Before a change in the folder',
}

export function HistoryModal({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  const note = vault.get(noteId)
  const user = useApp((s) => s.user)
  const [revs, setRevs] = useState<Revision[]>()
  const [open, setOpen] = useState<Revision>()
  const [partial, setPartial] = useState(false)
  useEffect(() => {
    void (async () => {
      const mine = await vault.revisions(noteId)
      setRevs(mine)
      setOpen(mine[0])
      if (!user) return
      try {
        const theirs = await cloud.revisions(noteId)
        // The same version is often saved both here and on the server.
        const seen = new Set<string>()
        const all = [...theirs, ...mine].filter((r) => {
          const k = `${r.updatedAt}:${r.content}`
          return !seen.has(k) && seen.add(k)
        })
        all.sort((a, b) => b.updatedAt - a.updatedAt)
        setRevs(all)
        setOpen(all[0])
      } catch {
        setPartial(true)
      }
    })()
  }, [noteId, user])
  if (!note) return null
  const lines = open ? diffLines(open.content, note.content) : []
  return (
    <Modal
      title={`History of ${basename(note.path)}`}
      wide
      onClose={onClose}
      footer={
        open && editable(note) && open.content !== note.content ? (
          <Button
            kind="primary"
            onClick={() => {
              void vault.restoreRevision(noteId, open)
              onClose()
            }}
          >
            Restore this version
          </Button>
        ) : undefined
      }
    >
      {partial && <p className="mb-3 text-sm text-soft">Showing versions saved on this device. The server could not be reached.</p>}
      {revs && !revs.length && (
        <p className="text-soft">No earlier versions yet. One is saved when you start editing, and whenever two devices disagree.</p>
      )}
      {!!revs?.length && (
        <div className="grid gap-4 md:grid-cols-[210px_1fr]">
          <ul className="max-md:flex max-md:gap-1 max-md:overflow-x-auto">
            {revs.map((r) => (
              <li key={r.id} className="max-md:shrink-0">
                <button
                  type="button"
                  aria-pressed={r === open}
                  onClick={() => setOpen(r)}
                  className={cx('w-full rounded-lg px-2.5 py-1.5 text-left', r === open ? 'bg-blue-wash' : 'hover:bg-sunk')}
                >
                  <span className="block font-semibold">{ago(r.updatedAt)}</span>
                  <span className="block text-sm text-soft">
                    {REASON[r.reason]}
                    {r.deviceName && `, ${r.deviceName}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0">
            <p className="mb-2 text-sm text-soft">What changed from this version to the current one.</p>
            <div className="rounded-lg border border-line py-2 font-mono text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {lines.map((l, i) => (
                <div
                  key={i}
                  className={cx(
                    'min-h-[1.6em] px-3',
                    l.kind === 'add' && 'bg-blue-wash text-blue',
                    l.kind === 'cut' && 'bg-red-wash text-red',
                  )}
                >
                  {l.kind === 'add' ? '+ ' : l.kind === 'cut' ? '− ' : '  '}
                  {l.text}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}

export function MoveModal({ noteId, folder, onClose }: { noteId?: string; folder?: string; onClose: () => void }) {
  const note = noteId ? vault.get(noteId) : undefined
  const from = note ? note.path : folder!
  const notes = useNotes()
  const [name, setName] = useState(note ? basename(from) : from.split('/').at(-1)!)
  const [dir, setDir] = useState(dirname(from))
  const folders = useMemo(() => {
    const all = new Set<string>()
    for (const n of notes) for (let d = dirname(n.path); d; d = dirname(d)) all.add(d)
    return [...all].filter((d) => !folder || !`${d}/`.startsWith(`${folder}/`)).sort()
  }, [notes, folder])
  const go = () => {
    if (!name.trim()) return
    if (note) void moveNote(note.id, dir, name)
    else void moveFolder(from, joinPath(safeFolder(dir), name.replaceAll('/', ' ')))
    onClose()
  }
  return (
    <Modal
      title={note ? 'Rename or move note' : 'Rename or move folder'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" onClick={go} disabled={!name.trim()}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <label className="block">
          <span className="mb-1 block font-semibold">Name</span>
          <input data-autofocus className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block font-semibold">Folder</span>
          <input className={inputClass} list="folders" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="Top level" />
          <span className="mt-1 block text-sm text-soft">
            Use / for a folder inside a folder. New folders are created. Links to the note keep working.
          </span>
        </label>
        <datalist id="folders">
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

export function NewFolderModal({ parent, onClose }: { parent: string; onClose: () => void }) {
  const [name, setName] = useState('')
  const go = () => {
    if (!name.trim()) return
    void newNote({ folder: safeFolder(joinPath(parent, name)) })
    onClose()
  }
  return (
    <Modal
      title={parent ? `New folder in ${parent.split('/').at(-1)}` : 'New folder'}
      onClose={onClose}
      footer={
        <Button kind="primary" onClick={go} disabled={!name.trim()}>
          Create folder
        </Button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <label className="block">
          <span className="mb-1 block font-semibold">Name</span>
          <input data-autofocus className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
          <span className="mt-1 block text-sm text-soft">
            It starts with one empty note, because folders exist only while something is in them.
          </span>
        </label>
      </form>
    </Modal>
  )
}

export function DeleteModal({ ids, label, onClose }: { ids: string[]; label: string; onClose: () => void }) {
  return (
    <Modal
      title={`Delete ${label}?`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="danger"
            onClick={() => {
              void deleteNotes(ids)
              onClose()
            }}
          >
            Delete {ids.length} {ids.length === 1 ? 'note' : 'notes'}
          </Button>
        </>
      }
    >
      <p>The notes go to the trash on all your devices. You can restore them from there.</p>
    </Modal>
  )
}

export function TrashModal({ onClose }: { onClose: () => void }) {
  useApp((s) => s.version)
  const spaceId = useApp((s) => s.spaceId)
  const [error, setError] = useState('')
  const notes = vault.trash(spaceId)
  return (
    <Modal title="Trash" onClose={onClose}>
      {error && <p className="mb-2 text-red">{error}</p>}
      {!notes.length && <p className="text-soft">The trash is empty.</p>}
      <ul>
        {notes.map((n) => (
          <li key={n.id} className="flex items-center gap-3 border-t border-line py-2 first:border-0">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{basename(n.path)}</span>
              <span className="block truncate text-sm text-soft">
                Deleted {ago(n.updatedAt)}
                {dirname(n.path) && ` from ${dirname(n.path)}`}
              </span>
            </span>
            {editable(n) && (
              <Button
                onClick={() =>
                  vault.restore(n.id).then(
                    () => {
                      openNote(n.id)
                      onClose()
                    },
                    (e) => setError(message(e)),
                  )
                }
              >
                Restore
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  )
}
