/** Voice capture: talk, and tap what each part is. Laid out so every control sits under the thumb. */
import { AtSign, Heading1, Heading2, List, Mic, Pause, Pilcrow, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { editable, openModal, placeVoice, saveSettings, toast, useApp, useNote, vault } from '../app'
import { basename } from '../core/markdown'
import * as C from '../voice/composer'
import { ENGINES, useVoice } from '../voice/useVoice'
import { Button, cx, IconButton, usePhone } from './kit'
import { MentionPicker, type PickerHandle } from './MentionPicker'

const TYPES: { type: C.BlockType; label: string; mark: string; icon: ReactNode }[] = [
  { type: 'title', label: 'Title', mark: '#', icon: <Heading1 size={22} /> },
  { type: 'header', label: 'Header', mark: '##', icon: <Heading2 size={22} /> },
  { type: 'paragraph', label: 'Paragraph', mark: '', icon: <Pilcrow size={20} /> },
  { type: 'bullet', label: 'Bullet', mark: '-', icon: <List size={22} /> },
]

export function VoiceDock() {
  const voice = useApp((s) => s.voice)!
  const noteId = useApp((s) => s.noteId)
  const engineChoice = useApp((s) => s.settings.engine)
  const note = useNote(noteId)
  const v = useVoice()
  const phone = usePhone()
  const dock = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const picker = useRef<PickerHandle>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)

  const canInsert = !!note && editable(note)
  const target = canInsert ? voice.target : 'new'
  const { draft } = v
  const active = draft.blocks[draft.blocks.length - 1]
  const spoken = C.spokenQuery(draft)

  useEffect(() => {
    void v.start()
    dock.current?.focus({ preventScroll: true })
    // Opening the dock is the "start talking" gesture; afterwards the mic button decides.
  }, [])
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [draft, draft.mentionOpen])
  useEffect(() => setFilter(''), [draft.mentionOpen])

  const shut = () => useApp.setState({ voice: null })
  const finish = async () => {
    setBusy(true)
    await v.stop()
    const d = C.cancelMention(v.latest())
    const md = C.toMarkdown(d)
    if (md) {
      await placeVoice(md, target, C.suggestName(d))
      toast(target === 'note' ? `Added to ${basename(note!.path)}.` : 'Saved as a new note.')
    }
    v.clear()
    shut()
  }
  const discard = async () => {
    const kept = C.cancelMention(v.latest())
    await v.stop()
    v.clear()
    shut()
    if (C.hasContent(kept)) {
      toast('Recording discarded.', {
        label: 'Save as note',
        run: () => void placeVoice(C.toMarkdown(kept), 'new', C.suggestName(kept)),
      })
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if (e.key === 'Escape' && draft.mentionOpen) {
        e.preventDefault()
        return v.cancelMention()
      }
      const n = e.altKey && !e.ctrlKey && !e.metaKey ? Number(/^Digit([1-5])$/.exec(e.code)?.[1]) : 0
      if (!n) return
      e.preventDefault()
      if (n === 5) v.openMention()
      else v.setType(TYPES[n - 1].type)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const words = C.toMarkdown(draft)
  return (
    <section
      ref={dock}
      tabIndex={-1}
      aria-label="Voice capture"
      className={cx(
        'sheet-in z-30 flex flex-col border-line bg-sheet shadow-float outline-none',
        phone
          ? 'fixed inset-x-0 bottom-0 h-[88dvh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)]'
          : 'absolute bottom-5 left-1/2 max-h-[min(620px,calc(100%-40px))] w-[min(660px,calc(100%-32px))] -translate-x-1/2 rounded-2xl border',
      )}
    >
      <header className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-2">
        <span role="status" className={cx('flex items-center gap-2 font-semibold', v.recording ? 'text-red' : 'text-soft')}>
          <span className={cx('size-2 rounded-full', v.recording ? 'bg-red' : 'bg-soft/50')} />
          {{ idle: 'Paused', starting: 'Starting…', listening: 'Listening', stopping: 'Finishing…' }[v.status]}
        </span>
        <select
          aria-label="Where this goes"
          value={target}
          onChange={(e) => useApp.setState({ voice: { target: e.target.value as 'note' | 'new' } })}
          className="ml-auto min-h-9 min-w-0 max-w-56 truncate rounded-lg bg-transparent px-1.5 text-sm text-soft hover:bg-sunk hover:text-ink pointer-coarse:min-h-11"
        >
          {canInsert && <option value="note">Into {basename(note.path)}</option>}
          <option value="new">Into a new note</option>
        </select>
        <IconButton label="Discard recording" onClick={() => void discard()}>
          <X size={18} />
        </IconButton>
      </header>

      <div className="min-h-24 flex-1 overflow-y-auto overscroll-contain px-4 pb-3">
        {v.needsSignIn && (
          <div className="mb-3 rounded-lg bg-blue-wash px-3 py-2.5">
            <p>Sign in to use Whisper. It turns speech into text on the server, for signed-in people only.</p>
            <Button kind="primary" className="mt-2" onClick={() => openModal({ kind: 'signin' })}>
              Sign in
            </Button>
          </div>
        )}
        {v.error && (
          <div role="alert" className="mb-3 rounded-lg bg-red-wash px-3 py-2.5">
            {v.error}{' '}
            <button type="button" className="font-semibold underline" onClick={() => openModal({ kind: 'settings' })}>
              Change voice engine
            </button>
          </div>
        )}
        <ol className="space-y-1">
          {draft.blocks.map((b) => {
            const live = b === active
            if (!live && C.isEmpty(b)) return null
            return (
              <Row
                key={b.id}
                block={b}
                {...C.splitProvisional(draft, b)}
                live={live}
                recording={v.recording}
                level={v.level}
                editing={editing === b.id}
                onEdit={(on) => setEditing(on ? b.id : null)}
                onSave={(text) => v.edit(b.id, text)}
                onConvert={(t) => v.convert(b.id, t)}
                onRemove={() => v.remove(b.id)}
              />
            )
          })}
        </ol>
        <div ref={end} />
      </div>

      {draft.mentionOpen ? (
        <div className={cx('sheet-in flex min-h-0 shrink-0 flex-col border-t border-line', phone ? 'h-[46dvh]' : 'h-72')}>
          <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
            <AtSign size={18} className="shrink-0 text-blue" />
            <input
              aria-label="Filter notes"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                const k = e.key
                if ((k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter') && picker.current?.key(k)) e.preventDefault()
              }}
              placeholder={spoken ? `Heard “${spoken}”` : v.recording ? 'Say or type a note’s name' : 'Type a note’s name'}
              // On a phone this would raise the keyboard over the list, and speaking filters it anyway.
              autoFocus={!phone}
              className="min-h-11 min-w-0 flex-1 bg-transparent placeholder:text-soft focus:outline-none"
            />
            <Button kind="quiet" onClick={v.cancelMention}>
              Cancel
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <MentionPicker
              ref={picker}
              roomy
              context={`${C.mentionContext(draft)} ${spoken}`}
              query={filter || spoken}
              spoken={!filter}
              excludeId={target === 'note' ? noteId : undefined}
              onPick={v.pickMention}
            />
          </div>
        </div>
      ) : (
        <div role="group" aria-label="Next block" className="grid shrink-0 grid-cols-5 gap-1.5 border-t border-line px-3 pt-3">
          {TYPES.map((t, i) => (
            <FormatButton
              key={t.type}
              label={t.label}
              hint={`${t.label}${t.mark && ` (${t.mark})`}, Alt+${i + 1}`}
              icon={t.icon}
              pressed={active.type === t.type}
              onTap={() => v.setType(t.type)}
            />
          ))}
          <FormatButton label="Mention" hint="Mention a note (@), Alt+5" icon={<AtSign size={21} />} onTap={v.openMention} />
        </div>
      )}

      <footer className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 py-3">
        <label className="min-w-0">
          <span className="sr-only">Voice engine</span>
          <select
            value={engineChoice === 'auto' ? v.engineId : engineChoice}
            disabled={v.status !== 'idle'}
            onChange={(e) => saveSettings({ engine: e.target.value as 'demo' })}
            className="min-h-9 max-w-full truncate rounded-lg bg-transparent px-1 text-sm text-soft enabled:hover:bg-sunk disabled:opacity-100 pointer-coarse:min-h-11"
          >
            {ENGINES.map((e) => (
              <option key={e.id} value={e.id} disabled={!e.available()}>
                {e.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          aria-label={v.recording ? 'Pause recording' : 'Resume recording'}
          disabled={v.status === 'stopping' || busy || v.needsSignIn}
          onClick={() => void (v.recording ? v.stop() : v.start())}
          className={cx(
            'grid size-16 place-items-center rounded-full transition-colors disabled:opacity-60',
            v.recording ? 'bg-red-fill text-white' : 'bg-red-wash text-red',
          )}
        >
          {v.recording ? <Pause size={26} fill="currentColor" /> : <Mic size={28} />}
        </button>
        <Button kind="primary" className="min-h-11 justify-self-end" disabled={busy || !words} onClick={() => void finish()}>
          {target === 'note' ? 'Insert' : 'Save note'}
        </Button>
      </footer>
    </section>
  )
}

function FormatButton({ label, hint, icon, pressed, onTap }: { label: string; hint: string; icon: ReactNode; pressed?: boolean; onTap: () => void }) {
  return (
    <button
      type="button"
      title={hint}
      aria-pressed={pressed}
      // Acts on touch-down: the word being spoken at that moment is where the block splits.
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        onTap()
        navigator.vibrate?.(8)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        onTap()
      }}
      className={cx(
        'flex min-h-16 touch-manipulation flex-col items-center justify-center gap-1 rounded-xl text-[13px] font-semibold transition-colors select-none',
        pressed ? 'bg-blue-fill text-white' : 'bg-sunk hover:bg-blue-wash hover:text-blue',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

interface RowProps {
  block: C.Block
  sure: string
  /** The engine may still change these words. */
  rough: string
  live: boolean
  recording: boolean
  level: { current: number }
  editing: boolean
  onEdit: (on: boolean) => void
  onSave: (text: string) => void
  onConvert: (t: C.BlockType) => void
  onRemove: () => void
}

const LOOK: Record<C.BlockType, string> = {
  title: 'text-2xl font-bold leading-tight',
  header: 'text-lg font-bold leading-snug',
  paragraph: '',
  bullet: '',
}

function Row({ block, sure, rough, live, recording, level, editing, onEdit, onSave, onConvert, onRemove }: RowProps) {
  const text = C.blockText(block)
  const waiting = block.segs.some((s) => s.pending)
  const field = useRef<HTMLTextAreaElement>(null)
  const phone = usePhone()
  const save = (close: boolean) => {
    if (field.current && field.current.value.trim() !== text) onSave(field.current.value)
    if (close) onEdit(false)
  }
  return (
    <li className="group relative flex flex-wrap items-start gap-x-2 pl-4 md:flex-nowrap">
      {live && <Stroke on={recording} level={level} />}
      <div className={cx('min-w-0 flex-1 basis-full py-1 md:basis-0', LOOK[block.type])}>
        {editing ? (
          <textarea
            ref={field}
            aria-label="Correct this block"
            autoFocus
            defaultValue={text}
            rows={Math.max(1, Math.ceil(text.length / 48))}
            // On a phone the controls below belong to the edit, so tapping one must not end it.
            onBlur={() => save(!phone)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                save(true)
              } else if (e.key === 'Escape') {
                e.stopPropagation()
                onEdit(false)
              }
            }}
            className="w-full resize-none rounded-lg bg-sunk px-2 py-1 focus:outline-none"
          />
        ) : (
          <button type="button" disabled={!text} title={text ? 'Edit this block' : undefined} onClick={() => onEdit(true)} className="block w-full rounded text-left">
            {block.type === 'bullet' && <span className="mr-2 text-soft">•</span>}
            {text ? (
              <>
                <Words text={sure} />
                {rough && (
                  <span className="text-soft">
                    <Words text={rough} />
                  </span>
                )}
              </>
            ) : <span className="font-normal text-soft">{waiting ? '' : EMPTY[block.type]}</span>}
            {waiting && !rough && <span className="text-base font-normal text-soft"> transcribing…</span>}
          </button>
        )}
      </div>
      {!C.isEmpty(block) && (!phone || editing) && (
        <span className="flex shrink-0 items-center pt-0.5 max-md:w-full md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
          <select
            aria-label="Block type"
            value={block.type}
            onChange={(e) => onConvert(e.target.value as C.BlockType)}
            className="min-h-8 rounded-lg bg-transparent text-sm text-soft hover:bg-sunk pointer-coarse:min-h-11"
          >
            {TYPES.map((t) => (
              <option key={t.type} value={t.type}>
                {t.label}
              </option>
            ))}
          </select>
          <IconButton label="Delete block" onClick={onRemove}>
            <Trash2 size={15} />
          </IconButton>
          {phone && (
            <Button kind="quiet" className="ml-auto text-blue" onClick={() => save(true)}>
              Done
            </Button>
          )}
        </span>
      )}
    </li>
  )
}

const EMPTY: Record<C.BlockType, string> = {
  title: 'Say the title',
  header: 'Say the header',
  paragraph: 'Start talking',
  bullet: 'Say the first point',
}

/** Shows links as links, not as brackets. */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[\[[^\]]+\]\])/).map((part, i) =>
        part.startsWith('[[') && part.endsWith(']]') ? (
          <span key={i} className="font-semibold text-blue">
            {part.slice(2, -2).split('|').at(-1)}
          </span>
        ) : (
          part
        ),
      )}
    </>
  )
}

/** The red pencil stroke beside the block being spoken. It grows with the voice. */
function Stroke({ on, level }: { on: boolean; level: { current: number } }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!on || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    let shown = 0
    const draw = () => {
      shown += (level.current - shown) * 0.18
      if (ref.current) ref.current.style.transform = `scaleX(${1 + shown * 2.2})`
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [on, level])
  return <span ref={ref} aria-hidden className={cx('absolute top-1.5 bottom-1.5 left-0 w-[3px] origin-left rounded-full', on ? 'bg-red' : 'bg-line')} />
}

export const openVoice = () => {
  const { noteId } = useApp.getState()
  const note = noteId ? vault.get(noteId) : undefined
  useApp.setState({ voice: { target: note && editable(note) ? 'note' : 'new' }, sheet: null, palette: false })
}
