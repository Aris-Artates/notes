export interface Heading {
  level: number
  text: string
  line: number
}

const FENCE = /^\s*(```|~~~)/
const WIKILINK = /\[\[([^\]\n|#]+)(#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g

/** Calls fn for every line that is not inside a code fence. */
function eachProseLine(md: string, fn: (line: string, index: number) => void) {
  let fenced = false
  md.split('\n').forEach((line, i) => {
    if (FENCE.test(line)) {
      fenced = !fenced
      return
    }
    if (!fenced) fn(line, i)
  })
}

export function headings(md: string): Heading[] {
  const out: Heading[] = []
  eachProseLine(md, (line, i) => {
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) out.push({ level: m[1].length, text: m[2], line: i })
  })
  return out
}

export function tags(md: string): string[] {
  const found = new Set<string>()
  const front = /^---\n([\s\S]*?)\n---/.exec(md)
  if (front) {
    const inline = /^tags:\s*\[?([^\]\n]+)\]?\s*$/m.exec(front[1])
    inline?.[1].split(',').forEach((t) => {
      const tag = t.trim().replace(/^["'#]+|["']+$/g, '')
      if (tag) found.add(tag.toLowerCase())
    })
  }
  eachProseLine(md, (line) => {
    for (const m of line.matchAll(/(?:^|\s)#([\p{L}][\p{L}\p{N}_/-]*)/gu)) found.add(m[1].toLowerCase())
  })
  return [...found]
}

export interface WikiLink {
  target: string
  label: string
  line: number
}

export function wikilinks(md: string): WikiLink[] {
  const out: WikiLink[] = []
  eachProseLine(md, (line, i) => {
    for (const m of line.matchAll(WIKILINK)) {
      const target = m[1].trim()
      out.push({ target, label: (m[3] ?? target).trim(), line: i })
    }
  })
  return out
}

export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
export const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)

/** Makes a string safe as a file name on Windows, macOS, Linux and Android. */
export function safeName(name: string): string {
  const cleaned = name
    // Also removes [ ] # ^ |, which would break a [[wikilink]] to the file.
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|[. ]+$/g, '')
    .slice(0, 120)
    .trim()
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `${cleaned}_` : cleaned || 'Untitled'
}

/** Cleans each folder segment of a user-typed path. */
export const safeFolder = (path: string) =>
  path
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(safeName)
    .join('/')

/** First free path, adding " 2", " 3"… before the extension. Compares case-insensitively, like most disks. */
export function freePath(path: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((p) => p.toLowerCase()))
  if (!used.has(path.toLowerCase())) return path
  const stem = path.replace(/\.md$/i, '')
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}.md`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

interface HasPath {
  path: string
}

/** Finds the file a wikilink points at: full path first, then shortest path with that file name. */
export function resolveLink<T extends HasPath>(target: string, notes: T[]): T | undefined {
  const want = target.replace(/\.md$/i, '').toLowerCase()
  const exact = notes.find((n) => n.path.replace(/\.md$/i, '').toLowerCase() === want)
  if (exact) return exact
  return notes
    .filter((n) => basename(n.path).toLowerCase() === want)
    .sort((a, b) => a.path.length - b.path.length || (a.path < b.path ? -1 : 1))[0]
}

/** Text for a link to a note: just the name, or the path when that name would open a different file. */
export function linkTo(note: HasPath, notes: HasPath[]): string {
  const name = basename(note.path)
  const hit = resolveLink(name, notes)
  return !hit || hit.path === note.path ? `[[${name}]]` : `[[${note.path.replace(/\.md$/i, '')}|${name}]]`
}

/**
 * Rewrites links in one document after a file moved. `pointsToMoved` says whether a target resolved to that file
 * before the move; `replacement` is the new target text.
 */
export function retargetLinks(md: string, pointsToMoved: (target: string) => boolean, replacement: string): string {
  let fenced = false
  return md
    .split('\n')
    .map((line) => {
      if (FENCE.test(line)) {
        fenced = !fenced
        return line
      }
      if (fenced) return line
      return line.replace(WIKILINK, (whole, target: string, anchor = '', label?: string) =>
        pointsToMoved(target.trim()) ? `[[${replacement}${anchor}${label === undefined ? '' : `|${label}`}]]` : whole,
      )
    })
    .join('\n')
}

/** The paragraph, list item run or heading around a character offset. */
export function paragraphAt(md: string, offset: number): string {
  const before = md.lastIndexOf('\n\n', Math.max(0, offset - 1))
  const after = md.indexOf('\n\n', offset)
  return md.slice(before === -1 ? 0 : before + 2, after === -1 ? md.length : after)
}

export const wordCount = (md: string) => md.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0
