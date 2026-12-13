/**
 * The device's own copy of every note. Reads come from memory, writes go to IndexedDB at once, and nothing here
 * ever waits for the network. Sync (sync.ts) and the folder mirror (folder.ts) both work from this copy.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { basename, freePath, joinPath, linkTo, resolveLink, retargetLinks, wikilinks } from '../core/markdown'
import type { Note, RemoteNote, Revision, RevisionReason, Usage } from '../core/types'

interface Schema extends DBSchema {
  notes: { key: string; value: Note }
  revisions: { key: string; value: Revision; indexes: { noteId: string } }
  usage: { key: string; value: Usage }
  kv: { key: string; value: unknown }
}

const SNAPSHOT_EVERY = 10 * 60_000
const KEEP_REVISIONS = 60
/** Typing for a while is one edit, not hundreds, or the note being written would always rank as the busiest. */
const EDIT_SESSION = 5 * 60_000

export class Vault {
  readonly name: string
  private db!: IDBPDatabase<Schema>
  private map = new Map<string, Note>()
  private usageMap = new Map<string, Usage>()
  private listeners = new Set<(local: boolean) => void>()
  private bus?: BroadcastChannel
  private lastSnapshot = new Map<string, number>()
  private lastEdit = new Map<string, number>()
  private cache: Note[] | undefined

  private constructor(name: string) {
    this.name = name
  }

  static async open(name: string): Promise<Vault> {
    const v = new Vault(name)
    v.db = await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('notes', { keyPath: 'id' })
        db.createObjectStore('revisions', { keyPath: 'id' }).createIndex('noteId', 'noteId')
        db.createObjectStore('usage', { keyPath: 'noteId' })
        db.createObjectStore('kv')
      },
    })
    for (const n of await v.db.getAll('notes')) v.map.set(n.id, n)
    for (const u of await v.db.getAll('usage')) v.usageMap.set(u.noteId, u)
    if (typeof BroadcastChannel !== 'undefined') {
      // Another tab on this device shares the database, so pick up what it wrote.
      v.bus = new BroadcastChannel(name)
      v.bus.onmessage = async (e: MessageEvent<string[]>) => {
        for (const id of e.data) {
          const note = await v.db.get('notes', id)
          if (note) v.map.set(id, note)
          else v.map.delete(id)
        }
        v.emit(false)
      }
    }
    return v
  }

  close() {
    this.bus?.close()
    this.listeners.clear()
    this.db.close()
  }

  /** `local` is true for changes the user made here, which are the ones that need syncing. */
  subscribe(fn: (local: boolean) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  private emit(local: boolean) {
    this.cache = undefined
    this.listeners.forEach((fn) => fn(local))
  }

  get(id: string) {
    return this.map.get(id)
  }
  /** Every note that is not deleted. The same array until something changes. */
  all(): Note[] {
    return (this.cache ??= [...this.map.values()].filter((n) => !n.deleted))
  }
  inSpace(spaceId: string) {
    return this.all().filter((n) => n.spaceId === spaceId)
  }
  trash(spaceId: string) {
    return [...this.map.values()].filter((n) => n.deleted && n.spaceId === spaceId).sort((a, b) => b.updatedAt - a.updatedAt)
  }
  dirty() {
    return [...this.map.values()].filter((n) => n.dirty)
  }
  everything() {
    return [...this.map.values()]
  }

  /** Writes notes in one transaction, then tells this tab and the others. */
  async put(notes: Note[], local: boolean) {
    if (!notes.length) return
    for (const n of notes) this.map.set(n.id, n)
    this.emit(local)
    const tx = this.db.transaction('notes', 'readwrite')
    await Promise.all([...notes.map((n) => tx.store.put(n)), tx.done])
    this.bus?.postMessage(notes.map((n) => n.id))
  }
  /** Removes notes from this device only, without a tombstone. */
  async drop(ids: string[]) {
    if (!ids.length) return
    for (const id of ids) this.map.delete(id)
    this.emit(false)
    const tx = this.db.transaction('notes', 'readwrite')
    await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done])
    this.bus?.postMessage(ids)
  }

  /** The clock for a local change: always later than the version it replaces, even if this device's clock is slow. */
  private tick(n?: Note) {
    return Math.max(Date.now(), (n?.updatedAt ?? 0) + 1)
  }

  async create(spaceId: string, path: string, content = ''): Promise<Note> {
    const now = Date.now()
    const note: Note = {
      id: crypto.randomUUID(),
      spaceId,
      path: freePath(path, this.inSpace(spaceId).map((n) => n.path)),
      content,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      baseRev: 0,
      dirty: true,
    }
    await this.put([note], true)
    return note
  }

  async edit(id: string, content: string) {
    const note = this.map.get(id)
    if (!note || note.content === content) return
    if (Date.now() - (this.lastSnapshot.get(id) ?? 0) > SNAPSHOT_EVERY) {
      this.lastSnapshot.set(id, Date.now())
      if (note.content.trim()) void this.snapshot(note, 'edit')
    }
    if (Date.now() - (this.lastEdit.get(id) ?? 0) > EDIT_SESSION) this.bump(id, 'edits')
    this.lastEdit.set(id, Date.now())
    await this.put([{ ...note, content, updatedAt: this.tick(note), dirty: true }], true)
  }

  /** Moves notes and rewrites every link that pointed at them, so no link breaks or changes its meaning. */
  async move(moves: { id: string; path: string }[]) {
    const first = moves.length ? this.map.get(moves[0].id) : undefined
    if (!first) return
    const before = this.inSpace(first.spaceId)
    const moving = new Set(moves.map((m) => m.id))
    const taken = new Set(before.filter((n) => !moving.has(n.id)).map((n) => n.path))
    const target = new Map<string, string>()
    for (const { id, path } of moves) {
      const free = freePath(path, taken)
      taken.add(free)
      target.set(id, free)
    }
    const after = before.map((n) => ({ ...n, path: target.get(n.id) ?? n.path }))

    const changed: Note[] = []
    for (const n of after) {
      const old = this.map.get(n.id)!
      let content = old.content
      for (const text of new Set(wikilinks(old.content).map((l) => l.target))) {
        const meant = resolveLink(text, before)
        if (!meant) continue
        const now = after.find((x) => x.id === meant.id)!
        const renamed = basename(now.path) !== basename(meant.path)
        if (!renamed && resolveLink(text, after)?.id === meant.id) continue
        content = retargetLinks(content, (t) => t === text, linkTo(now, after).slice(2, -2).split('|')[0])
      }
      if (content !== old.content || n.path !== old.path) {
        changed.push({ ...n, content, updatedAt: this.tick(old), dirty: true })
      }
    }
    await this.put(changed, true)
  }

  async moveFolder(spaceId: string, from: string, to: string) {
    await this.move(
      this.inSpace(spaceId)
        .filter((n) => n.path.startsWith(`${from}/`))
        .map((n) => ({ id: n.id, path: joinPath(to, n.path.slice(from.length + 1)) })),
    )
  }

  async remove(ids: string[]) {
    const gone = ids.map((id) => this.map.get(id)).filter((n): n is Note => !!n && !n.deleted)
    await this.put(gone.map((n) => ({ ...n, deleted: true, updatedAt: this.tick(n), dirty: true })), true)
  }

  async restore(id: string) {
    const n = this.map.get(id)
    if (!n?.deleted) return
    const path = freePath(n.path, this.inSpace(n.spaceId).map((x) => x.path))
    await this.put([{ ...n, path, deleted: false, updatedAt: this.tick(n), dirty: true }], true)
  }

  async restoreRevision(id: string, rev: Revision) {
    const n = this.map.get(id)
    if (!n) return
    await this.snapshot(n, 'restore')
    await this.put([{ ...n, content: rev.content, updatedAt: this.tick(n), dirty: true }], true)
  }

  // Revisions ------------------------------------------------------------------------------------------------

  async snapshot(n: { id: string; path: string; content: string; updatedAt: number }, reason: RevisionReason) {
    await this.db.put('revisions', {
      id: crypto.randomUUID(),
      noteId: n.id,
      path: n.path,
      content: n.content,
      updatedAt: n.updatedAt,
      savedAt: Date.now(),
      reason,
    })
    const all = await this.revisions(n.id)
    for (const old of all.slice(KEEP_REVISIONS)) await this.db.delete('revisions', old.id)
  }
  async revisions(noteId: string): Promise<Revision[]> {
    return (await this.db.getAllFromIndex('revisions', 'noteId', noteId)).sort((a, b) => b.savedAt - a.savedAt)
  }

  // Usage ---------------------------------------------------------------------------------------------------

  usage = (id: string) => this.usageMap.get(id)

  bump(noteId: string, kind: 'opens' | 'edits') {
    const u = this.usageMap.get(noteId) ?? { noteId, opens: 0, edits: 0, lastOpenedAt: 0 }
    const next = { ...u, [kind]: u[kind] + 1, lastOpenedAt: Date.now() }
    this.usageMap.set(noteId, next)
    void this.db.put('usage', next)
  }

  // Small persistent values: sync cursors, cached spaces, the linked folder --------------------------------

  async getKv<T>(key: string): Promise<T | undefined> {
    return (await this.db.get('kv', key)) as T | undefined
  }
  async setKv(key: string, value: unknown) {
    if (value === undefined) await this.db.delete('kv', key)
    else await this.db.put('kv', value, key)
  }
}

// Reconciling with the server ------------------------------------------------------------------------------

export interface Reconciled {
  next: Note
  /** The version that lost, to be kept in history. */
  lost?: { path: string; content: string; updatedAt: number }
  /** Set when both sides had changed. */
  winner?: 'local' | 'remote'
}

/** Decides what this device keeps when the server has a version it has not seen. Null = nothing to do. */
export function reconcile(local: Note | undefined, remote: RemoteNote, spaceId: string): Reconciled | null {
  const { rev, deviceId: _, ...fields } = remote
  const taken: Note = { ...fields, spaceId, baseRev: rev, dirty: false }
  if (!local) return { next: taken }
  if (rev <= local.baseRev) return null
  if (!local.dirty) return { next: taken }
  if (local.path === remote.path && local.content === remote.content && local.deleted === remote.deleted) return { next: taken }
  if (remote.updatedAt >= local.updatedAt) return { next: taken, lost: local, winner: 'remote' }
  return { next: { ...local, baseRev: rev }, lost: remote, winner: 'local' }
}

/**
 * Two devices can create the same file while offline. Returns the renames (or drops) that make every path in a space
 * unique again. The order is the same on every device, so they all rename the same file.
 */
export function untangle(notes: Note[]): { drop: string[]; rename: { id: string; path: string }[] } {
  const order = [...notes].sort(
    (a, b) => Number(b.baseRev > 0) - Number(a.baseRev > 0) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
  )
  const taken = new Map<string, Note>()
  const all = new Set(notes.map((n) => n.path))
  const drop: string[] = []
  const rename: { id: string; path: string }[] = []
  for (const n of order) {
    const key = n.path.toLowerCase()
    const holder = taken.get(key)
    if (!holder) taken.set(key, n)
    else if (n.baseRev === 0 && n.content === holder.content) drop.push(n.id)
    else {
      const path = freePath(n.path, all)
      all.add(path)
      rename.push({ id: n.id, path })
    }
  }
  return { drop, rename }
}
