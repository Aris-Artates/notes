/** Background sync: pull what is new, settle conflicts (last write wins, the loser goes to history), push the rest. */
import type { Cloud } from '../cloud/types'
import { canEdit } from '../core/permissions'
import { PERSONAL, type Contact, type Device, type Note, type Space } from '../core/types'
import { reconcile, untangle, type Reconciled, type Vault } from './vault'

const PAGE = 200

export interface SyncReport {
  spaces: Space[]
  devices: Device[]
  contacts: Contact[]
  revoked: boolean
  /** Things worth telling the user. */
  notices: string[]
}

export interface ThisDevice {
  id: string
  name: string
  platform: string
}

export class SyncEngine {
  private vault: Vault
  private cloud: Cloud
  private device: ThisDevice
  private userId: string

  constructor(vault: Vault, cloud: Cloud, device: ThisDevice, userId: string) {
    this.vault = vault
    this.cloud = cloud
    this.device = device
    this.userId = userId
  }

  /** One full pass. A lock keeps two tabs on the same device from syncing at the same time. */
  run(): Promise<SyncReport> {
    const pass = () => this.pass()
    return typeof navigator !== 'undefined' && navigator.locks
      ? (navigator.locks.request(`sync:${this.vault.name}`, pass) as Promise<SyncReport>)
      : pass()
  }

  private async pass(): Promise<SyncReport> {
    const { vault, cloud } = this
    const hello = await cloud.hello(this.device)
    const notices: string[] = []
    if (hello.revoked) return { ...hello, notices }

    // The personal space has a fixed local id, so notes written before the first sign-in already belong to it.
    const localId = (s: Space) => (s.kind === 'personal' ? PERSONAL : s.id)
    const spaces = hello.spaces.map((s) => ({ ...s, id: localId(s) }))
    const known = new Set([PERSONAL, ...spaces.map((s) => s.id)])
    const left = vault.everything().filter((n) => !known.has(n.spaceId))
    const unsent = left.filter((n) => n.dirty && !n.deleted)
    // The group is gone for this person, but what they wrote and never got to upload is still theirs.
    for (const n of unsent) await vault.create(PERSONAL, n.path, n.content)
    await vault.drop(left.map((n) => n.id))
    if (unsent.length) notices.push('You are no longer in that group. Changes you had not synced are now in your personal notes.')

    // A second device starts with its own copies of the starter notes. If the account already has notes, drop the
    // ones nobody touched instead of adding them again.
    const starters = await vault.getKv<string[]>('starters')
    if (starters) {
      const untouched = (id: string) => {
        const n = vault.get(id)
        return n && n.baseRev === 0 && n.updatedAt === n.createdAt
      }
      if (hello.spaces.some((s) => s.kind === 'personal' && s.headRev > 0)) await vault.drop(starters.filter(untouched))
      await vault.setKv('starters', undefined)
    }

    const cursors = (await vault.getKv<Record<string, number>>('cursors')) ?? {}
    for (const id of Object.keys(cursors)) if (!hello.spaces.some((s) => s.id === id)) delete cursors[id]

    for (const remote of hello.spaces) {
      const local = localId(remote)
      const space = spaces.find((s) => s.id === local)!
      while ((cursors[remote.id] ?? 0) < remote.headRev) {
        const page = await cloud.pull(remote.id, cursors[remote.id] ?? 0, PAGE)
        for (const r of page) await this.settle(reconcile(vault.get(r.id), r, local), notices)
        if (page.length) cursors[remote.id] = page[page.length - 1].rev
        if (page.length < PAGE) break
      }
      await vault.setKv('cursors', cursors)

      const { drop, rename } = untangle(vault.inSpace(local))
      await vault.drop(drop)
      for (const r of rename) if (canEdit(space, this.userId, r.path, r.id)) await vault.move([r])

      for (const note of vault.dirty()) if (note.spaceId === local) await this.push(note, remote.id, space, notices)
    }
    await vault.setKv('spaces', spaces)
    return { ...hello, spaces, notices }
  }

  private async push(note: Note, remoteSpace: string, space: Space, notices: string[]) {
    const { vault } = this
    // Created and deleted before it was ever uploaded: nobody else needs to know.
    if (note.deleted && note.baseRev === 0) return vault.put([{ ...note, dirty: false }], false)

    const { id, path, content, createdAt, updatedAt, deleted, baseRev } = note
    const res = await this.cloud.push(
      { id, spaceId: remoteSpace, path, content, createdAt, updatedAt, deleted, baseRev },
      this.device.id,
    )
    // The user may have kept typing while the request was away.
    const now = vault.get(id)
    if (!now) return
    if (res.status === 'ok' && res.note) {
      return vault.put([{ ...now, baseRev: res.note.rev, dirty: now.updatedAt !== updatedAt }], false)
    }
    if (res.status === 'stale' && res.note) return this.settle(reconcile(now, res.note, note.spaceId), notices)

    // Not allowed. Keep the text, put the group's version back.
    const name = path.replace(/\.md$/, '')
    if (res.note) {
      await vault.snapshot(now, 'conflict')
      const { rev, deviceId: _, ...fields } = res.note
      await vault.put([{ ...fields, spaceId: note.spaceId, baseRev: rev, dirty: false }], false)
      notices.push(`You can only view “${name}” in ${space.name}. Your changes are in its history.`)
    } else {
      await vault.drop([id])
      await vault.create(PERSONAL, now.path, now.content)
      notices.push(`You can’t add notes there in ${space.name}, so “${name}” is now in your personal notes.`)
    }
  }

  private async settle(r: Reconciled | null, notices: string[]) {
    if (!r) return
    if (r.lost) {
      await this.vault.snapshot({ id: r.next.id, ...r.lost }, 'conflict')
      const name = r.next.path.replace(/\.md$/, '')
      notices.push(
        r.winner === 'remote'
          ? `“${name}” was changed on another device more recently. Your version is in its history.`
          : `“${name}” was also changed on another device. Your version is newer, so it was kept.`,
      )
    }
    await this.vault.put([r.next], false)
  }
}
