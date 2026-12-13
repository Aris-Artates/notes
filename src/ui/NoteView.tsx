import { BookOpen, History, Lock, Mic, MoreHorizontal, PanelLeftOpen, PanelRight, PencilLine } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createQuietly, editable, local, moveNote, newNote, openModal, openNote, useApp, useNote, useNotes, useSpace, vault } from '../app'
import { Editor, type MentionSession } from '../editor/Editor'
import { Reading } from '../editor/Reading'
import { basename, dirname, resolveLink, wordCount } from '../core/markdown'
import { Button, cx, IconButton, Menu, usePhone } from './kit'
import { MentionPicker, type PickerHandle } from './MentionPicker'
import { noteActions } from './Sidebar'
import { openVoice } from './VoiceDock'

export function NoteView() {
  const note = useNote(useApp((s) => s.noteId))
  const space = useSpace()
  const notes = useNotes()
  const mode = useApp((s) => s.mode)
  const sidebar = useApp((s) => s.sidebar)
  const links = useApp((s) => s.links)
  useApp((s) => s.spaces)
  const phone = usePhone()
  const [mention, setMention] = useState<MentionSession | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const picker = useRef<PickerHandle>(null)

  useEffect(() => setMention(null), [note?.id, mode])

  const follow = useCallback(
    async (target: string) => {
      if (!note) return
      const hit = resolveLink(target, vault.inSpace(note.spaceId))
      if (hit) return openNote(hit.id)
      if (!editable(note)) return
      const made = await createQuietly(basename(target), target.includes('/') ? dirname(target) : dirname(note.path))
      openNote(made.id)
    },
    [note],
  )

  const showSidebar = !phone && !sidebar && (
    <IconButton
      label="Show notes list"
      onClick={() => {
        useApp.setState({ sidebar: true })
        local.set('sidebar', true)
      }}
    >
      <PanelLeftOpen size={17} />
    </IconButton>
  )

  if (!note) {
    return (
      <div className="flex h-full flex-col">
        <div className="p-2">{showSidebar}</div>
        <div className="m-auto max-w-sm p-6 text-center">
          <h1 className="text-xl font-bold">No note open</h1>
          <p className="mt-1 mb-5 text-soft">Pick one from the list, write a new one, or say it out loud.</p>
          <div className="flex justify-center gap-2">
            <Button kind="primary" onClick={() => void newNote()}>
              New note
            </Button>
            <Button onClick={openVoice}>
              <Mic size={16} className="text-red" /> Voice note
            </Button>
          </div>
        </div>
      </div>
    )
  }

  const canEdit = editable(note)
  const reading = mode === 'read'
  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-0.5 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1 md:px-3">
        {showSidebar}
        <p className="min-w-0 flex-1 truncate px-2 text-sm text-soft">
          {space.name}
          {dirname(note.path) && ` / ${dirname(note.path).replaceAll('/', ' / ')}`}
        </p>
        {!phone && <span className="px-2 text-sm text-soft tabular-nums">{wordCount(note.content).toLocaleString()} words</span>}
        {!canEdit && (
          <span className="mr-1 flex items-center gap-1.5 rounded-full bg-sunk px-2.5 py-1 text-sm font-semibold">
            <Lock size={13} /> View only
          </span>
        )}
        <IconButton label={reading ? 'Edit' : 'Read'} onClick={() => useApp.setState({ mode: reading ? 'edit' : 'read' })}>
          {reading ? <PencilLine size={17} /> : <BookOpen size={17} />}
        </IconButton>
        {!phone && (
          <IconButton label="History" onClick={() => openModal({ kind: 'history', noteId: note.id })}>
            <History size={17} />
          </IconButton>
        )}
        <IconButton
          label="Note options"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu({ x: r.left, y: r.bottom + 4 })
          }}
        >
          <MoreHorizontal size={17} />
        </IconButton>
        {!phone && (
          <IconButton
            label={links ? 'Hide links' : 'Show links'}
            pressed={links}
            onClick={() => {
              useApp.setState({ links: !links })
              local.set('links', !links)
            }}
          >
            <PanelRight size={17} />
          </IconButton>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        <article className="mx-auto w-full max-w-[720px] px-5 pt-4 md:px-10 md:pt-8">
          <Title key={note.id} id={note.id} name={basename(note.path)} locked={!canEdit} />
          {reading ? (
            <Reading note={note} notes={notes} onFollow={(t) => void follow(t)} />
          ) : (
            <Editor
              note={note}
              readOnly={!canEdit}
              onMention={setMention}
              onMentionKey={(k) => picker.current?.key(k) ?? false}
              onFollow={(t) => void follow(t)}
            />
          )}
        </article>
      </div>

      {mention && <Popover session={mention} picker={picker} noteId={note.id} phone={phone} />}
      {menu && <Menu at={menu} items={noteActions(note, space.kind === 'group' && space.role === 'owner')} onClose={() => setMenu(null)} />}
    </div>
  )
}

function Title({ id, name, locked }: { id: string; name: string; locked: boolean }) {
  const [value, setValue] = useState(name)
  useEffect(() => setValue(name), [name])
  const commit = () => {
    const note = vault.get(id)
    if (!note || value.trim() === name) return setValue(name)
    if (!value.trim()) return setValue(name)
    void moveNote(id, dirname(note.path), value).then(() => setValue(basename(vault.get(id)?.path ?? name)))
  }
  return (
    <input
      aria-label="Note name"
      value={value}
      readOnly={locked}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onFocus={(e) => name.startsWith('Untitled') && e.target.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') setValue(name)
      }}
      className="mb-4 w-full bg-transparent text-sm! font-semibold text-soft focus:text-ink focus:outline-none md:mb-5"
    />
  )
}

/** The @ list at the caret. On a phone it spans the screen and stays above the keyboard. */
function Popover({ session, picker, noteId, phone }: { session: MentionSession; picker: React.RefObject<PickerHandle | null>; noteId: string; phone: boolean }) {
  const height = window.visualViewport?.height ?? innerHeight
  const below = height - session.bottom - 12
  const flip = below < 220 && session.top > below
  const room = Math.min(320, flip ? session.top - 12 : below)
  return (
    <div
      className={cx('fixed z-40 overflow-y-auto overscroll-contain rounded-xl border border-line bg-sheet shadow-float', phone ? 'inset-x-2' : 'w-80')}
      style={{
        left: phone ? undefined : Math.max(8, Math.min(session.x, innerWidth - 336)),
        top: flip ? undefined : session.bottom + 6,
        bottom: flip ? innerHeight - session.top + 6 : undefined,
        maxHeight: room,
      }}
    >
      <MentionPicker ref={picker} context={session.context} query={session.query} excludeId={noteId} onPick={session.pick} onEmpty={session.close} />
    </div>
  )
}
