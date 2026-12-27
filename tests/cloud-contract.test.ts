/** The same scenarios against the mock server and against the real SQL, so mock mode cannot drift from production. */
import { beforeAll, describe, expect, it } from 'vitest'
import { DEMO_ACCOUNTS, MockCloud } from '../src/cloud/mock'
import { SupabaseCloud } from '../src/cloud/supabase'
import type { Cloud, Outgoing } from '../src/cloud/types'
import { LimitReached } from '../src/cloud/types'
import { clientFor, freshDatabase } from './pg'

const [ALEX, PRIYA, SAM] = DEMO_ACCOUNTS
type Trio = { alex: Cloud; priya: Cloud; sam: Cloud }

async function mockTrio(): Promise<Trio> {
  const db = `contract-${crypto.randomUUID()}`
  const make = async (email: string) => {
    const c = new MockCloud(`${db}-${email}`, db)
    await c.signIn(email)
    return c
  }
  return { alex: await make(ALEX.email), priya: await make(PRIYA.email), sam: await make(SAM.email) }
}
async function sqlTrio(): Promise<Trio> {
  const pg = await freshDatabase()
  for (const u of DEMO_ACCOUNTS) {
    await pg.query('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)', [u.id, u.email, { full_name: u.name }])
  }
  const make = (u: typeof ALEX) => new SupabaseCloud(clientFor(pg, u))
  return { alex: make(ALEX), priya: make(PRIYA), sam: make(SAM) }
}

const dev = (id: string) => ({ id, name: `Device ${id}`, platform: 'Test' })
const T = Date.now() - 3_600_000
const out = (spaceId: string, over: Partial<Outgoing> = {}): Outgoing => ({
  id: crypto.randomUUID(),
  spaceId,
  path: 'A.md',
  content: 'one',
  createdAt: T,
  updatedAt: T,
  deleted: false,
  baseRev: 0,
  ...over,
})
const tokenOf = (link: string) => new URL(link).searchParams.get('join')!

describe.each([
  ['mock server', mockTrio],
  ['supabase migration', sqlTrio],
])('%s', (_name, setup) => {
  let c: Trio
  let home: string
  let group: string

  beforeAll(async () => {
    c = await setup()
    home = (await c.alex.hello(dev('pc'))).spaces[0].id
    await c.priya.hello(dev('p1'))
    await c.sam.hello(dev('s1'))
    group = await c.alex.createGroup('Studio')
  })

  it('gives each account one personal space and lists its devices', async () => {
    const h = await c.alex.hello(dev('phone'))
    expect(h.spaces.filter((s) => s.kind === 'personal')).toHaveLength(1)
    expect(h.spaces.map((s) => s.name)).toEqual(['Personal', 'Studio'])
    expect(h.devices.map((d) => d.id).sort()).toEqual(['pc', 'phone'])
  })

  it('accepts a write, hands out increasing revs, and repeats safely', async () => {
    const n = out(home)
    const a = await c.alex.push(n, 'pc')
    expect(a.status).toBe('ok')
    const again = await c.alex.push(n, 'pc')
    expect(again.note!.rev).toBe(a.note!.rev)
    const b = await c.alex.push({ ...n, content: 'two', updatedAt: T + 1, baseRev: a.note!.rev }, 'pc')
    expect(b.note!.rev).toBeGreaterThan(a.note!.rev)
    const pulled = await c.alex.pull(home, a.note!.rev, 10)
    expect(pulled.map((p) => p.content)).toEqual(['two'])
  })

  it('lets the last write win and keeps the loser, whichever side it is', async () => {
    const n = out(home, { path: 'Conflict.md', content: 'base' })
    const { note } = await c.alex.push(n, 'pc')
    await c.alex.push({ ...n, content: 'from pc', updatedAt: T + 2000, baseRev: note!.rev }, 'pc')

    const older = await c.alex.push({ ...n, content: 'older phone', updatedAt: T + 1000, baseRev: note!.rev }, 'phone')
    expect(older.status).toBe('stale')
    expect(older.note!.content).toBe('from pc')

    const newer = await c.alex.push({ ...n, content: 'newer phone', updatedAt: T + 3000, baseRev: note!.rev }, 'phone')
    expect(newer.status).toBe('ok')
    const kept = (await c.alex.revisions(n.id)).filter((r) => r.reason === 'conflict').map((r) => r.content)
    expect(kept.sort()).toEqual(['from pc', 'older phone'])
  })

  it('stops a device with a fast clock from winning forever', async () => {
    const n = out(home, { path: 'Clock.md', updatedAt: Date.now() + 10 * 86_400_000 })
    const { note } = await c.alex.push(n, 'pc')
    expect(note!.updatedAt).toBeLessThan(Date.now() + 120_000)
  })

  it('snapshots before deleting', async () => {
    const n = out(home, { path: 'Gone.md', content: 'precious' })
    const { note } = await c.alex.push(n, 'pc')
    await c.alex.push({ ...n, deleted: true, updatedAt: T + 5, baseRev: note!.rev }, 'pc')
    expect((await c.alex.revisions(n.id))[0]).toMatchObject({ reason: 'delete', content: 'precious' })
  })

  it('keeps outsiders out', async () => {
    const n = out(group)
    await c.alex.push(n, 'pc')
    await expect(c.priya.pull(group, 0, 10)).rejects.toThrow()
    expect(await c.priya.push(out(group), 'p1')).toEqual({ status: 'denied', note: null })
    expect(await c.priya.push({ ...n, content: 'x' }, 'p1')).toEqual({ status: 'denied', note: null })
    expect(await c.priya.revisions(n.id)).toEqual([])
    await expect(c.priya.invite(group, 'x@example.com', 'editor', '')).rejects.toThrow(/owner/)
    await expect(c.priya.setRule(group, 'folder', 'A', null, 'editor')).rejects.toThrow(/owner/)
    await expect(c.priya.deleteGroup(group)).rejects.toThrow(/owner/)
    // Nor can a note be pulled out of one space by claiming it for another.
    const mine = (await c.priya.hello(dev('p1'))).spaces[0].id
    expect((await c.priya.push({ ...n, spaceId: mine, content: 'stolen' }, 'p1')).status).toBe('denied')
  })

  it('lets only the invited Google account use a join link, once', async () => {
    await expect(c.alex.invite(group, 'not an email', 'editor', '')).rejects.toThrow(/email/)
    const { link } = await c.alex.invite(group, ' Priya@Example.com ', 'editor', 'hi')
    const token = tokenOf(link)
    expect(await c.sam.peekInvite(token)).toMatchObject({ groupName: 'Studio', inviterName: 'Alex Moreau', email: PRIYA.email, status: 'open' })
    expect(await c.sam.peekInvite('nope')).toBeNull()
    await expect(c.sam.acceptInvite(token)).rejects.toThrow(/priya@example.com/)
    expect((await c.alex.hello(dev('pc'))).spaces[1].invites.map((i) => i.email)).toEqual([PRIYA.email])
    expect(await c.priya.acceptInvite(token)).toBe(group)
    expect(await c.priya.acceptInvite(token)).toBe(group)
    expect((await c.sam.peekInvite(token))!.status).toBe('used')
    const h = await c.priya.hello(dev('p1'))
    expect(h.spaces.find((s) => s.id === group)).toMatchObject({ role: 'editor', invites: [] })
    expect(h.contacts.map((x) => x.email)).toEqual([ALEX.email])
    await expect(c.alex.invite(group, PRIYA.email, 'viewer', '')).rejects.toThrow(/already/)
  })

  it('replaces an earlier link and honours a withdrawn one', async () => {
    const first = tokenOf((await c.alex.invite(group, SAM.email, 'viewer', '')).link)
    const second = tokenOf((await c.alex.invite(group, SAM.email, 'viewer', '')).link)
    await expect(c.sam.acceptInvite(first)).rejects.toThrow(/expired/)
    const pending = (await c.alex.hello(dev('pc'))).spaces.find((s) => s.id === group)!.invites
    expect(pending).toHaveLength(1)
    await c.alex.revokeInvite(pending[0].id)
    await expect(c.sam.acceptInvite(second)).rejects.toThrow(/expired/)
    await c.sam.acceptInvite(tokenOf((await c.alex.invite(group, SAM.email, 'viewer', '')).link))
  })

  it('applies member, folder and note permissions to every write', async () => {
    const spec = out(group, { path: 'Specs/Core/API.md' })
    const rev = (await c.priya.push(spec, 'p1')).note!.rev
    const edit = (who: Cloud, over: Partial<Outgoing> = {}) =>
      who.push({ ...spec, content: crypto.randomUUID(), updatedAt: Date.now(), baseRev: rev, ...over }, 'x').then((r) => r.status)

    expect(await edit(c.sam)).toBe('denied')
    await c.alex.setRule(group, 'folder', 'Specs', null, 'viewer')
    expect(await edit(c.priya)).toBe('denied')
    expect(await edit(c.alex)).toBe('ok')
    // A view-only note cannot be moved out, and nothing can be moved in.
    expect(await edit(c.priya, { path: 'Mine.md' })).toBe('denied')
    expect((await c.priya.push(out(group, { path: 'Specs/New.md' }), 'p1')).status).toBe('denied')
    expect((await c.priya.push(out(group, { path: 'Specs2/New.md' }), 'p1')).status).toBe('ok')
    await c.alex.setRule(group, 'folder', 'Specs/Core', SAM.id, 'editor')
    expect(await edit(c.sam)).toBe('ok')
    // A deeper folder wins even when the rule above it names the person.
    await c.alex.setRule(group, 'folder', 'Specs/Core', SAM.id, null)
    await c.alex.setRule(group, 'folder', 'Specs/Core', null, 'editor')
    await c.alex.setRule(group, 'folder', 'Specs', SAM.id, 'viewer')
    expect(await edit(c.sam)).toBe('ok')
    // In the same folder, the rule naming the person wins.
    await c.alex.setRule(group, 'folder', 'Specs/Core', SAM.id, 'viewer')
    expect(await edit(c.sam)).toBe('denied')
    await c.alex.setRule(group, 'folder', 'Specs/Core', SAM.id, 'editor')
    await c.alex.setRule(group, 'note', spec.id, SAM.id, 'viewer')
    expect(await edit(c.sam)).toBe('denied')
    await c.alex.setRule(group, 'note', spec.id, SAM.id, null)
    expect(await edit(c.sam)).toBe('ok')
    await c.alex.setMemberRole(group, SAM.id, 'editor')
    expect((await c.sam.push(out(group, { path: 'Sam.md' }), 's1')).status).toBe('ok')
  })

  it('cuts access when someone leaves or is removed, and never removes the owner', async () => {
    await c.sam.removeMember(group, SAM.id)
    expect((await c.sam.hello(dev('s1'))).spaces).toHaveLength(1)
    await expect(c.priya.removeMember(group, ALEX.id)).rejects.toThrow(/owner/)
    await c.alex.removeMember(group, ALEX.id)
    await c.alex.removeMember(group, PRIYA.id)
    await expect(c.priya.pull(group, 0, 10)).rejects.toThrow()
    expect((await c.alex.hello(dev('pc'))).spaces.find((s) => s.id === group)!.members.map((m) => m.email)).toEqual([ALEX.email])
  })

  it('signs out a removed device but not others', async () => {
    await c.priya.revokeDevice('phone')
    expect((await c.alex.hello(dev('phone'))).revoked).toBe(false)
    await c.alex.revokeDevice('phone')
    expect((await c.alex.hello(dev('phone'))).revoked).toBe(true)
    expect((await c.alex.hello(dev('pc'))).devices.map((d) => d.id)).toEqual(['pc'])
  })

  it('renames and deletes groups', async () => {
    await c.alex.renameGroup(group, 'Workshop')
    expect((await c.alex.hello(dev('pc'))).spaces[1].name).toBe('Workshop')
    await c.alex.deleteGroup(group)
    expect((await c.alex.hello(dev('pc'))).spaces).toHaveLength(1)
  })
})

describe('direct table access', () => {
  it('is closed to signed-in and anonymous callers, except your own space rows', async () => {
    const pg = await freshDatabase()
    for (const u of DEMO_ACCOUNTS) await pg.query('insert into auth.users (id, email) values ($1, $2)', [u.id, u.email])
    type Raw = { sql(q: string): Promise<{ n: number }[]> }
    const alex = clientFor(pg, ALEX)
    const priya = clientFor(pg, PRIYA)
    await new SupabaseCloud(alex).hello(dev('a'))
    await new SupabaseCloud(priya).hello(dev('p'))
    const count = (c: unknown, t: string) => (c as Raw).sql(`select count(*)::int as n from public.${t}`)
    expect((await count(alex, 'spaces'))[0].n).toBe(1)
    expect((await count(alex, 'memberships'))[0].n).toBe(1)
    for (const t of ['notes', 'note_revisions', 'invites', 'profiles', 'devices', 'access_rules', 'whisper_usage']) {
      await expect(count(alex, t)).rejects.toThrow(/permission denied/)
    }
    await expect((alex as unknown as Raw).sql(`update public.memberships set role = 'owner'`)).rejects.toThrow(/permission denied/)
    await expect(count(clientFor(pg, null), 'spaces')).rejects.toThrow(/permission denied/)
    const { error } = await clientFor(pg, null).rpc('hello', { p_device: 'x', p_name: 'x', p_platform: 'x' })
    expect(error!.message).toMatch(/permission denied/)
  })
})

describe('daily Whisper limit', () => {
  it('gives each person 20 requests a day, counted separately, and starts again the next day', async () => {
    const pg = await freshDatabase()
    for (const u of DEMO_ACCOUNTS) await pg.query('insert into auth.users (id, email) values ($1, $2)', [u.id, u.email])
    const use = async (u: typeof ALEX | null) => (await clientFor(pg, u).rpc('use_whisper', {})).data
    for (let i = 0; i < 20; i++) expect(await use(ALEX)).toBe(true)
    expect(await use(ALEX)).toBe(false)
    expect(await use(ALEX)).toBe(false)
    expect(await use(PRIYA)).toBe(true)
    await pg.query('update public.whisper_usage set day = day - 1')
    expect(await use(ALEX)).toBe(true)
    const { rows } = await pg.query<{ used: number }>('select used from public.whisper_usage where user_id = $1', [ALEX.id])
    expect(rows).toEqual([{ used: 1 }])
  })
  it('is closed to people who are not signed in', async () => {
    const { error } = await clientFor(await freshDatabase(), null).rpc('use_whisper', {})
    expect(error!.message).toMatch(/permission denied/)
  })
  it('tells the app when the limit is reached', async () => {
    const reply = { error: 'x', code: 'daily_limit' }
    const invoke = async () => ({ data: null, error: { context: new Response(JSON.stringify(reply), { status: 429 }) } })
    const c = new SupabaseCloud({ functions: { invoke } } as never)
    await expect(c.transcribe(new Blob(['a']), 'en-US')).rejects.toThrow(LimitReached)
  })
})
