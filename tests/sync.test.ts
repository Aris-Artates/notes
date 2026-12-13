import { beforeEach, describe, expect, it } from 'vitest'
import { DEMO_ACCOUNTS, MockCloud } from '../src/cloud/mock'
import { PERSONAL } from '../src/core/types'
import { SyncEngine } from '../src/storage/sync'
import { untangle, Vault } from '../src/storage/vault'

const [ALEX, PRIYA] = DEMO_ACCOUNTS
let server: string
beforeEach(() => void (server = `sync-${crypto.randomUUID()}`))

async function device(name: string, user = ALEX) {
  const cloud = new MockCloud(`${server}-${name}`, server)
  await cloud.signIn(user.email)
  const vault = await Vault.open(`${server}-${name}-vault`)
  const engine = new SyncEngine(vault, cloud, { id: name, name, platform: 'Test' }, user.id)
  return { cloud, vault, sync: () => engine.run(), paths: () => vault.all().map((n) => n.path).sort() }
}
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms))

describe('sync between devices', () => {
  it('carries creates, edits, renames, deletes and restores across', async () => {
    const pc = await device('pc')
    const phone = await device('phone')
    const note = await pc.vault.create(PERSONAL, 'Plan.md', 'v1')
    await pc.sync()
    await phone.sync()
    expect(phone.vault.get(note.id)!.content).toBe('v1')

    await phone.vault.edit(note.id, 'v2')
    await phone.vault.move([{ id: note.id, path: 'Work/Plan.md' }])
    await phone.sync()
    await pc.sync()
    expect(pc.vault.get(note.id)).toMatchObject({ content: 'v2', path: 'Work/Plan.md', dirty: false })

    await pc.vault.remove([note.id])
    await pc.sync()
    await phone.sync()
    expect(phone.paths()).toEqual([])
    await phone.vault.restore(note.id)
    await phone.sync()
    await pc.sync()
    expect(pc.paths()).toEqual(['Work/Plan.md'])
  })

  it('settles an offline conflict the same way on both devices and keeps the losing text', async () => {
    const pc = await device('pc')
    const phone = await device('phone')
    const { id } = await pc.vault.create(PERSONAL, 'Plan.md', 'base')
    await pc.sync()
    await phone.sync()
    await pc.vault.edit(id, 'from pc')
    await wait()
    await phone.vault.edit(id, 'from phone, later')
    await phone.sync()
    const report = await pc.sync()
    await phone.sync()
    expect(pc.vault.get(id)!.content).toBe('from phone, later')
    expect(phone.vault.get(id)!.content).toBe('from phone, later')
    expect(report.notices[0]).toMatch(/history/)
    expect((await pc.vault.revisions(id)).map((r) => r.content)).toContain('from pc')
  })

  it('lets a newer local edit win even when it syncs second', async () => {
    const pc = await device('pc')
    const phone = await device('phone')
    const { id } = await pc.vault.create(PERSONAL, 'Plan.md', 'base')
    await pc.sync()
    await phone.sync()
    await phone.vault.edit(id, 'phone, earlier')
    await wait()
    await pc.vault.edit(id, 'pc, later')
    await phone.sync()
    await pc.sync()
    await phone.sync()
    expect(phone.vault.get(id)!.content).toBe('pc, later')
    expect((await pc.vault.revisions(id)).map((r) => r.content)).toContain('phone, earlier')
  })

  it('does not lose what is typed while a push is in flight', async () => {
    const pc = await device('pc')
    const { id } = await pc.vault.create(PERSONAL, 'Plan.md', 'v1')
    const push = pc.cloud.push.bind(pc.cloud)
    pc.cloud.push = async (n, d) => {
      const res = await push(n, d)
      pc.cloud.push = push
      await pc.vault.edit(id, 'typed meanwhile')
      return res
    }
    await pc.sync()
    expect(pc.vault.get(id)).toMatchObject({ content: 'typed meanwhile', dirty: true })
    await pc.sync()
    expect((await pc.cloud.pull((await pc.cloud.hello({ id: 'pc', name: '', platform: '' })).spaces[0].id, 0, 10))[0].content).toBe('typed meanwhile')
  })

  it('merges files both devices created under one name', async () => {
    const pc = await device('pc')
    const phone = await device('phone')
    await pc.vault.create(PERSONAL, 'Welcome.md', 'same')
    await pc.vault.create(PERSONAL, 'Daily.md', 'pc')
    await wait()
    await phone.vault.create(PERSONAL, 'Welcome.md', 'same')
    await phone.vault.create(PERSONAL, 'Daily.md', 'phone')
    for (const d of [pc, phone, pc, phone]) await d.sync()
    expect(pc.paths()).toEqual(['Daily 2.md', 'Daily.md', 'Welcome.md'])
    expect(phone.paths()).toEqual(pc.paths())
  })

  it('hands a viewer’s edit back with their text kept, and moves their new notes to personal', async () => {
    const pc = await device('pc')
    const other = await device('priya', PRIYA)
    await pc.sync()
    const group = await pc.cloud.createGroup('Studio')
    const { id } = await pc.vault.create(group, 'Brief.md', 'official')
    const { link } = await pc.cloud.invite(group, PRIYA.email, 'viewer', '')
    await other.cloud.acceptInvite(new URL(link).searchParams.get('join')!)
    await pc.sync()
    await other.sync()
    await other.vault.edit(id, 'my change')
    await other.vault.create(group, 'Extra.md', 'mine')
    const report = await other.sync()
    expect(report.notices).toHaveLength(2)
    expect(other.vault.get(id)).toMatchObject({ content: 'official', dirty: false })
    expect((await other.vault.revisions(id)).map((r) => r.content)).toContain('my change')
    expect(other.vault.inSpace(PERSONAL).map((n) => n.path)).toEqual(['Extra.md'])

    await pc.cloud.removeMember(group, PRIYA.id)
    await other.sync()
    expect(other.vault.inSpace(group)).toEqual([])
  })

  it('keeps unsynced writing when someone is removed from the group', async () => {
    const alex = await device('pc')
    const priya = await device('priya', PRIYA)
    const group = await alex.cloud.createGroup('Studio')
    const invite = await alex.cloud.invite(group, PRIYA.email, 'editor', '')
    await priya.cloud.acceptInvite(new URL(invite.link).searchParams.get('join')!)
    const synced = await alex.vault.create(group, 'Shared.md', 'theirs')
    await alex.sync()
    await priya.sync()
    expect(priya.vault.get(synced.id)!.content).toBe('theirs')
    await priya.vault.create(group, 'Draft.md', 'written offline')
    await alex.cloud.removeMember(group, PRIYA.id)
    const report = await priya.sync()
    expect(priya.vault.all().map((n) => [n.spaceId, n.path, n.content])).toEqual([[PERSONAL, 'Draft.md', 'written offline']])
    expect(report.notices.join()).toMatch(/personal notes/)
  })

  it('pages through large vaults', async () => {
    const pc = await device('pc')
    const phone = await device('phone')
    await pc.sync()
    const now = Date.now()
    await pc.vault.put(
      Array.from({ length: 450 }, (_, i) => ({
        id: crypto.randomUUID(), spaceId: PERSONAL, path: `N${i}.md`, content: `${i}`, createdAt: now, updatedAt: now, deleted: false, baseRev: 0, dirty: true,
      })),
      true,
    )
    await pc.sync()
    await phone.sync()
    expect(phone.vault.all()).toHaveLength(450)
  })
})

describe('vault', () => {
  it('updates links when a note is renamed, and only those', async () => {
    const v = await Vault.open(`v-${crypto.randomUUID()}`)
    const plan = await v.create(PERSONAL, 'Plan.md', '')
    const ref = await v.create(PERSONAL, 'Ref.md', 'See [[Plan]], [[Plan#Goals|goals]] and [[Planet]]')
    await v.move([{ id: plan.id, path: 'Work/Strategy.md' }])
    expect(v.get(ref.id)!.content).toBe('See [[Strategy]], [[Strategy#Goals|goals]] and [[Planet]]')
    await v.moveFolder(PERSONAL, 'Work', 'Archive/2026')
    expect(v.get(plan.id)!.path).toBe('Archive/2026/Strategy.md')
    expect(v.get(ref.id)!.content).toContain('[[Strategy]]')
  })
  it('untangles the same way whatever order notes arrive in', () => {
    const n = (id: string, createdAt: number) => ({ id, spaceId: 'x', path: 'A.md', content: id, createdAt, updatedAt: 0, deleted: false, baseRev: 1, dirty: false })
    const notes = [n('b', 2), n('a', 1), n('c', 3)]
    expect(untangle(notes)).toEqual(untangle([...notes].reverse()))
  })
})
