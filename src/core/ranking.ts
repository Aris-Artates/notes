/**
 * @-mention ranking.
 *
 *   Score(f) = w1·Recency(f) + w2·Frequency(f) + w3·ContextSimilarity(f, c)
 *
 * Every term is in [0, 1], everything runs on the device, and the same input always gives the same order.
 */
import { basename, headings, resolveLink, tags, wikilinks } from './markdown'

export interface Weights {
  recency: number
  frequency: number
  context: number
}

export const DEFAULT_WEIGHTS: Weights = { recency: 0.3, frequency: 0.2, context: 0.5 }

const DAY = 86_400_000
/** A file opened this long ago scores half of one opened now. */
export const HALF_LIFE = 3 * DAY

export interface RankNote {
  id: string
  path: string
  content: string
  updatedAt: number
}

export interface RankUsage {
  opens: number
  edits: number
  lastOpenedAt: number
}

export interface Ranked<T> {
  note: T
  score: number
  recency: number
  frequency: number
  context: number
  /** Words the note shares with the context, strongest first. */
  because: string[]
  /** How well the title matches the typed query. 0 when there is no query. */
  match: number
}

const STOP = new Set(
  ('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
    'just me my no not of on or our out she so some that the their them then there these they this to too up us very was ' +
    'we were what when where which who will with would you your about also need needs should let lets going get got like').split(' '),
)

/** Light stemming, so "meetings" meets "meeting" and "planning" meets "plan". */
export function stem(word: string): string {
  let w = word
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1)
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3)
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2)
  if (w.length > 3 && w.at(-1) === w.at(-2) && !/[lsz]$/.test(w)) w = w.slice(0, -1)
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1)
  return w
}

export function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
}

const terms = (text: string) => words(text).filter((w) => w.length > 1 && !STOP.has(w))

type Vector = Map<string, number>

function add(v: Vector, text: string, weight: number, surface?: Map<string, string>) {
  for (const w of terms(text)) {
    const s = stem(w)
    v.set(s, (v.get(s) ?? 0) + weight)
    if (surface && !surface.has(s)) surface.set(s, w)
  }
}

/** A note is described by its title, tags and headings, not its body: that is what the writer would recognise it by. */
function describe(note: RankNote): Vector {
  const v: Vector = new Map()
  add(v, basename(note.path), 3)
  add(v, tags(note.content).join(' '), 2)
  add(v, headings(note.content).map((h) => h.text).join(' '), 1)
  return v
}

const decay = (age: number) => Math.exp((-Math.LN2 * Math.max(0, age)) / HALF_LIFE)

export function recency(lastOpenedAt: number, lastModifiedAt: number, now: number): number {
  return 0.6 * (lastOpenedAt ? decay(now - lastOpenedAt) : 0) + 0.4 * decay(now - lastModifiedAt)
}

/** 0 = no match. Higher tiers are better: exact, prefix, every word is a word-prefix, substring, letters in order. */
export function matchQuery(query: string, path: string): number {
  const q = words(query)
  if (!q.length) return 0
  const name = words(basename(path))
  const joined = name.join(' ')
  const wanted = q.join(' ')
  if (joined === wanted) return 5
  if (joined.startsWith(wanted)) return 4
  if (q.every((w) => name.some((n) => n.startsWith(w)))) return 3
  const full = words(path.replace(/\.md$/i, '')).join(' ')
  if (full.includes(wanted) || q.every((w) => full.includes(w))) return 2
  if (wanted.length < 3) return 0
  let i = 0
  const letters = wanted.replace(/ /g, '')
  for (const ch of joined) if (ch === letters[i]) i++
  return i === letters.length ? 1 : 0
}

/**
 * The same for speech, which arrives with filler around the name ("um the budget one"): filler is ignored, and a title
 * that contains only some of the words still counts, below every full match.
 */
export function matchSpoken(query: string, path: string): number {
  const q = terms(query)
  if (!q.length) return 0
  const whole = matchQuery(q.join(' '), path)
  if (whole > 1) return whole
  const name = words(basename(path)).map(stem)
  return q.filter((w) => name.includes(stem(w))).length / q.length
}

/** Holds the per-note word vectors so ranking a keystroke does not re-read the vault. */
export class MentionRanker<T extends RankNote> {
  private notes: T[] = []
  private vectors = new Map<string, { source: T; vector: Vector; links: string[] }>()
  private idf: Vector = new Map()
  private inbound = new Map<string, number>()

  update(notes: T[]) {
    if (notes === this.notes) return
    this.notes = notes
    const next = new Map<string, { source: T; vector: Vector; links: string[] }>()
    const df: Vector = new Map()
    for (const note of notes) {
      const cached = this.vectors.get(note.id)
      const fresh =
        cached && cached.source.content === note.content && cached.source.path === note.path
          ? cached
          : { source: note, vector: describe(note), links: wikilinks(note.content).map((l) => l.target) }
      next.set(note.id, fresh)
      for (const t of fresh.vector.keys()) df.set(t, (df.get(t) ?? 0) + 1)
    }
    this.vectors = next
    this.idf = new Map([...df].map(([t, n]) => [t, Math.log(1 + notes.length / n)]))

    this.inbound = new Map()
    const resolved = new Map<string, string | undefined>()
    for (const [id, { links }] of next) {
      for (const target of new Set(links)) {
        if (!resolved.has(target)) resolved.set(target, resolveLink(target, notes)?.id)
        const to = resolved.get(target)
        if (to && to !== id) this.inbound.set(to, (this.inbound.get(to) ?? 0) + 1)
      }
    }
  }

  private cosine(context: Vector, doc: Vector, surface: Map<string, string>) {
    let dot = 0
    let a = 0
    let b = 0
    const hits: [string, number][] = []
    for (const [t, n] of context) {
      // A word no file uses cannot help choose between files, so it does not dilute the score.
      const idf = this.idf.get(t)
      if (idf === undefined) continue
      const w = (1 + Math.log(n)) * idf
      a += w * w
      const d = doc.get(t)
      if (d) {
        const part = w * d * idf
        dot += part
        hits.push([surface.get(t) ?? t, part])
      }
    }
    if (!dot) return { value: 0, because: [] as string[] }
    for (const [t, n] of doc) b += (n * (this.idf.get(t) ?? 0)) ** 2
    hits.sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
    return { value: Math.min(1, dot / Math.sqrt(a * b)), because: hits.slice(0, 3).map((h) => h[0]) }
  }

  rank(opts: {
    context: string
    query?: string
    /** Set when the query was spoken: words that match no file are treated as dictation, not as a filter. */
    spoken?: boolean
    usage: (id: string) => RankUsage | undefined
    weights?: Weights
    excludeId?: string
    now?: number
    limit?: number
  }): Ranked<T>[] {
    const now = opts.now ?? Date.now()
    const weights = opts.weights ?? DEFAULT_WEIGHTS
    const surface = new Map<string, string>()
    const context: Vector = new Map()
    add(context, opts.context, 1, surface)

    const activity = new Map<string, number>()
    let busiest = 0
    for (const n of this.notes) {
      const u = opts.usage(n.id)
      const a = Math.log1p((u?.opens ?? 0) + 2 * (u?.edits ?? 0) + 3 * (this.inbound.get(n.id) ?? 0))
      activity.set(n.id, a)
      busiest = Math.max(busiest, a)
    }

    let rows: Ranked<T>[] = this.notes
      .filter((n) => n.id !== opts.excludeId)
      .map((note) => {
        const r = recency(opts.usage(note.id)?.lastOpenedAt ?? 0, note.updatedAt, now)
        const f = busiest ? activity.get(note.id)! / busiest : 0
        const { value: c, because } = this.cosine(context, this.vectors.get(note.id)!.vector, surface)
        return {
          note,
          recency: r,
          frequency: f,
          context: c,
          because,
          match: (opts.spoken ? matchSpoken : matchQuery)(opts.query ?? '', note.path),
          score: weights.recency * r + weights.frequency * f + weights.context * c,
        }
      })

    if (words(opts.query ?? '').length) {
      const matched = rows.filter((r) => r.match > 0)
      if (matched.length || !opts.spoken) rows = matched
    }
    rows.sort((a, b) => b.match - a.match || b.score - a.score || (a.note.path < b.note.path ? -1 : 1))
    return rows.slice(0, opts.limit ?? 50)
  }
}
