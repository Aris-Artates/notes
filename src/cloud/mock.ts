/**
 * A stand-in for the Supabase backend that lives in this browser. Every tab shares it, so two tabs opened with
 * different ?device= names behave like two devices on one account (or two people). It follows the same rules as
 * supabase/migrations/0001_sotto.sql, and tests/cloud-contract.test.ts holds both to the same scenarios.
 */
import { openDB, type IDBPDatabase } from 'idb'
import { effectiveRole } from '../core/permissions'
import type { AccessRule, Contact, RemoteNote, Revision, Role, Space, User } from '../core/types'
import type { Cloud, Hello, InvitePeek, InviteResult, Outgoing, PushResult } from './types'

export const DEMO_ACCOUNTS: User[] = [
  { id: '00000000-0000-4000-8000-00000000000a', email: 'alex@example.com', name: 'Alex Moreau' },
  { id: '00000000-0000-4000-8000-00000000000b', email: 'priya@example.com', name: 'Priya Nair' },
  { id: '00000000-0000-4000-8000-00000000000c', email: 'sam@example.com', name: 'Sam Okafor' },
]

export interface MockMail {
  id: string
  to: string
  subject: string
  body: string
  link: string
  sentAt: number
}

interface State {
  users: User[]
  spaces: { id: string; name: string; kind: 'personal' | 'group'; createdBy: string; headRev: number }[]
  memberships: { spaceId: string; userId: string; role: Role }[]
  rules: (AccessRule & { spaceId: string })[]
  notes: RemoteNote[]
  revisions: Revision[]
  devices: { id: string; userId: string; name: string; platform: string; lastSeenAt: number; revoked: boolean }[]
  invites: {
    id: string
    spaceId: string
    email: string
    role: 'editor' | 'viewer'
    token: string
    invitedBy: string
    createdAt: number
    expiresAt: number
    acceptedAt: number | null
  }[]
  mail: MockMail[]
}

const fresh = (): State => ({
  users: [],
  spaces: [],
  memberships: [],
  rules: [],
  notes: [],
  revisions: [],
  devices: [],
  invites: [],
  mail: [],
})

const id = () => crypto.randomUUID()
const DB = 'sotto-mock-server'

export class MockCloud implements Cloud {
  readonly kind = 'mock'
  private db: Promise<IDBPDatabase>
  private bus = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(DB)
  private listeners = new Set<() => void>()
  private authListeners = new Set<(u: User | null) => void>()
  private sessionKey: string

  /** `device` separates sign-ins, so each ?device= tab can be a different account. */
  constructor(device: string, dbName = DB) {
    this.sessionKey = `sotto:${device}:mock-session`
    this.db = openDB(dbName, 1, { upgrade: (d) => void d.createObjectStore('state') })
    if (this.bus) this.bus.onmessage = () => this.listeners.forEach((fn) => fn())
  }

  /** One IndexedDB transaction per call, so calls from several tabs cannot interleave. */
  private async run<T>(fn: (s: State) => T): Promise<T> {
    const tx = (await this.db).transaction('state', 'readwrite')
    const before = JSON.stringify(((await tx.store.get('state')) as State | undefined) ?? fresh())
    const state = JSON.parse(before) as State
    let result: T
    try {
      result = fn(state)
    } catch (e) {
      tx.abort()
      await tx.done.catch(() => {})
      throw e
    }
    // Last-seen times alone are not news, or two tabs would wake each other forever.
    const news = (s: State) => JSON.stringify({ ...s, devices: s.devices.map((d) => ({ ...d, lastSeenAt: 0 })) })
    const changed = news(state) !== news(JSON.parse(before))
    await tx.store.put(state, 'state')
    await tx.done
    if (changed) {
      this.bus?.postMessage(1)
      this.listeners.forEach((fn) => fn())
    }
    return structuredClone(result)
  }

  private session(): User | null {
    const raw = localStorage.getItem(this.sessionKey)
    return raw ? (JSON.parse(raw) as User) : null
  }
  private me(s: State): User {
    const me = s.users.find((u) => u.id === this.session()?.id)
    if (!me) throw new Error('Sign in first')
    return me
  }
  private roleIn(s: State, spaceId: string, userId: string) {
    return s.memberships.find((m) => m.spaceId === spaceId && m.userId === userId)?.role
  }
  private ownGroup(s: State, spaceId: string) {
    const space = s.spaces.find((x) => x.id === spaceId)
    if (space?.kind !== 'group' || this.roleIn(s, spaceId, this.me(s).id) !== 'owner') {
      throw new Error('Only the group owner can do that')
    }
    return space
  }

  async user() {
    return this.session()
  }
  onUser(fn: (user: User | null) => void) {
    this.authListeners.add(fn)
    return () => void this.authListeners.delete(fn)
  }
  async signIn(email = DEMO_ACCOUNTS[0].email) {
    const address = email.trim().toLowerCase()
    const user = await this.run((s) => {
      let u = s.users.find((x) => x.email === address)
      if (!u) {
        u = DEMO_ACCOUNTS.find((x) => x.email === address) ?? { id: id(), email: address, name: address.split('@')[0] }
        s.users.push(u)
      }
      return u
    })
    localStorage.setItem(this.sessionKey, JSON.stringify(user))
    this.authListeners.forEach((fn) => fn(user))
  }
  async signOut() {
    localStorage.removeItem(this.sessionKey)
    this.authListeners.forEach((fn) => fn(null))
  }

  hello(device: { id: string; name: string; platform: string }): Promise<Hello> {
    return this.run((s): Hello => {
      const me = this.me(s)
      if (!s.spaces.some((x) => x.kind === 'personal' && x.createdBy === me.id)) {
        const space = { id: id(), name: 'Personal', kind: 'personal' as const, createdBy: me.id, headRev: 0 }
        s.spaces.push(space)
        s.memberships.push({ spaceId: space.id, userId: me.id, role: 'owner' })
      }
      let d = s.devices.find((x) => x.id === device.id && x.userId === me.id)
      if (!d) {
        d = { ...device, userId: me.id, lastSeenAt: 0, revoked: false }
        s.devices.push(d)
      }
      if (d.revoked) return { revoked: true, spaces: [], devices: [], contacts: [] }
      Object.assign(d, { name: device.name, platform: device.platform, lastSeenAt: Date.now() })

      const spaces = s.memberships
        .filter((m) => m.userId === me.id)
        .map((m): Space => {
          const x = s.spaces.find((y) => y.id === m.spaceId)!
          const open = s.invites.filter((i) => i.spaceId === x.id && !i.acceptedAt && i.expiresAt > Date.now())
          return {
            id: x.id,
            name: x.name,
            kind: x.kind,
            role: m.role,
            headRev: x.headRev,
            members: s.memberships
              .filter((y) => y.spaceId === x.id)
              .map((y) => {
                const u = s.users.find((z) => z.id === y.userId)!
                return { userId: u.id, email: u.email, name: u.name, avatar: u.avatar, role: y.role }
              }),
            rules: s.rules.filter((r) => r.spaceId === x.id).map(({ spaceId: _, ...r }) => r),
            invites:
              m.role === 'owner'
                ? open.map((i) => ({ id: i.id, email: i.email, role: i.role, createdAt: i.createdAt, expiresAt: i.expiresAt }))
                : [],
          }
        })
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'personal' ? -1 : 1))

      const contacts = new Map<string, Contact>()
      for (const i of s.invites) {
        if (i.invitedBy === me.id) contacts.set(i.email, { email: i.email, name: i.email.split('@')[0] })
      }
      for (const { members } of spaces) {
        for (const p of members) if (p.userId !== me.id) contacts.set(p.email, { email: p.email, name: p.name, avatar: p.avatar })
      }
      return {
        revoked: false,
        spaces,
        devices: s.devices
          .filter((x) => x.userId === me.id && !x.revoked)
          .map((x) => ({ id: x.id, name: x.name, platform: x.platform, lastSeenAt: x.lastSeenAt }))
          .sort((a, b) => b.lastSeenAt - a.lastSeenAt),
        contacts: [...contacts.values()].sort((a, b) => a.name.localeCompare(b.name)),
      }
    })
  }
  revokeDevice(deviceId: string) {
    return this.run((s) => {
      const me = this.me(s)
      for (const d of s.devices) if (d.id === deviceId && d.userId === me.id) d.revoked = true
    })
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  pull(spaceId: string, since: number, limit: number) {
    return this.run((s) => {
      if (!this.roleIn(s, spaceId, this.me(s).id)) throw new Error('Not a member')
      return s.notes
        .filter((n) => n.spaceId === spaceId && n.rev > since)
        .sort((a, b) => a.rev - b.rev)
        .slice(0, limit)
    })
  }

  push(n: Outgoing, deviceId: string): Promise<PushResult> {
    return this.run((s): PushResult => {
      const me = this.me(s)
      const role = this.roleIn(s, n.spaceId, me.id)
      const cur = s.notes.find((x) => x.id === n.id)
      if (!role || (cur && cur.spaceId !== n.spaceId)) return { status: 'denied', note: null }
      const rules = s.rules.filter((r) => r.spaceId === n.spaceId)
      const blocked = (path: string) => effectiveRole(role, rules, me.id, path, n.id) === 'viewer'
      if (blocked(n.path) || (cur && blocked(cur.path))) return { status: 'denied', note: cur ?? null }

      const at = Math.min(n.updatedAt, Date.now() + 60_000)
      const keep = (v: { path: string; content: string; updatedAt: number }, reason: Revision['reason'], device: string) =>
        s.revisions.push({
          id: id(),
          noteId: n.id,
          path: v.path,
          content: v.content,
          updatedAt: v.updatedAt,
          savedAt: Date.now(),
          reason,
          deviceName: s.devices.find((d) => d.id === device && d.userId === me.id)?.name,
        })
      if (cur) {
        if (cur.path === n.path && cur.content === n.content && cur.deleted === n.deleted) return { status: 'ok', note: cur }
        const behind = cur.rev !== n.baseRev
        if (behind && (cur.updatedAt > at || (cur.updatedAt === at && cur.deviceId > deviceId))) {
          keep({ ...n, updatedAt: at }, 'conflict', deviceId)
          return { status: 'stale', note: cur }
        }
        if (behind || n.deleted || at - cur.updatedAt > 600_000) {
          keep(cur, behind ? 'conflict' : n.deleted ? 'delete' : 'edit', cur.deviceId)
        }
      }
      const space = s.spaces.find((x) => x.id === n.spaceId)!
      const { baseRev: _, ...rest } = n
      const next: RemoteNote = { ...rest, createdAt: cur?.createdAt ?? n.createdAt, updatedAt: at, rev: ++space.headRev, deviceId }
      if (cur) Object.assign(cur, next)
      else s.notes.push(next)
      return { status: 'ok', note: next }
    })
  }
  revisions(noteId: string) {
    return this.run((s) => {
      const note = s.notes.find((n) => n.id === noteId)
      if (!note || !this.roleIn(s, note.spaceId, this.me(s).id)) return []
      return s.revisions
        .filter((r) => r.noteId === noteId)
        .sort((a, b) => b.savedAt - a.savedAt)
        .slice(0, 100)
    })
  }

  createGroup(name: string) {
    return this.run((s) => {
      const me = this.me(s)
      const trimmed = name.trim()
      if (!trimmed) throw new Error('A group needs a name')
      const space = { id: id(), name: trimmed, kind: 'group' as const, createdBy: me.id, headRev: 0 }
      s.spaces.push(space)
      s.memberships.push({ spaceId: space.id, userId: me.id, role: 'owner' })
      return space.id
    })
  }
  renameGroup(spaceId: string, name: string) {
    return this.run((s) => void (this.ownGroup(s, spaceId).name = name.trim()))
  }
  deleteGroup(spaceId: string) {
    return this.run((s) => {
      this.ownGroup(s, spaceId)
      const gone = new Set(s.notes.filter((n) => n.spaceId === spaceId).map((n) => n.id))
      s.spaces = s.spaces.filter((x) => x.id !== spaceId)
      s.memberships = s.memberships.filter((x) => x.spaceId !== spaceId)
      s.rules = s.rules.filter((x) => x.spaceId !== spaceId)
      s.invites = s.invites.filter((x) => x.spaceId !== spaceId)
      s.notes = s.notes.filter((x) => x.spaceId !== spaceId)
      s.revisions = s.revisions.filter((x) => !gone.has(x.noteId))
    })
  }
  setMemberRole(spaceId: string, userId: string, role: 'editor' | 'viewer') {
    return this.run((s) => {
      this.ownGroup(s, spaceId)
      const m = s.memberships.find((x) => x.spaceId === spaceId && x.userId === userId)
      if (m && m.role !== 'owner') m.role = role
    })
  }
  removeMember(spaceId: string, userId: string) {
    return this.run((s) => {
      if (userId !== this.me(s).id) this.ownGroup(s, spaceId)
      if (this.roleIn(s, spaceId, userId) === 'owner') return
      s.memberships = s.memberships.filter((m) => m.spaceId !== spaceId || m.userId !== userId)
      s.rules = s.rules.filter((r) => r.spaceId !== spaceId || r.userId !== userId)
    })
  }
  setRule(spaceId: string, scope: 'folder' | 'note', target: string, userId: string | null, role: 'editor' | 'viewer' | null) {
    return this.run((s) => {
      this.ownGroup(s, spaceId)
      if (userId && !this.roleIn(s, spaceId, userId)) throw new Error('That person is not in this group')
      s.rules = s.rules.filter((r) => r.spaceId !== spaceId || r.scope !== scope || r.target !== target || r.userId !== userId)
      if (role) s.rules.push({ id: id(), spaceId, scope, target, userId, role })
    })
  }

  invite(spaceId: string, email: string, role: 'editor' | 'viewer', message: string): Promise<InviteResult> {
    return this.run((s) => {
      const me = this.me(s)
      const space = this.ownGroup(s, spaceId)
      const to = email.trim().toLowerCase()
      if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(to)) throw new Error('That is not an email address')
      const known = s.users.find((u) => u.email === to)
      if (known && this.roleIn(s, spaceId, known.id)) throw new Error('That person is already in this group')
      const now = Date.now()
      for (const i of s.invites) if (i.spaceId === spaceId && i.email === to && !i.acceptedAt) i.expiresAt = now
      const token = (id() + id()).replaceAll('-', '')
      s.invites.push({
        id: id(),
        spaceId,
        email: to,
        role,
        token,
        invitedBy: me.id,
        createdAt: now,
        expiresAt: now + 14 * 86_400_000,
        acceptedAt: null,
      })
      const link = `${location.origin}${location.pathname}?join=${token}`
      s.mail.unshift({ id: id(), to, subject: `${me.name} invited you to ${space.name}`, body: message, link, sentAt: now })
      return { link, emailed: true }
    })
  }
  revokeInvite(inviteId: string) {
    return this.run((s) => {
      const i = s.invites.find((x) => x.id === inviteId)
      this.ownGroup(s, i?.spaceId ?? '')
      if (i && !i.acceptedAt) i.expiresAt = Date.now()
    })
  }
  peekInvite(token: string): Promise<InvitePeek | null> {
    return this.run((s) => {
      const i = s.invites.find((x) => x.token === token)
      if (!i) return null
      return {
        groupName: s.spaces.find((x) => x.id === i.spaceId)!.name,
        inviterName: s.users.find((u) => u.id === i.invitedBy)!.name,
        email: i.email,
        role: i.role,
        status: i.acceptedAt ? 'used' : i.expiresAt <= Date.now() ? 'expired' : 'open',
      }
    })
  }
  acceptInvite(token: string) {
    return this.run((s) => {
      const me = this.me(s)
      const i = s.invites.find((x) => x.token === token)
      if (!i) throw new Error('This invitation link is not valid')
      if (i.email !== me.email) {
        throw new Error(`This invitation was sent to ${i.email}. Sign in with that Google account to join.`)
      }
      if (this.roleIn(s, i.spaceId, me.id)) return i.spaceId
      if (i.acceptedAt) throw new Error('This invitation has already been used')
      if (i.expiresAt <= Date.now()) throw new Error('This invitation has expired. Ask for a new one.')
      s.memberships.push({ spaceId: i.spaceId, userId: me.id, role: i.role })
      i.acceptedAt = Date.now()
      return i.spaceId
    })
  }

  /** The emails a real backend would have sent. */
  outbox(): Promise<MockMail[]> {
    return this.run((s) => s.mail)
  }
}
