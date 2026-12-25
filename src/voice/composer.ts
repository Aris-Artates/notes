/**
 * Turns a stream of recognised speech plus button taps into Markdown blocks. Pure state in, state out.
 *
 * The hard part is timing: a speech engine keeps revising words it already reported, so a button tapped mid-sentence
 * has to split text that is not final yet. Each tap records *how many words had been heard* at that moment. Every
 * later revision of the same utterance is cut at those word positions, so words spoken before the tap stay in the
 * block they were spoken into, even after the engine corrects them.
 */
import { words } from '../core/ranking'

export type BlockType = 'title' | 'header' | 'paragraph' | 'bullet'

export interface Seg {
  id: number
  /** query = spoken while the @ drawer is open: filters the list, and becomes text again if it was not a file name. */
  kind: 'text' | 'link' | 'query'
  text: string
  /** After picking a file, leading words that merely named it are hidden. */
  strip?: { title: string; max: number }
  /** Audio has been captured but its text has not arrived (Whisper). */
  pending?: boolean
}

export interface Block {
  id: number
  type: BlockType
  segs: Seg[]
}

interface Target {
  segId: number
  /** Index of the first word of the utterance that belongs to this segment. */
  from: number
}

export interface Draft {
  /** Speech always goes to the last block. */
  blocks: Block[]
  /** Where the words of the utterance in progress go. Empty between utterances. */
  targets: Target[]
  /** Words heard so far in the utterance in progress. */
  heard: number
  /** The speaker paused, so the next words may start a new block. */
  paused: boolean
  mentionOpen: boolean
  nextId: number
}

export const emptyDraft = (type: BlockType = 'paragraph'): Draft => ({
  blocks: [{ id: 1, type, segs: [] }],
  targets: [],
  heard: 0,
  paused: false,
  mentionOpen: false,
  nextId: 2,
})

/** What a pause leads to: a title or header is one line, and each pause in a list starts the next item. */
const AFTER_PAUSE: Record<BlockType, BlockType | null> = {
  title: 'paragraph',
  header: 'paragraph',
  bullet: 'bullet',
  paragraph: null,
}

// Scripts written without spaces count one character as one word.
const TOKEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]+/gu
export const tokenStarts = (text: string) => [...text.matchAll(TOKEN)].map((m) => m.index)

const last = (d: Draft) => d.blocks[d.blocks.length - 1]

const patchSeg = (d: Draft, id: number, fn: (s: Seg) => Seg): Draft => ({
  ...d,
  blocks: d.blocks.map((b) => (b.segs.some((s) => s.id === id) ? { ...b, segs: b.segs.map((s) => (s.id === id ? fn(s) : s)) } : b)),
})

function addSeg(d: Draft, seg: Omit<Seg, 'id'>): [Draft, number] {
  const id = d.nextId
  const block = last(d)
  return [{ ...d, nextId: id + 1, blocks: [...d.blocks.slice(0, -1), { ...block, segs: [...block.segs, { ...seg, id }] }] }, id]
}

function addBlock(d: Draft, type: BlockType): Draft {
  return { ...d, nextId: d.nextId + 1, paused: false, blocks: [...d.blocks, { id: d.nextId, type, segs: [] }] }
}

/** Sends the rest of the utterance in progress, if there is one, to a segment. */
const aim = (d: Draft, segId: number): Draft =>
  d.targets.length ? { ...d, targets: [...d.targets, { segId, from: d.heard }] } : d

/** Opens the segment the next words go into, starting a new block first when a pause calls for one. */
function openSeg(d: Draft, autoContinue: boolean, pending?: boolean): [Draft, number] {
  let next = d
  const follow = AFTER_PAUSE[last(d).type]
  if (d.paused && autoContinue && follow && !d.mentionOpen && !isEmpty(last(d))) next = addBlock(d, follow)
  return addSeg({ ...next, paused: false }, { kind: d.mentionOpen ? 'query' : 'text', text: '', pending })
}

/**
 * Text from a streaming engine. Interim calls replace each other until `final`.
 * `more` = the engine closed only the first part of what it had reported, and the rest follows as a new utterance.
 */
export function hear(d: Draft, text: string, final: boolean, autoContinue: boolean, more = false): Draft {
  const starts = tokenStarts(text)
  let next = d
  if (!d.targets.length) {
    if (!starts.length) return d
    const [opened, segId] = openSeg(d, autoContinue)
    next = { ...opened, targets: [{ segId, from: 0 }] }
  }
  const { targets } = next
  targets.forEach((t, i) => {
    const end = targets[i + 1]?.from ?? Infinity
    const slice = t.from < starts.length ? text.slice(starts[t.from], end < starts.length ? starts[end] : undefined).trim() : ''
    next = patchSeg(next, t.segId, (s) => ({ ...s, text: slice }))
  })
  if (!final) return { ...next, heard: starts.length }

  const beyond = targets.filter((t) => t.from > starts.length)
  if (more && beyond.length) {
    // Taps that landed in the part still to come keep their place, counted from the new start.
    const current = targets.filter((t) => t.from <= starts.length).at(-1)!
    const block = next.blocks.find((b) => b.segs.some((s) => s.id === current.segId))
    let carried = current.segId
    if (block) {
      carried = next.nextId
      const at = block.segs.findIndex((s) => s.id === current.segId)
      const segs = [...block.segs.slice(0, at + 1), { ...block.segs[at], id: carried, text: '' }, ...block.segs.slice(at + 1)]
      next = { ...next, nextId: carried + 1, blocks: next.blocks.map((b) => (b === block ? { ...b, segs } : b)) }
    }
    return {
      ...next,
      heard: Math.max(0, d.heard - starts.length),
      targets: [{ segId: carried, from: 0 }, ...beyond.map((t) => ({ ...t, from: t.from - starts.length }))],
    }
  }
  return { ...next, targets: [], heard: 0, paused: true }
}

/** Whisper: speech has started, so hold its place now and fill the text in when it comes back. Returns the place. */
export const reserve = (d: Draft, autoContinue: boolean): [Draft, number] => openSeg(d, autoContinue, true)
export const fill = (d: Draft, segId: number, text: string): Draft =>
  patchSeg(d, segId, (s) => ({ ...s, text: text.trim(), pending: false }))
/** A quick first version of a held place. The text that fills the place replaces it. */
export const preview = (d: Draft, segId: number, text: string): Draft =>
  patchSeg(d, segId, (s) => (s.pending ? { ...s, text: text.trim() } : s))
export const pause = (d: Draft): Draft => ({ ...d, paused: true })
/** Whether a pause now would start a new block, or the file list is waiting for the words. */
export const pauseMatters = (d: Draft, autoContinue: boolean): boolean =>
  d.mentionOpen || (autoContinue && AFTER_PAUSE[last(d).type] !== null)

/** A format button. Starts a new block, or retypes the current one if nothing is in it yet. */
export function setType(d: Draft, type: BlockType): Draft {
  const base = d.mentionOpen ? cancelMention(d) : d
  const block = last(base)
  if (isEmpty(block)) return { ...base, paused: false, blocks: [...base.blocks.slice(0, -1), { ...block, type }] }
  const [next, segId] = addSeg(addBlock(base, type), { kind: 'text', text: '' })
  return aim(next, segId)
}

export function openMention(d: Draft): Draft {
  if (d.mentionOpen) return d
  const [next, segId] = addSeg({ ...d, paused: false }, { kind: 'query', text: '' })
  return { ...aim(next, segId), mentionOpen: true }
}

/** What has been said since the drawer opened. */
export const spokenQuery = (d: Draft): string =>
  last(d).segs.filter((s) => s.kind === 'query').map((s) => s.text).join(' ').trim()

/** Inserts the link where @ was tapped. Recording and the utterance in progress carry straight on after it. */
export function pickMention(d: Draft, link: string, title: string): Draft {
  if (!d.mentionOpen) return d
  const block = last(d)
  const at = block.segs.findIndex((s) => s.kind === 'query')
  const segs = block.segs.map((s): Seg => {
    if (s.kind !== 'query') return s
    const max = s.pending ? words(title).length : tokenStarts(s.text).length
    return { ...s, kind: 'text', strip: max ? { title, max } : undefined }
  })
  segs.splice(at < 0 ? segs.length : at, 0, { id: d.nextId, kind: 'link', text: link })
  return { ...d, nextId: d.nextId + 1, mentionOpen: false, blocks: [...d.blocks.slice(0, -1), { ...block, segs }] }
}

/** Closes the drawer without a pick. Whatever was said meanwhile stays in the note. */
export function cancelMention(d: Draft): Draft {
  if (!d.mentionOpen) return d
  const block = last(d)
  const segs = block.segs.map((s): Seg => (s.kind === 'query' ? { ...s, kind: 'text' } : s))
  return { ...d, mentionOpen: false, blocks: [...d.blocks.slice(0, -1), { ...block, segs }] }
}

/** Replaces a block's text with what the user typed. Speech in progress continues after it. */
export function editBlock(d: Draft, blockId: number, text: string): Draft {
  const isLast = last(d).id === blockId
  const base = isLast ? cancelMention(d) : d
  const id = base.nextId
  const next: Draft = {
    ...base,
    nextId: id + 1,
    blocks: base.blocks.map((b) => (b.id === blockId ? { ...b, segs: text.trim() ? [{ id, kind: 'text', text: text.trim() }] : [] } : b)),
  }
  if (!isLast) return next
  const [opened, segId] = addSeg(next, { kind: 'text', text: '' })
  return aim(opened, segId)
}

export const convertBlock = (d: Draft, blockId: number, type: BlockType): Draft => ({
  ...d,
  blocks: d.blocks.map((b) => (b.id === blockId ? { ...b, type } : b)),
})

export function removeBlock(d: Draft, blockId: number): Draft {
  if (last(d).id !== blockId) return { ...d, blocks: d.blocks.filter((b) => b.id !== blockId) }
  const base = cancelMention(d)
  const kept: Draft = { ...base, paused: false, nextId: base.nextId + 1 }
  kept.blocks = [...base.blocks.slice(0, -1), { id: base.nextId, type: last(base).type, segs: [] }]
  const [next, segId] = addSeg(kept, { kind: 'text', text: '' })
  return aim(next, segId)
}

function visibleText(s: Seg): string {
  if (!s.strip) return s.text
  const title = words(s.strip.title)
  const starts = tokenStarts(s.text)
  let n = 0
  while (n < Math.min(starts.length, s.strip.max)) {
    const spoken = words(s.text.slice(starts[n], starts[n + 1]))
    if (!spoken.every((w) => title.some((t) => t === w || (w.length > 2 && (t.startsWith(w) || w.startsWith(t)))))) break
    n++
  }
  return n ? (n < starts.length ? s.text.slice(starts[n]) : '') : s.text
}

export function blockText(b: Block): string {
  const text = b.segs
    .map(visibleText)
    .map((t) => t.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+([,.;:!?])/g, '$1')
  return text.replace(/^\p{Ll}/u, (c) => c.toUpperCase())
}

/** Splits a block's text into what is settled and what the engine may still change. */
export function splitProvisional(d: Draft, b: Block): { sure: string; rough: string } {
  const text = blockText(b)
  const at = b.segs.findIndex((s) => s.text.trim() && (s.pending || d.targets.some((t) => t.segId === s.id)))
  if (at < 0) return { sure: text, rough: '' }
  const sure = blockText({ ...b, segs: b.segs.slice(0, at) })
  return text.startsWith(sure) ? { sure, rough: text.slice(sure.length) } : { sure: '', rough: text }
}

/** The draft without first versions that are still to be replaced. */
export const settledOnly = (d: Draft): Draft => ({
  ...d,
  blocks: d.blocks.map((b) => ({ ...b, segs: b.segs.filter((s) => !s.pending) })),
})

export const isEmpty = (b: Block) => !b.segs.some((s) => s.pending || s.text.trim())
export const hasContent = (d: Draft) => d.blocks.some((b) => !isEmpty(b))

const PREFIX: Record<BlockType, string> = { title: '# ', header: '## ', paragraph: '', bullet: '- ' }

export function toMarkdown(d: Draft): string {
  let out = ''
  let previous: BlockType | undefined
  for (const b of d.blocks) {
    const text = blockText(b)
    if (!text) continue
    if (out) out += previous === 'bullet' && b.type === 'bullet' ? '\n' : '\n\n'
    // Dictation that happens to start with Markdown syntax is still just words.
    out += PREFIX[b.type] + (b.type === 'paragraph' ? text.replace(/^([#>+-])(?=\s)/, '\\$1') : text)
    previous = b.type
  }
  return out
}

/** The first title, or else the opening words, as a file name. */
export function suggestName(d: Draft): string | undefined {
  const heading = d.blocks.find((b) => (b.type === 'title' || b.type === 'header') && blockText(b))
  const text = heading ? blockText(heading) : d.blocks.map(blockText).find(Boolean)
  if (!text) return undefined
  const plain = text.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
  return heading ? plain : plain.split(/\s+/).slice(0, 6).join(' ')
}

/** Text the @ ranking compares files against: the block being spoken, plus the one before it when that is short. */
export function mentionContext(d: Draft): string {
  const filled = d.blocks.filter((b) => !isEmpty(b))
  const now = filled.at(-1)
  if (!now) return ''
  const text = blockText(now)
  return words(text).length < 6 && filled.length > 1 ? `${blockText(filled.at(-2)!)} ${text}` : text
}
