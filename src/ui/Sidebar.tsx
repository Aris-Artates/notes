import {
  Check, ChevronDown, ChevronRight, CloudOff, Cloud as CloudIcon, FilePlus, Folder, FolderPlus, Laptop, Lock, MoreHorizontal, PanelLeftClose,
  Plus, RefreshCw, Search, CircleHelp, Settings as Cog, Trash2, TriangleAlert, Upload, UserPlus, Users,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import {
  deleteNotes, downloadNote, editable, importFiles, local, moveFolder, moveNote, newNote, openFolder, openModal, openNote, selectSpace, syncNow,
  useApp, useNotes, useSpace, vault,
} from '../app'
import { basename, dirname, joinPath } from '../core/markdown'
import type { Note } from '../core/types'
import { ago, Avatar, cx, IconButton, Menu, usePhone, type MenuItem } from './kit'

interface Dir {
  path: string
  name: string
  dirs: Dir[]
  notes: Note[]
}

function tree(notes: Note[]): Dir {
  const root: Dir = { path: '', name: '', dirs: [], notes: [] }
  const index = new Map([['', root]])
  const at = (path: string): Dir => {
    const known = index.get(path)
    if (known) return known
    const dir: Dir = { path, name: path.split('/').at(-1)!, dirs: [], notes: [] }
    index.set(path, dir)
    at(dirname(path)).dirs.push(dir)
    return dir
  }
  for (const n of notes) at(dirname(n.path)).notes.push(n)
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
  for (const d of index.values()) {
    d.dirs.sort((a, b) => order(a.name, b.name))
    d.notes.sort((a, b) => order(a.path, b.path))
  }
  return root
}

type MenuState = { at: { x: number; y: number }; items: MenuItem[] } | null
const under = (e: React.MouseEvent) => {
  const r = e.currentTarget.getBoundingClientRect()
  return e.type === 'contextmenu' ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom + 4 }
}

export function Sidebar() {
  const space = useSpace()
  const spaces = useApp((s) => s.spaces)
  const user = useApp((s) => s.user)
  const noteId = useApp((s) => s.noteId)
  const notes = useNotes()
  const root = useMemo(() => tree(notes), [notes])
  const [closed, setClosed] = useState<string[]>(() => local.get('closed-folders', []))
  const [menu, setMenu] = useState<MenuState>(null)
  const [over, setOver] = useState<string | null>(null)
  const files = useRef<HTMLInputElement>(null)
  const phone = usePhone()

  const toggle = (path: string) => {
    const id = `${space.id}:${path}`
    const next = closed.includes(id) ? closed.filter((c) => c !== id) : [...closed, id]
    setClosed(next)
    local.set('closed-folders', next)
  }
  const ruled = (scope: 'folder' | 'note', target: string) => space.rules.some((r) => r.scope === scope && r.target === target)
  const owner = space.kind === 'group' && space.role === 'owner'

  const spaceMenu = (e: React.MouseEvent) =>
    setMenu({
      at: under(e),
      items: [
        ...spaces.map((s) => ({
          label: s.name,
          icon: s.id === space.id ? <Check size={16} /> : s.kind === 'group' ? <Users size={16} className="text-soft" /> : <Lock size={16} className="text-soft" />,
          run: () => selectSpace(s.id),
        })),
        { label: 'New group…', icon: <Plus size={16} />, run: () => openModal(user ? { kind: 'new-group' } : { kind: 'signin' }) },
      ],
    })
  const moreMenu = (e: React.MouseEvent) =>
    setMenu({
      at: under(e),
      items: [
        { label: 'New folder…', icon: <FolderPlus size={16} />, run: () => openModal({ kind: 'new-folder', parent: '' }) },
        { label: 'Import Markdown files…', icon: <Upload size={16} />, run: () => files.current?.click() },
        { label: 'Trash', icon: <Trash2 size={16} />, run: () => openModal({ kind: 'trash' }) },
      ],
    })
  const noteMenu = (e: React.MouseEvent, n: Note) => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ at: under(e), items: noteActions(n, owner) })
  }
  const folderMenu = (e: React.MouseEvent, d: Dir) => {
    e.preventDefault()
    e.stopPropagation()
    const ids = vault.inSpace(space.id).filter((n) => n.path.startsWith(`${d.path}/`)).map((n) => n.id)
    setMenu({
      at: under(e),
      items: [
        { label: 'New note here', run: () => void newNote({ folder: d.path }) },
        { label: 'New folder here…', run: () => openModal({ kind: 'new-folder', parent: d.path }) },
        { label: 'Rename or move…', run: () => openModal({ kind: 'move', folder: d.path }) },
        ...(owner ? [{ label: 'Who can edit…', run: () => openModal({ kind: 'access', scope: 'folder', target: d.path, label: d.name }) }] : []),
        { label: 'Delete folder…', danger: true, run: () => openModal({ kind: 'delete', ids, label: `the folder “${d.name}”` }) },
      ],
    })
  }
  const drop = (e: React.DragEvent, folder: string) => {
    e.preventDefault()
    e.stopPropagation()
    setOver(null)
    const [kind, value] = [e.dataTransfer.getData('text/sotto-kind'), e.dataTransfer.getData('text/plain')]
    if (kind === 'note') void moveNote(value, folder)
    else if (kind === 'folder') void moveFolder(value, joinPath(folder, value.split('/').at(-1)!))
  }
  const dropZone = (folder: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('text/sotto-kind')) return
      e.preventDefault()
      e.stopPropagation()
      setOver(folder)
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => drop(e, folder),
  })
  const drag = (kind: string, value: string) => ({
    draggable: !phone,
    onDragStart: (e: React.DragEvent) => {
      e.stopPropagation()
      e.dataTransfer.setData('text/sotto-kind', kind)
      e.dataTransfer.setData('text/plain', value)
    },
  })

  const rowClass = 'group/row flex items-center rounded-lg pr-1 hover:bg-sunk pointer-coarse:min-h-11'
  const more = 'md:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 md:size-7'

  const renderDir = (d: Dir, depth: number): React.ReactNode => {
    const isClosed = closed.includes(`${space.id}:${d.path}`)
    return (
      <li key={d.path} {...dropZone(d.path)}>
        <div className={cx(rowClass, over === d.path && 'bg-blue-wash')} onContextMenu={(e) => folderMenu(e, d)} {...drag('folder', d.path)}>
          <button
            type="button"
            aria-expanded={!isClosed}
            onClick={() => toggle(d.path)}
            style={{ paddingLeft: 8 + depth * 14 }}
            className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg text-left font-semibold"
          >
            <ChevronRight size={14} className={cx('shrink-0 text-soft transition-transform', !isClosed && 'rotate-90')} />
            <span className="truncate">{d.name}</span>
            {ruled('folder', d.path) && <Lock size={12} className="shrink-0 text-soft" aria-label="Has its own access" />}
          </button>
          <IconButton label={`Options for ${d.name}`} className={more} onClick={(e) => folderMenu(e, d)}>
            <MoreHorizontal size={16} />
          </IconButton>
        </div>
        {!isClosed && (
          <ul>
            {d.dirs.map((x) => renderDir(x, depth + 1))}
            {d.notes.map((n) => renderNote(n, depth + 1))}
          </ul>
        )}
      </li>
    )
  }
  const renderNote = (n: Note, depth: number) => (
    <li key={n.id}>
      <div className={cx(rowClass, n.id === noteId && 'bg-blue-wash hover:bg-blue-wash')} onContextMenu={(e) => noteMenu(e, n)} {...drag('note', n.id)}>
        <button
          type="button"
          aria-current={n.id === noteId ? 'page' : undefined}
          onClick={() => openNote(n.id)}
          style={{ paddingLeft: depth ? 28 + depth * 14 : 10 }}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg text-left"
        >
          <span className="truncate">{basename(n.path)}</span>
          {ruled('note', n.id) && <Lock size={12} className="shrink-0 text-soft" aria-label="Has its own access" />}
        </button>
        <IconButton label={`Options for ${basename(n.path)}`} className={more} onClick={(e) => noteMenu(e, n)}>
          <MoreHorizontal size={16} />
        </IconButton>
      </div>
    </li>
  )

  return (
    <nav aria-label="Notes" className="flex h-full flex-col">
      <div className="flex items-center gap-1 px-2 pt-3 pb-1">
        <button type="button" onClick={spaceMenu} aria-haspopup="menu" className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-left text-base font-bold hover:bg-sunk pointer-coarse:min-h-11">
          <span className="truncate">{space.name}</span>
          <ChevronDown size={16} className="shrink-0 text-soft" />
        </button>
        {!phone && (
          <IconButton
            label="Hide notes list"
            onClick={() => {
              useApp.setState({ sidebar: false })
              local.set('sidebar', false)
            }}
          >
            <PanelLeftClose size={17} />
          </IconButton>
        )}
      </div>
      <div className="flex items-center gap-0.5 px-2 pb-2">
        <button
          type="button"
          onClick={() => useApp.setState(phone ? { sheet: 'search' } : { palette: true })}
          className="mr-1 flex min-h-8 flex-1 items-center gap-2 rounded-lg border border-line bg-sheet px-2.5 text-soft hover:text-ink pointer-coarse:min-h-11"
        >
          <Search size={15} /> Search
        </button>
        <IconButton label="New note" onClick={() => void newNote()}>
          <FilePlus size={17} />
        </IconButton>
        <IconButton label="More" onClick={moreMenu}>
          <MoreHorizontal size={17} />
        </IconButton>
      </div>
      {space.kind === 'group' && (
        <div className="flex items-center gap-2 px-4 pb-2 text-sm text-soft">
          <button type="button" onClick={() => openModal({ kind: 'group', spaceId: space.id })} className="flex min-h-8 items-center gap-1.5 hover:text-ink">
            <Users size={15} /> {space.members.length} {space.members.length === 1 ? 'member' : 'members'}
          </button>
          {owner && (
            <button type="button" onClick={() => openModal({ kind: 'invite', spaceId: space.id })} className="ml-auto flex min-h-8 items-center gap-1.5 font-semibold text-blue">
              <UserPlus size={15} /> Invite
            </button>
          )}
        </div>
      )}

      <div className={cx('min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4', over === '' && 'bg-blue-wash')} {...dropZone('')}>
        {notes.length ? (
          <ul>
            {root.dirs.map((d) => renderDir(d, 0))}
            {root.notes.map((n) => renderNote(n, 0))}
          </ul>
        ) : (
          <div className="px-2 py-6 text-soft">
            <Folder size={20} className="mb-2" />
            <p>Nothing here yet.</p>
            {editable({ spaceId: space.id, path: 'x.md' }) && (
              <button type="button" className="mt-1 font-semibold text-blue" onClick={() => void newNote()}>
                Write the first note
              </button>
            )}
          </div>
        )}
      </div>

      <SyncBar />
      <input ref={files} type="file" accept=".md,.markdown,.txt,text/markdown" multiple hidden onChange={(e) => e.target.files && void importFiles(e.target.files).then(() => (e.target.value = ''))} />
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
    </nav>
  )
}

export function noteActions(n: Note, owner: boolean): MenuItem[] {
  return [
    { label: 'Rename or move…', run: () => openModal({ kind: 'move', noteId: n.id }) },
    { label: 'History…', run: () => openModal({ kind: 'history', noteId: n.id }) },
    { label: 'Download .md', run: () => downloadNote(n) },
    ...(owner ? [{ label: 'Who can edit…', run: () => openModal({ kind: 'access', scope: 'note', target: n.id, label: basename(n.path) }) }] : []),
    ...(editable(n) ? [{ label: 'Delete', danger: true, run: () => void deleteNotes([n.id]) }] : []),
  ]
}

function SyncBar() {
  const user = useApp((s) => s.user)
  const sync = useApp((s) => s.sync)
  const folder = useApp((s) => s.folder)
  const text = {
    'signed-out': 'On this device only',
    idle: sync.at ? `Synced ${ago(sync.at)}` : 'Ready to sync',
    syncing: 'Syncing…',
    offline: 'Offline. Saved on this device.',
    paused: 'Auto-sync is off',
    error: 'Could not sync',
  }[sync.status]
  return (
    <div className="border-t border-line p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      {(folder.status === 'needs-permission' || folder.status === 'error') && (
        <button
          type="button"
          title={folder.error}
          onClick={() => void openFolder(true)}
          className="mb-1 flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-semibold text-red hover:bg-sunk"
        >
          <TriangleAlert size={15} className="shrink-0" /> Reconnect the folder “{folder.name}”
        </button>
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => openModal(user ? { kind: 'settings' } : { kind: 'signin' })}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left hover:bg-sunk"
        >
          {user ? <Avatar name={user.name} src={user.avatar} /> : <Laptop size={18} className="shrink-0 text-soft" />}
          <span className="min-w-0">
            <span className="block truncate font-semibold">{user ? user.name : 'Sign in to sync'}</span>
            <span className={cx('block truncate text-sm', sync.status === 'error' ? 'text-red' : 'text-soft')} title={sync.error}>
              {text}
            </span>
          </span>
        </button>
        {user && (
          <IconButton label="Sync now" onClick={() => void syncNow()} disabled={sync.status === 'syncing'}>
            {sync.status === 'offline' ? <CloudOff size={17} /> : sync.status === 'syncing' ? <CloudIcon size={17} /> : <RefreshCw size={16} />}
          </IconButton>
        )}
        <IconButton label="How to use Sotto" onClick={() => openModal({ kind: 'guide' })}>
          <CircleHelp size={17} />
        </IconButton>
        <IconButton label="Settings" onClick={() => openModal({ kind: 'settings' })}>
          <Cog size={17} />
        </IconButton>
      </div>
    </div>
  )
}
