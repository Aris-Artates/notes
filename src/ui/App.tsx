import { ArrowLeftRight, Files, Mic, NotebookPen, Search, X } from 'lucide-react'
import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { dismissToast, newNote, useApp } from '../app'
import { AccessModal, GroupModal, InviteModal, JoinModal, NewGroupModal } from './GroupModals'
import { Button, cx, usePhone } from './kit'
import { LinksPane } from './LinksPane'
import { DeleteModal, HistoryModal, MoveModal, NewFolderModal, TrashModal } from './NoteModals'
import { NoteView } from './NoteView'
import { SearchPane } from './SearchPane'
import { GuideModal } from './GuideModal'
import { OutboxModal, SettingsModal, SignInModal, SignOutModal } from './SettingsModal'
import { Sidebar } from './Sidebar'
import { openVoice, VoiceDock } from './VoiceDock'

export function App() {
  const ready = useApp((s) => s.ready)
  const bootError = useApp((s) => s.bootError)
  const phone = usePhone()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.shiftKey && (e.key === 'k' || e.key === 'o')) useApp.setState((s) => ({ palette: !s.palette }))
      else if (e.altKey && !mod && e.code === 'KeyN') void newNote()
      else if (e.altKey && !mod && e.code === 'KeyV') {
        if (!useApp.getState().voice) openVoice()
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (bootError) {
    return (
      <div className="m-auto max-w-md p-8">
        <h1 className="text-xl font-bold">Sotto can’t open its storage</h1>
        <p className="mt-2 text-soft">
          Notes are kept in this browser’s storage, and it did not answer. Private windows often block it. Try a normal window, or check the
          site’s storage permission.
        </p>
        <p className="mt-3 font-mono text-sm text-soft">{bootError}</p>
      </div>
    )
  }
  if (!ready) return null
  return (
    <>
      {phone ? <Phone /> : <Desktop />}
      <Modals />
      <Toasts />
    </>
  )
}

/** Notes are saved as they are typed, so after a crash a reload loses nothing. */
export class Safety extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="m-auto max-w-md p-8">
        <h1 className="text-xl font-bold">Something broke on this screen</h1>
        <p className="mt-2 mb-5 text-soft">Your notes and any unfinished recording are saved.</p>
        <Button kind="primary" onClick={() => location.reload()}>
          Reload
        </Button>
        <p className="mt-5 font-mono text-sm text-soft">{this.state.error.message}</p>
      </div>
    )
  }
}

function Desktop() {
  const { sidebar, links, voice, palette } = useApp()
  return (
    <div className="flex h-full">
      {sidebar && (
        <aside className="w-68 shrink-0 border-r border-line">
          <Sidebar />
        </aside>
      )}
      <main className="relative min-w-0 flex-1 bg-sheet">
        <NoteView />
        {voice ? (
          <VoiceDock />
        ) : (
          <button
            type="button"
            onClick={openVoice}
            title="Voice capture, Alt+V"
            aria-label="Voice capture"
            className="absolute right-5 bottom-5 grid size-14 place-items-center rounded-full bg-red-fill text-white shadow-float hover:brightness-110"
          >
            <Mic size={24} />
          </button>
        )}
      </main>
      {links && (
        <aside aria-label="Links" className="w-70 shrink-0 overflow-y-auto border-l border-line max-lg:hidden">
          <LinksPane />
        </aside>
      )}
      {palette && <Palette />}
    </div>
  )
}

function Palette() {
  const ref = useRef<HTMLDialogElement>(null)
  const close = () => useApp.setState({ palette: false })
  useEffect(() => {
    ref.current?.showModal()
    ref.current?.querySelector('input')?.focus()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label="Search"
      onCancel={close}
      onMouseDown={(e) => e.target === ref.current && close()}
      className="sheet-in mx-auto mt-[12vh] h-[min(460px,70vh)] w-[min(600px,calc(100%-32px))] overflow-hidden rounded-2xl bg-sheet p-0 text-ink shadow-float"
    >
      <SearchPane onDone={close} />
    </dialog>
  )
}

function Phone() {
  const { sheet, voice, palette } = useApp()
  const setSheet = (s: typeof sheet) => useApp.setState({ sheet: s, palette: false })
  const edge = useRef<{ x: number; y: number } | null>(null)
  const tab = (id: typeof sheet, label: string, icon: ReactNode) => (
    <button
      type="button"
      aria-current={sheet === id ? 'page' : undefined}
      onClick={() => setSheet(sheet === id ? null : id)}
      className={cx(
        'flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-semibold',
        sheet === id ? 'text-blue' : 'text-soft',
      )}
    >
      {icon}
      {label}
    </button>
  )
  return (
    <div
      className="flex h-full flex-col bg-sheet"
      // Swipe in from the left edge to open the notes list.
      onTouchStart={(e) => {
        const t = e.touches[0]
        edge.current = t.clientX < 28 && !sheet ? { x: t.clientX, y: t.clientY } : null
      }}
      onTouchMove={(e) => {
        const t = e.touches[0]
        if (edge.current && t.clientX - edge.current.x > 50 && Math.abs(t.clientY - edge.current.y) < 40) {
          edge.current = null
          setSheet('files')
        }
      }}
    >
      <main className="relative min-h-0 flex-1">
        {sheet === 'search' || palette ? (
          <div className="h-full pt-[env(safe-area-inset-top)]">
            <SearchPane onDone={() => setSheet(null)} />
          </div>
        ) : sheet === 'links' ? (
          <div className="h-full overflow-y-auto pt-[env(safe-area-inset-top)]">
            <LinksPane />
          </div>
        ) : (
          <NoteView />
        )}
      </main>
      <nav
        aria-label="Main"
        className="grid shrink-0 grid-cols-5 items-center border-t border-line bg-paper pb-[env(safe-area-inset-bottom)]"
      >
        {tab('files', 'Notes', <Files size={21} />)}
        {tab('search', 'Search', <Search size={21} />)}
        <button
          type="button"
          aria-label="Voice capture"
          onClick={openVoice}
          className="mx-auto -mt-5 grid size-16 place-items-center rounded-full bg-red-fill text-white shadow-float ring-4 ring-paper"
        >
          <Mic size={27} />
        </button>
        {tab('links', 'Links', <ArrowLeftRight size={21} />)}
        <button
          type="button"
          onClick={() => void newNote()}
          className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-semibold text-soft"
        >
          <NotebookPen size={21} />
          New
        </button>
      </nav>
      {sheet === 'files' && <FilesDrawer onClose={() => setSheet(null)} />}
      {voice && <VoiceDock />}
    </div>
  )
}

/** The notes list on a phone. Follows the finger and closes on a swipe left. */
function FilesDrawer({ onClose }: { onClose: () => void }) {
  const start = useRef<{ x: number; y: number; t: number; mine?: boolean } | null>(null)
  const [x, setX] = useState(0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open], [role=menu]')) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      className="fixed inset-0 z-20 bg-[rgb(10_12_18/0.45)]"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onTouchStart={(e) => void (start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp })}
      onTouchMove={(e) => {
        const s = start.current
        if (!s) return
        const dx = e.touches[0].clientX - s.x
        const dy = e.touches[0].clientY - s.y
        s.mine ??= Math.abs(dx) + Math.abs(dy) > 8 ? Math.abs(dx) > Math.abs(dy) : undefined
        if (s.mine) setX(Math.min(0, dx))
      }}
      onTouchEnd={(e) => {
        const s = start.current
        start.current = null
        if (s?.mine && (x < -90 || (x < -25 && -x / (e.timeStamp - s.t) > 0.5))) onClose()
        else setX(0)
      }}
    >
      <div
        style={x ? { transform: `translateX(${x}px)` } : undefined}
        className="drawer-in h-full w-[86%] max-w-88 touch-pan-y bg-paper pt-[env(safe-area-inset-top)] shadow-float"
      >
        <Sidebar />
      </div>
    </div>
  )
}

function Modals() {
  const modal = useApp((s) => s.modal)
  const close = () => useApp.setState({ modal: null })
  if (!modal) return null
  switch (modal.kind) {
    case 'settings':
      return <SettingsModal onClose={close} />
    case 'guide':
      return <GuideModal onClose={close} />
    case 'signin':
      return <SignInModal onClose={close} />
    case 'signout':
      return <SignOutModal onClose={close} />
    case 'outbox':
      return <OutboxModal onClose={close} />
    case 'join':
      return <JoinModal token={modal.token} onClose={close} />
    case 'new-group':
      return <NewGroupModal onClose={close} />
    case 'group':
      return <GroupModal spaceId={modal.spaceId} onClose={close} />
    case 'invite':
      return <InviteModal spaceId={modal.spaceId} onClose={close} />
    case 'access':
      return <AccessModal scope={modal.scope} target={modal.target} label={modal.label} onClose={close} />
    case 'history':
      return <HistoryModal noteId={modal.noteId} onClose={close} />
    case 'move':
      return <MoveModal noteId={modal.noteId} folder={modal.folder} onClose={close} />
    case 'new-folder':
      return <NewFolderModal parent={modal.parent} onClose={close} />
    case 'delete':
      return <DeleteModal ids={modal.ids} label={modal.label} onClose={close} />
    case 'trash':
      return <TrashModal onClose={close} />
  }
}

function Toasts() {
  const toasts = useApp((s) => s.toasts)
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 flex flex-col items-center gap-2"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto flex max-w-lg items-center gap-2 rounded-xl bg-ink py-1 pr-1 pl-4 text-paper shadow-float"
        >
          <span className="py-1.5">{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="min-h-9 shrink-0 rounded-lg px-2 font-bold underline underline-offset-3"
              onClick={() => {
                t.action!.run()
                dismissToast(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => dismissToast(t.id)}
            className="grid size-9 shrink-0 place-items-center rounded-lg opacity-70 hover:opacity-100"
          >
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  )
}
