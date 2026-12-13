/**
 * Mirrors the vault to a real folder of .md files, both ways (File System Access API). The folder can be an existing
 * Obsidian vault. Personal notes sit at the top, groups under Shared/<group name>/.
 */
import { freePath } from '../core/markdown'
import { canEdit } from '../core/permissions'
import { PERSONAL, type Note, type Space } from '../core/types'
import type { Vault } from './vault'

const SHARED = 'Shared'

interface FileState {
  path: string
  modified: number
  size: number
  /** What the file held when it last matched the note. */
  text: string
}
type States = Record<string, FileState>

interface DiskFile {
  path: string
  file: File
}

export const folderAccessAvailable = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>
}

export const pickFolder = () =>
  (window as unknown as { showDirectoryPicker(o: object): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker({
    id: 'sotto-vault',
    mode: 'readwrite',
  })

export async function folderPermission(handle: FileSystemDirectoryHandle, ask: boolean): Promise<boolean> {
  const h = handle as PermissionHandle
  if (!h.queryPermission) return true
  if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') return true
  return ask && (await h.requestPermission!({ mode: 'readwrite' })) === 'granted'
}

async function walk(dir: FileSystemDirectoryHandle, prefix = '', out: DiskFile[] = []): Promise<DiskFile[]> {
  for await (const [name, entry] of dir.entries()) {
    if (name.startsWith('.')) continue
    const path = prefix ? `${prefix}/${name}` : name
    if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, path, out)
    else if (/\.md$/i.test(name)) out.push({ path, file: await (entry as FileSystemFileHandle).getFile() })
  }
  return out
}

export class FolderMirror {
  private vault: Vault
  private root: FileSystemDirectoryHandle
  private spaces: () => Space[]
  private userId: () => string | undefined
  private running: Promise<void> | undefined

  constructor(vault: Vault, root: FileSystemDirectoryHandle, spaces: () => Space[], userId: () => string | undefined) {
    this.vault = vault
    this.root = root
    this.spaces = spaces
    this.userId = userId
  }

  /** Compares folder and vault and brings them in line. Safe to call often. */
  reconcile(): Promise<void> {
    const pass = () => this.pass()
    const start = () =>
      typeof navigator !== 'undefined' && navigator.locks
        ? (navigator.locks.request(`folder:${this.vault.name}`, pass) as Promise<void>)
        : pass()
    return (this.running ??= start().finally(() => (this.running = undefined)))
  }

  private groupFolder(group: Space) {
    const clean = (s: Space) => s.name.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Group'
    const name = clean(group)
    const twin = this.spaces().some((s) => s.kind === 'group' && s.id < group.id && clean(s).toLowerCase() === name.toLowerCase())
    return twin ? `${name} ${group.id.slice(0, 4)}` : name
  }
  private diskPath(note: Note): string | undefined {
    if (note.spaceId === PERSONAL) return note.path
    const group = this.spaces().find((s) => s.id === note.spaceId)
    return group && `${SHARED}/${this.groupFolder(group)}/${note.path}`
  }
  private fromDisk(path: string): { spaceId: string; path: string } | undefined {
    if (!path.startsWith(`${SHARED}/`)) return { spaceId: PERSONAL, path }
    for (const s of this.spaces()) {
      const prefix = `${SHARED}/${this.groupFolder(s)}/`
      if (s.kind === 'group' && path.startsWith(prefix)) return { spaceId: s.id, path: path.slice(prefix.length) }
    }
    return undefined
  }
  private editable(note: { spaceId: string; path: string; id?: string }) {
    return canEdit(this.spaces().find((s) => s.id === note.spaceId), this.userId(), note.path, note.id)
  }

  private async dirFor(path: string, create: boolean) {
    let dir = this.root
    const parts = path.split('/')
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create })
    return { dir, name: parts[parts.length - 1] }
  }
  private async write(path: string, text: string): Promise<FileState> {
    const { dir, name } = await this.dirFor(path, true)
    const handle = await dir.getFileHandle(name, { create: true })
    const out = await handle.createWritable()
    await out.write(text)
    await out.close()
    const file = await handle.getFile()
    return { path, modified: file.lastModified, size: file.size, text }
  }
  private async erase(path: string) {
    try {
      const { dir, name } = await this.dirFor(path, false)
      await dir.removeEntry(name)
    } catch {
      // Already gone.
    }
  }

  /**
   * The file behind a remembered path. Windows and macOS ignore letter case, so a note renamed from ideas to Ideas can
   * still be listed under the old spelling. Opening it by the new one shows whether it is the same file.
   */
  private async locate(path: string, disk: Map<string, DiskFile>): Promise<DiskFile | undefined> {
    const exact = disk.get(path)
    if (exact) return exact
    const twin = [...disk.values()].find((f) => f.path.toLowerCase() === path.toLowerCase())
    if (!twin) return undefined
    try {
      const { dir, name } = await this.dirFor(path, false)
      await dir.getFileHandle(name)
      return twin
    } catch {
      return undefined
    }
  }

  private async pass() {
    const { vault } = this
    const states: States = (await vault.getKv<States>('folder-states')) ?? {}
    const disk = new Map((await walk(this.root)).map((f) => [f.path, f]))
    const tracked = Object.entries(states)

    const files = new Map<string, DiskFile>()
    for (const [id, s] of tracked) {
      const file = await this.locate(s.path, disk)
      if (file) files.set(id, file)
    }

    // An unplugged drive or an emptied folder looks like "everything was deleted". Never act on that.
    if (tracked.length > 3 && !files.size) {
      throw new Error('The linked folder is empty, so nothing was changed here. If the folder moved, link it again.')
    }

    const claimed = new Set([...files.values()].map((f) => f.path))
    const strangers = new Map([...disk].filter(([p]) => !claimed.has(p)))

    for (const [id, state] of tracked) {
      const note = vault.get(id)
      const found = files.get(id)
      const wanted = note && !note.deleted ? this.diskPath(note) : undefined
      if (!note || !wanted) {
        // Deleted in the app, or its group is gone. A file edited meanwhile comes back as a new note below.
        if (found && (await found.file.text()) !== state.text) strangers.set(state.path, found)
        else await this.erase(state.path)
        delete states[id]
        continue
      }
      const noteChanged = note.content !== state.text || wanted !== state.path

      if (!found) {
        if (noteChanged || !this.editable(note)) {
          states[id] = await this.write(wanted, note.content)
          continue
        }
        // Renamed outside the app: the same text under a name nobody claims. Otherwise it was deleted.
        let moved: DiskFile | undefined
        for (const s of strangers.values()) if (s.file.size === state.size && (await s.file.text()) === state.text) moved = s
        const place = moved && this.fromDisk(moved.path)
        if (moved && place?.spaceId === note.spaceId) {
          strangers.delete(moved.path)
          states[id] = { ...state, path: moved.path, modified: moved.file.lastModified }
          await vault.move([{ id, path: place.path }])
        } else {
          delete states[id]
          await vault.remove([id])
        }
        continue
      }

      const touched = found.file.lastModified !== state.modified || found.file.size !== state.size
      const text = touched ? await found.file.text() : state.text
      if (text !== state.text) {
        const mine = { ...note, content: text, updatedAt: found.file.lastModified }
        if (this.editable(note) && (note.content === state.text || found.file.lastModified > note.updatedAt)) {
          await vault.snapshot(note, note.content === state.text ? 'external' : 'conflict')
          await vault.edit(id, text)
        } else await vault.snapshot(mine, 'conflict')
      }
      const current = vault.get(id)!
      if (current.content !== text || wanted !== state.path) {
        const others = [...disk.keys()].filter((p) => p !== found.path)
        const path = wanted === state.path ? wanted : freePath(wanted, others)
        // With only the letter case changed, both names can be the same file, so the old one has to go first.
        const sameName = path !== state.path && path.toLowerCase() === state.path.toLowerCase()
        if (sameName) await this.erase(state.path)
        states[id] = await this.write(path, current.content)
        if (path !== state.path && !sameName) await this.erase(state.path)
      } else states[id] = { path: state.path, modified: found.file.lastModified, size: found.file.size, text }
    }

    const byPath = new Map(vault.all().filter((n) => !states[n.id]).map((n) => [this.diskPath(n)?.toLowerCase(), n]))
    for (const { path, file } of strangers.values()) {
      const place = this.fromDisk(path)
      if (!place) continue
      const text = await file.text()
      const onDisk = { path, modified: file.lastModified, size: file.size, text }
      const same = byPath.get(path.toLowerCase())
      if (!same) {
        if (!this.editable(place)) continue
        const note = await vault.create(place.spaceId, place.path.replace(/\.md$/i, '.md'), text)
        states[note.id] = onDisk
      } else if (same.content === text) states[same.id] = onDisk
      else if (file.lastModified > same.updatedAt && this.editable(same)) {
        await vault.snapshot(same, 'conflict')
        await vault.edit(same.id, text)
        states[same.id] = onDisk
      } else {
        await vault.snapshot({ ...same, content: text, updatedAt: file.lastModified }, 'conflict')
        states[same.id] = await this.write(path, same.content)
      }
    }

    for (const note of vault.all()) {
      const path = states[note.id] ? undefined : this.diskPath(note)
      if (path) states[note.id] = await this.write(path, note.content)
    }
    await vault.setKv('folder-states', states)
  }
}
