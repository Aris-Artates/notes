/** App state and everything that happens outside components: start-up, accounts, sync timing, the linked folder. */
import { createClient } from '@supabase/supabase-js'
import { deleteDB } from 'idb'
import { useMemo } from 'react'
import { create } from 'zustand'
import { MockCloud } from './cloud/mock'
import { SupabaseCloud } from './cloud/supabase'
import type { Cloud } from './cloud/types'
import { basename, joinPath, safeFolder, safeName } from './core/markdown'
import { canEdit } from './core/permissions'
import { DEFAULT_WEIGHTS, MentionRanker, type Weights } from './core/ranking'
import { PERSONAL, type Contact, type Device, type Note, type Space, type User } from './core/types'
import { STARTER_NOTES } from './starter'
import { FolderMirror, folderPermission, pickFolder } from './storage/folder'
import { SyncEngine, type ThisDevice } from './storage/sync'
import { Vault } from './storage/vault'
import type { EngineId } from './voice/recognizers'

// `?device=phone` gives a tab its own storage, so one browser can stand in for several devices. Mock mode only.
const url = new URL(location.href)
const { VITE_SUPABASE_URL: SUPABASE_URL, VITE_SUPABASE_ANON_KEY: SUPABASE_KEY } = import.meta.env
export const MOCK = !SUPABASE_URL || !SUPABASE_KEY
export const DEVICE_TAG = (MOCK && url.searchParams.get('device')?.replace(/[^\w-]/g, '').slice(0, 30)) || 'main'

const key = (k: string) => `sotto:${DEVICE_TAG}:${k}`
export const local = {
  get<T>(k: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key(k))
      return raw === null ? fallback : (JSON.parse(raw) as T)
    } catch {
      return fallback
    }
  },
  set(k: string, value: unknown) {
    try {
      if (value === undefined) localStorage.removeItem(key(k))
      else localStorage.setItem(key(k), JSON.stringify(value))
    } catch {
      // Storage is full or blocked. Settings then last until the tab closes.
    }
  },
}

export interface Settings {
  theme: 'system' | 'light' | 'dark'
  weights: Weights
  showScores: boolean
  engine: EngineId | 'auto'
  lang: string
  autoContinue: boolean
  autoSync: boolean
  deviceName: string
}

function guessPlatform() {
  const ua = navigator.userAgent
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : 'Linux'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  return { label: `${browser} on ${os}`, phone: os === 'iOS' || os === 'Android' }
}
const platform = guessPlatform()

const defaults: Settings = {
  theme: 'system',
  weights: DEFAULT_WEIGHTS,
  showScores: false,
  engine: 'auto',
  lang: navigator.language || 'en-US',
  autoContinue: true,
  autoSync: true,
  deviceName: DEVICE_TAG !== 'main' ? DEVICE_TAG : platform.phone ? 'My phone' : 'My computer',
}

export type Modal =
  | { kind: 'settings' }
  | { kind: 'guide' }
  | { kind: 'signin' }
  | { kind: 'signout' }
  | { kind: 'join'; token: string }
  | { kind: 'new-group' }
  | { kind: 'group'; spaceId: string }
  | { kind: 'invite'; spaceId: string }
  | { kind: 'history'; noteId: string }
  | { kind: 'move'; noteId?: string; folder?: string }
  | { kind: 'new-folder'; parent: string }
  | { kind: 'delete'; ids: string[]; label: string }
  | { kind: 'access'; scope: 'folder' | 'note'; target: string; label: string }
  | { kind: 'trash' }
  | { kind: 'outbox' }

export type SyncStatus = 'signed-out' | 'idle' | 'syncing' | 'offline' | 'paused' | 'error'
export type FolderStatus = 'none' | 'linked' | 'needs-permission' | 'error'

interface State {
  ready: boolean
  bootError?: string
  /** Goes up whenever a note changes, so components know to read the vault again. */
  version: number
  user: User | null
  spaces: Space[]
  devices: Device[]
  contacts: Contact[]
  sync: { status: SyncStatus; at?: number; error?: string }
  folder: { status: FolderStatus; name?: string; error?: string }
  spaceId: string
  noteId?: string
  mode: 'edit' | 'read'
  settings: Settings
  sidebar: boolean
  links: boolean
  /** What covers the editor on a phone. */
  sheet: null | 'files' | 'search' | 'links'
  palette: boolean
  modal: Modal | null
  voice: null | { target: 'note' | 'new' }
  toasts: { id: number; text: string; action?: { label: string; run: () => void } }[]
}

const PERSONAL_SPACE: Space = {
  id: PERSONAL,
  name: 'Personal',
  kind: 'personal',
  role: 'owner',
  headRev: 0,
  members: [],
  rules: [],
  invites: [],
}

export const useApp = create<State>(() => ({
  ready: false,
  version: 0,
  user: null,
  spaces: [PERSONAL_SPACE],
  devices: [],
  contacts: [],
  sync: { status: 'signed-out' },
  folder: { status: 'none' },
  spaceId: PERSONAL,
  mode: 'edit',
  settings: { ...defaults, ...local.get<Partial<Settings>>('settings', {}) },
  sidebar: local.get('sidebar', true),
  links: local.get('links', true),
  sheet: null,
  palette: false,
  modal: null,
  voice: null,
  toasts: [],
}))
const set = useApp.setState
const get = useApp.getState

export let vault: Vault
export const cloud: Cloud = MOCK ? new MockCloud(DEVICE_TAG) : new SupabaseCloud(createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce' } }))
export const ranker = new MentionRanker<Note>()

let engine: SyncEngine | undefined
let mirror: FolderMirror | undefined

const thisDevice = (): ThisDevice => {
  let id = local.get<string>('device-id', '')
  if (!id) local.set('device-id', (id = crypto.randomUUID()))
  return { id, name: get().settings.deviceName, platform: platform.label }
}
export const deviceId = () => thisDevice().id

// Small helpers --------------------------------------------------------------------------------------------

let toastId = 0
export function toast(text: string, action?: { label: string; run: () => void }) {
  const id = ++toastId
  set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, action }] }))
  setTimeout(() => dismissToast(id), action ? 9000 : 6000)
}
export const dismissToast = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const openModal = (modal: Modal | null) => set({ modal })

export function saveSettings(patch: Partial<Settings>) {
  set((s) => ({ settings: { ...s.settings, ...patch } }))
  local.set('settings', get().settings)
  if ('theme' in patch) applyTheme()
  if ('autoSync' in patch) {
    if (patch.autoSync) void syncNow()
    else if (get().user) set((s) => ({ sync: { ...s.sync, status: 'paused' } }))
  }
}

const darkQuery = matchMedia('(prefers-color-scheme: dark)')
function applyTheme() {
  const { theme } = get().settings
  document.documentElement.dataset.theme = theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : theme
}

export const useNotes = (spaceId?: string): Note[] => {
  const version = useApp((s) => s.version)
  const current = useApp((s) => spaceId ?? s.spaceId)
  return useMemo(() => {
    void version
    return vault.inSpace(current)
  }, [version, current])
}
export const useNote = (id?: string): Note | undefined => {
  useApp((s) => s.version)
  const note = id ? vault.get(id) : undefined
  return note?.deleted ? undefined : note
}
export const useSpace = (): Space => useApp((s) => s.spaces.find((x) => x.id === s.spaceId) ?? s.spaces[0])

export function editable(note: Pick<Note, 'spaceId' | 'path'> & { id?: string }): boolean {
  const { spaces, user } = get()
  return canEdit(spaces.find((s) => s.id === note.spaceId), user?.id, note.path, note.id)
}

// Notes ----------------------------------------------------------------------------------------------------

/** The open editor, so voice notes can go in at the cursor. */
export const editorRef: { current: { noteId: string; insertBlock(md: string): void } | null } = { current: null }

export function openNote(id: string | undefined) {
  const note = id ? vault.get(id) : undefined
  set((s) => ({ noteId: id, sheet: null, palette: false, spaceId: note?.spaceId ?? s.spaceId }))
  local.set('open', { spaceId: get().spaceId, noteId: id })
  if (id) vault.bump(id, 'opens')
}

export function selectSpace(spaceId: string) {
  const latest = [...vault.inSpace(spaceId)].sort((a, b) => b.updatedAt - a.updatedAt)[0]
  set({ spaceId, noteId: latest?.id })
  local.set('open', { spaceId, noteId: latest?.id })
}

export async function newNote(opts: { folder?: string; name?: string; content?: string; spaceId?: string } = {}) {
  const spaceId = opts.spaceId ?? get().spaceId
  const path = joinPath(opts.folder ?? '', `${safeName(opts.name ?? 'Untitled')}.md`)
  if (!editable({ spaceId, path })) {
    toast('You can only view this folder.')
    return undefined
  }
  const note = await vault.create(spaceId, path, opts.content ?? '')
  openNote(note.id)
  set({ mode: 'edit' })
  return note
}

/** Creates a note without opening it, for a link to a file that does not exist yet. */
export const createQuietly = (name: string, folder: string) =>
  vault.create(get().spaceId, joinPath(folder, `${safeName(name)}.md`))

export async function moveNote(id: string, folder: string, name?: string) {
  const note = vault.get(id)
  if (!note) return
  const path = joinPath(safeFolder(folder), `${safeName(name ?? basename(note.path))}.md`)
  if (path === note.path) return
  if (!editable(note) || !editable({ ...note, path })) return toast('You need edit access to both folders to move this note.')
  await vault.move([{ id, path }])
}

export async function moveFolder(from: string, to: string) {
  const target = safeFolder(to)
  if (!target || target === from) return
  if (`${target}/`.startsWith(`${from}/`)) return toast('A folder cannot go inside itself.')
  const { spaceId, spaces } = get()
  const space = spaces.find((s) => s.id === spaceId)!
  const inside = vault.inSpace(spaceId).filter((n) => n.path.startsWith(`${from}/`))
  const rules = space.rules.filter((r) => r.scope === 'folder' && `${r.target}/`.startsWith(`${from}/`))
  if (rules.length && space.role !== 'owner') return toast('This folder has its own access settings, so only the owner can move it.')
  if (!inside.every((n) => editable(n) && editable({ ...n, path: joinPath(target, n.path.slice(from.length + 1)) }))) {
    return toast('You need edit access to everything in this folder to move it.')
  }
  try {
    // New rules first, so the folder is never open in between.
    for (const r of rules) await cloud.setRule(spaceId, 'folder', target + r.target.slice(from.length), r.userId, r.role)
    await vault.moveFolder(spaceId, from, target)
    if (rules.length) {
      await syncNow()
      for (const r of rules) await cloud.setRule(spaceId, 'folder', r.target, r.userId, null)
    }
  } catch (e) {
    toast(`The folder could not be moved: ${message(e)}`)
  }
}

export async function deleteNotes(ids: string[]) {
  if (!ids.every((id) => editable(vault.get(id)!))) return toast('You can only view some of these notes.')
  const { noteId } = get()
  await vault.remove(ids)
  if (noteId && ids.includes(noteId)) openNote(undefined)
  toast(ids.length === 1 ? 'Note moved to trash.' : `${ids.length} notes moved to trash.`, {
    label: 'Undo',
    run: () => void Promise.all(ids.map((id) => vault.restore(id))),
  })
}

export async function importFiles(files: FileList) {
  let last: Note | undefined
  for (const f of files) last = await vault.create(get().spaceId, `${safeName(f.name.replace(/\.(md|markdown|txt)$/i, ''))}.md`, await f.text())
  if (last) openNote(last.id)
}

export function downloadNote(note: Note) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([note.content], { type: 'text/markdown' }))
  a.download = `${basename(note.path)}.md`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

/** Puts dictated blocks into the open note at the cursor, at the end of a note, or into a new one. */
export async function placeVoice(markdown: string, target: 'note' | 'new', name?: string) {
  const { noteId, spaceId } = get()
  const note = noteId ? vault.get(noteId) : undefined
  if (target === 'note' && note && editable(note)) {
    if (editorRef.current?.noteId === note.id) editorRef.current.insertBlock(markdown)
    else await vault.edit(note.id, note.content.trim() ? `${note.content.trimEnd()}\n\n${markdown}\n` : `${markdown}\n`)
    return
  }
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const path = `${safeName(name ?? `Voice note ${stamp}`)}.md`
  const home = editable({ spaceId, path }) ? spaceId : PERSONAL
  if (home !== spaceId) toast('You can only view this group, so the note went to your personal notes.')
  await newNote({ name: basename(path), content: `${markdown}\n`, spaceId: home })
}

// Sync -----------------------------------------------------------------------------------------------------

let syncTimer: ReturnType<typeof setTimeout> | undefined
let running: Promise<void> | undefined
let again = false

function scheduleSync(delay = 1500) {
  if (!get().user || !get().settings.autoSync) return
  clearTimeout(syncTimer)
  syncTimer = setTimeout(() => void syncNow(), delay)
}

export function syncNow(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = syncOnce().finally(() => {
    running = undefined
    if (again) {
      again = false
      scheduleSync(50)
    }
  })
  return running
}

async function syncOnce() {
  if (!engine || !get().user) return
  if (!navigator.onLine) return set((s) => ({ sync: { ...s.sync, status: 'offline' } }))
  set((s) => ({ sync: { ...s.sync, status: 'syncing' } }))
  const mine = engine
  const opened = vault.get(get().noteId ?? '')
  try {
    const report = await mine.run()
    if (mine !== engine) return
    if (report.revoked) {
      local.set('device-id', undefined)
      await cloud.signOut()
      toast('This device was removed from your account. Your notes are still here.')
      return
    }
    const s = get()
    const gone = !report.spaces.some((x) => x.id === s.spaceId)
    set({
      spaces: report.spaces,
      devices: report.devices,
      contacts: report.contacts,
      sync: { status: s.settings.autoSync ? 'idle' : 'paused', at: Date.now() },
    })
    if (gone) selectSpace(PERSONAL)
    else if (s.noteId && !vault.get(s.noteId)) {
      // This device's copy was replaced by the account's note of the same name.
      const twin = opened && vault.inSpace(s.spaceId).find((n) => n.path === opened.path)
      set({ noteId: twin?.id })
      local.set('open', { spaceId: s.spaceId, noteId: twin?.id })
    }
    report.notices.slice(0, 3).forEach((n) => toast(n))
    void mirrorNow()
  } catch (e) {
    if (mine !== engine) return
    console.error('sync failed', e)
    set((s) => ({ sync: { ...s.sync, status: navigator.onLine ? 'error' : 'offline', error: message(e) } }))
  }
}

// Accounts and which local database belongs to whom --------------------------------------------------------

interface Registry {
  active: string
  owners: Record<string, string>
}
const registry = () => local.get<Registry>('vaults', { active: '', owners: {} })
const newVaultName = () => `sotto-${DEVICE_TAG}-${crypto.randomUUID().slice(0, 8)}`

async function useVault(name: string) {
  mirror = undefined
  engine = undefined
  vault?.close()
  vault = await Vault.open(name)
  vault.subscribe((isLocal) => {
    set((s) => ({ version: s.version + 1 }))
    if (isLocal) {
      scheduleSync()
      scheduleMirror()
    }
  })
  if (!(await vault.getKv('seeded'))) {
    const now = Date.now()
    const notes = STARTER_NOTES.map((n, i) => ({
      id: crypto.randomUUID(),
      spaceId: PERSONAL,
      ...n,
      createdAt: now - i,
      updatedAt: now - i,
      deleted: false,
      baseRev: 0,
      dirty: true,
    }))
    await vault.put(notes, false)
    await vault.setKv('seeded', true)
    await vault.setKv('starters', notes.map((n) => n.id))
  }
  const open = local.get<{ spaceId: string; noteId?: string }>('open', { spaceId: PERSONAL })
  const spaces = (await vault.getKv<Space[]>('spaces')) ?? [PERSONAL_SPACE]
  const spaceId = spaces.some((s) => s.id === open.spaceId) ? open.spaceId : PERSONAL
  const opened = open.noteId ? vault.get(open.noteId) : undefined
  const welcome = vault.inSpace(spaceId).find((n) => n.path === 'Welcome.md')
  set((s) => ({
    spaces,
    spaceId,
    noteId: opened && !opened.deleted && opened.spaceId === spaceId ? opened.id : welcome?.id,
    version: s.version + 1,
  }))
  await openFolder(false)
}

async function setUser(user: User | null) {
  if (user) {
    const reg = registry()
    let name = reg.owners[user.id]
    if (!name) {
      // Notes written before the first sign-in belong to that person. Anyone after them gets a fresh vault.
      const claimed = Object.values(reg.owners).includes(reg.active)
      name = claimed ? newVaultName() : reg.active
      reg.owners[user.id] = name
    }
    if (name !== vault.name) {
      local.set('open', undefined)
      await useVault(name)
    }
    local.set('vaults', { ...reg, active: name })
    engine = new SyncEngine(vault, cloud, thisDevice(), user.id)
    set({ user, sync: { status: get().settings.autoSync ? 'idle' : 'paused' } })
    if (get().settings.autoSync) void syncNow()
  } else {
    engine = undefined
    set({ user: null, devices: [], contacts: [], sync: { status: 'signed-out' } })
  }
}

export async function signOut(erase: boolean) {
  if (erase) {
    const name = vault.name
    const reg = registry()
    for (const [id, v] of Object.entries(reg.owners)) if (v === name) delete reg.owners[id]
    await cloud.signOut()
    const next = newVaultName()
    local.set('vaults', { ...reg, active: next })
    local.set('open', undefined)
    await useVault(next)
    await deleteDB(name)
  } else await cloud.signOut()
}

export function renameDevice(name: string) {
  const deviceName = name.trim() || defaults.deviceName
  saveSettings({ deviceName })
  const { user } = get()
  if (user) {
    engine = new SyncEngine(vault, cloud, thisDevice(), user.id)
    scheduleSync(200)
  }
}

// Linked folder --------------------------------------------------------------------------------------------

let mirrorTimer: ReturnType<typeof setTimeout> | undefined
const scheduleMirror = () => {
  clearTimeout(mirrorTimer)
  if (mirror) mirrorTimer = setTimeout(() => void mirrorNow(), 800)
}

async function mirrorNow() {
  if (!mirror) return
  const mine = mirror
  try {
    await mine.reconcile()
    if (mine !== mirror) return
    set((s) => ({ folder: { ...s.folder, status: 'linked', error: undefined } }))
  } catch (e) {
    // Unlinked, or another folder was chosen, while this pass was running.
    if (mine !== mirror) return
    const denied = e instanceof DOMException && e.name === 'NotAllowedError'
    set((s) => ({ folder: { ...s.folder, status: denied ? 'needs-permission' : 'error', error: message(e) } }))
  }
}

/** Starts mirroring to the saved folder. Browsers only let a click ask for permission, hence `ask`. */
export async function openFolder(ask: boolean) {
  const handle = await vault.getKv<FileSystemDirectoryHandle>('folder')
  if (!handle) return set({ folder: { status: 'none' } })
  if (!(await folderPermission(handle, ask))) return set({ folder: { status: 'needs-permission', name: handle.name } })
  mirror = new FolderMirror(vault, handle, () => get().spaces, () => get().user?.id)
  set({ folder: { status: 'linked', name: handle.name } })
  await mirrorNow()
}

export async function linkFolder(chosen?: FileSystemDirectoryHandle) {
  let handle = chosen
  try {
    handle ??= await pickFolder()
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    return toast(`That folder could not be opened: ${message(e)}`)
  }
  await vault.setKv('folder-states', undefined)
  await vault.setKv('folder', handle)
  await openFolder(true)
}

export async function unlinkFolder() {
  mirror = undefined
  await vault.setKv('folder', undefined)
  await vault.setKv('folder-states', undefined)
  set({ folder: { status: 'none' } })
}

// Start-up -------------------------------------------------------------------------------------------------

export async function boot() {
  applyTheme()
  darkQuery.addEventListener('change', applyTheme)
  try {
    const reg = registry()
    if (!reg.active) {
      reg.active = newVaultName()
      local.set('vaults', reg)
    }
    await useVault(reg.active)
    await setUser(await cloud.user())
  } catch (e) {
    console.error(e)
    return set({ bootError: message(e) })
  }
  set({ ready: true })

  const switching = { last: get().user?.id }
  cloud.onUser((u) => {
    // Supabase repeats SIGNED_IN whenever the tab regains focus.
    if (u?.id === switching.last) return
    switching.last = u?.id
    void setUser(u)
  })
  cloud.subscribe(() => scheduleSync(150))

  window.addEventListener('online', () => scheduleSync(100))
  window.addEventListener('offline', () => get().user && set((s) => ({ sync: { ...s.sync, status: 'offline' } })))
  const wake = () => {
    if (document.visibilityState !== 'visible') return
    scheduleSync(100)
    void mirrorNow()
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('focus', wake)
  setInterval(() => document.visibilityState === 'visible' && scheduleSync(0), 60_000)
  setInterval(() => document.visibilityState === 'visible' && void mirrorNow(), 10_000)
  // Ask the browser not to clear notes when the disk runs low.
  void navigator.storage?.persist?.()

  // The link is kept across the trip to Google's sign-in page and back.
  const token = url.searchParams.get('join') ?? local.get<string>('pending-join', '')
  if (token) {
    local.set('pending-join', token)
    openModal({ kind: 'join', token })
  }
  if (url.searchParams.has('voice')) set({ voice: { target: 'new' } })
  if (url.searchParams.has('join') || url.searchParams.has('voice')) {
    url.searchParams.delete('join')
    url.searchParams.delete('voice')
    history.replaceState(null, '', url)
  }
}
