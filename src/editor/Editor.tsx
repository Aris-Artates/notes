/** CodeMirror 6 Markdown editor: live styling, clickable [[links]], and a hook for the @ picker. */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownKeymap } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorState, Prec, type Range } from '@codemirror/state'
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { Strikethrough, TaskList, Table } from '@lezer/markdown'
import { tags as t } from '@lezer/highlight'
import { useEffect, useRef } from 'react'
import { editorRef, vault } from '../app'
import { paragraphAt, resolveLink } from '../core/markdown'
import type { Note } from '../core/types'

const look = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.6em', fontWeight: '700', lineHeight: '1.3' },
  { tag: t.heading2, fontSize: '1.3em', fontWeight: '700', lineHeight: '1.35' },
  { tag: t.heading3, fontSize: '1.12em', fontWeight: '700' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.92em' },
  { tag: t.link, color: 'var(--blue)' },
  { tag: [t.url, t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--soft)' },
  { tag: t.quote, color: 'var(--soft)' },
])

const wiki = (exists: (target: string) => boolean) => {
  const build = (view: EditorView): DecorationSet => {
    const marks: Range<Decoration>[] = []
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.sliceDoc(from, to)
      for (const m of text.matchAll(/\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|[^\]\n]*)?\]\]/g)) {
        const target = m[1].trim()
        marks.push(
          Decoration.mark({
            class: exists(target) ? 'cm-wiki' : 'cm-wiki cm-wiki-missing',
            attributes: { 'data-wiki': target, title: exists(target) ? `Open ${target}` : `Create ${target}` },
          }).range(from + m.index, from + m.index + m[0].length),
        )
      }
    }
    return Decoration.set(marks, true)
  }
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = build(u.view)
      }
    },
    { decorations: (v) => v.decorations },
  )
}

export interface MentionSession {
  query: string
  /** The paragraph being written, without the query itself. */
  context: string
  /** Caret position in the window. */
  x: number
  top: number
  bottom: number
  pick(link: string): void
  close(): void
}

interface Props {
  note: Note
  readOnly: boolean
  onMention(session: MentionSession | null): void
  /** Returns true when the open picker used the key. */
  onMentionKey(key: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Tab'): boolean
  onFollow(target: string): void
}

/** An @ that starts a word, or [[, up to the caret. */
const TRIGGER = /(?:^|[\s([{"'“‘—–/-])(@)((?:[^\s@[\]][^@\n[\]]{0,50})?)$|(\[\[)([^\]\n[|#]{0,60})$/

export function Editor({ note, readOnly, onMention, onMentionKey, onFollow }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const locked = useRef(new Compartment())
  // The editor outlives renders, so its callbacks read the latest props from here.
  const props = useRef({ note, onMention, onMentionKey, onFollow })
  props.current = { note, onMention, onMentionKey, onFollow }

  useEffect(() => {
    const id = note.id
    let session: { at: number } | null = null
    let dismissed = -1

    const end = () => {
      if (session) props.current.onMention(null)
      session = null
    }
    const track = (u: ViewUpdate) => {
      const { state, view } = u
      const caret = state.selection.main
      const line = state.doc.lineAt(caret.head)
      const m = caret.empty ? TRIGGER.exec(state.sliceDoc(line.from, caret.head)) : null
      if (!m) {
        dismissed = -1
        return end()
      }
      const query = m[2] ?? m[4] ?? ''
      const mark = m[1] ?? m[3]
      const at = caret.head - query.length - mark.length
      const typed = u.transactions.some((tr) => tr.isUserEvent('input') || tr.isUserEvent('delete'))
      if (at === dismissed || (!session && !typed)) return
      session = { at }
      const doc = state.doc.toString()
      const context = paragraphAt(doc.slice(0, at) + doc.slice(caret.head), at)
      // Positions cannot be read during an update.
      view.requestMeasure({
        read: () => view.coordsAtPos(at),
        write: (c) => {
          if (!session || !c) return
          props.current.onMention({
            query,
            context,
            x: c.left,
            top: c.top,
            bottom: c.bottom,
            close: () => {
              dismissed = at
              session = null
              props.current.onMention(null)
            },
            pick: (link) => {
              const head = view.state.selection.main.head
              const after = view.state.sliceDoc(head, head + 2)
              const text = link + (/^[\s.,;:!?)]/.test(after) ? '' : ' ')
              session = null
              props.current.onMention(null)
              view.dispatch({
                changes: { from: at, to: mark === '[[' && after === ']]' ? head + 2 : head, insert: text },
                selection: { anchor: at + text.length },
                userEvent: 'complete',
              })
              view.focus()
            },
          })
        },
      })
    }
    const key = (k: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Tab') => ({ key: k, run: () => !!session && props.current.onMentionKey(k) })

    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: note.content,
        extensions: [
          Prec.highest(
            keymap.of([
              key('ArrowDown'),
              key('ArrowUp'),
              key('Enter'),
              key('Tab'),
              {
                key: 'Escape',
                run: () => {
                  if (!session) return false
                  dismissed = session.at
                  end()
                  return true
                },
              },
            ]),
          ),
          history(),
          keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          markdown({ extensions: [Strikethrough, TaskList, Table] }),
          syntaxHighlighting(look),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': 'Note text', spellcheck: 'true', autocapitalize: 'sentences' }),
          placeholder('Write, or tap the microphone and talk. Type @ to link a note.'),
          wiki((target) => !!resolveLink(target, vault.inSpace(props.current.note.spaceId))),
          locked.current.of([]),
          EditorView.domEventHandlers({
            click: (e, v) => {
              const link = (e.target as HTMLElement).closest<HTMLElement>('[data-wiki]')
              // With the caret already inside the link, a click is for editing it.
              if (!link || !v.state.selection.main.empty) return false
              props.current.onFollow(link.dataset.wiki!)
              return true
            },
            blur: () => {
              // A tap on the picker blurs the editor first, so let that tap land.
              setTimeout(() => !view.hasFocus && session && end(), 250)
            },
          }),
          EditorView.updateListener.of((u) => {
            // Saved on every change: memory first, then IndexedDB. Sync waits for a pause on its own.
            if (u.docChanged && !u.transactions.some((tr) => tr.isUserEvent('remote'))) void vault.edit(id, u.state.doc.toString())
            if (u.docChanged || u.selectionSet) track(u)
          }),
        ],
      }),
    })
    viewRef.current = view
    editorRef.current = {
      noteId: id,
      insertBlock(md) {
        const { doc, selection } = view.state
        const used = doc.toString().trim().length > 0
        const at = !used ? 0 : selection.main.head === 0 ? doc.length : doc.lineAt(selection.main.head).to
        const before = doc.sliceString(0, at)
        const after = doc.sliceString(at)
        const lead = !before.trim() ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
        const tail = after.trim() ? (after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n') : after ? '' : '\n'
        const insert = lead + md + tail
        view.dispatch({
          changes: used ? { from: at, insert } : { from: 0, to: doc.length, insert },
          selection: { anchor: at + lead.length + md.length },
          userEvent: 'input.voice',
          effects: EditorView.scrollIntoView(at + lead.length + md.length, { y: 'center' }),
        })
      },
    }
    return () => {
      if (editorRef.current?.noteId === id) editorRef.current = null
      end()
      view.destroy()
      viewRef.current = null
    }
    // A new editor per note. Content changes are handled below.
  }, [note.id])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: locked.current.reconfigure(readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
    })
  }, [readOnly, note.id])

  // Text that changed elsewhere (sync, the folder, history). Only the part that differs is replaced, so the caret stays.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const old = view.state.doc.toString()
    const next = note.content.replace(/\r\n?/g, '\n')
    if (old === next) return
    let from = 0
    while (from < old.length && from < next.length && old[from] === next[from]) from++
    let cut = 0
    while (cut < old.length - from && cut < next.length - from && old[old.length - 1 - cut] === next[next.length - 1 - cut]) cut++
    view.dispatch({ changes: { from, to: old.length - cut, insert: next.slice(from, next.length - cut) }, userEvent: 'remote' })
  }, [note.content])

  return <div ref={host} />
}
