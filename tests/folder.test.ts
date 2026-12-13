import { beforeEach, describe, expect, it } from 'vitest'
import { PERSONAL, type Space } from '../src/core/types'
import { FolderMirror } from '../src/storage/folder'
import { Vault } from '../src/storage/vault'

/** An in-memory folder with the parts of the File System Access API the mirror uses. */
class Dir {
  kind = 'directory' as const
  items = new Map<string, Dir | Entry>()
  constructor(public name: string, public ignoreCase: boolean) {}
  find(name: string) {
    return [...this.items.keys()].find((k) => k === name || (this.ignoreCase && k.toLowerCase() === name.toLowerCase()))
  }
  async *entries() {
    yield* [...this.items]
  }
  async getDirectoryHandle(name: string, o: { create?: boolean } = {}) {
    const key = this.find(name)
    if (key) return this.items.get(key) as Dir
    if (!o.create) throw new DOMException('missing', 'NotFoundError')
    const dir = new Dir(name, this.ignoreCase)
    this.items.set(name, dir)
    return dir
  }
  async getFileHandle(name: string, o: { create?: boolean } = {}) {
    const key = this.find(name)
    if (key) return this.items.get(key) as Entry
    if (!o.create) throw new DOMException('missing', 'NotFoundError')
    const file = new Entry(name)
    this.items.set(name, file)
    return file
  }
  async removeEntry(name: string) {
    const key = this.find(name)
    if (!key) throw new DOMException('missing', 'NotFoundError')
    this.items.delete(key)
  }
}
let clock = Date.now()
class Entry {
  kind = 'file' as const
  text = ''
  modified = 0
  constructor(public name: string) {}
  put(text: string) {
    this.text = text
    this.modified = clock += 1000
  }
  async getFile() {
    return new File([this.text], this.name, { lastModified: this.modified })
  }
  async createWritable() {
    let text = ''
    return { write: async (t: string) => void (text += t), close: async () => this.put(text) }
  }
}

const personal: Space = { id: PERSONAL, name: 'Personal', kind: 'personal', role: 'owner', headRev: 0, members: [], rules: [], invites: [] }
const group: Space = { ...personal, id: 'g1', name: 'Studio', kind: 'group', role: 'viewer' }

let vault: Vault
beforeEach(async () => void (vault = await Vault.open(`folder-${crypto.randomUUID()}`)))
function setup(ignoreCase = false) {
  const root = new Dir('vault', ignoreCase)
  const mirror = new FolderMirror(vault, root as never, () => [personal, group], () => 'me')
  const list = (d = root, p = ''): Record<string, string> =>
    Object.assign({}, ...[...d.items].map(([n, e]) => (e instanceof Dir ? list(e, `${p}${n}/`) : { [p + n]: e.text })))
  return { root, list, pass: () => mirror.reconcile(), file: (n: string) => root.items.get(n) as Entry }
}

describe('folder mirror', () => {
  it('writes notes out and reads new files, edits and deletes back in', async () => {
    const { root, list, pass, file } = setup()
    const a = await vault.create(PERSONAL, 'Work/A.md', 'a')
    const b = await vault.create(PERSONAL, 'B.md', 'b')
    await pass()
    expect(list()).toEqual({ 'Work/A.md': 'a', 'B.md': 'b' })

    file('B.md').put('b edited in another app')
    ;(await root.getFileHandle('New.md', { create: true })).put('made elsewhere')
    await (await root.getDirectoryHandle('Work')).removeEntry('A.md')
    await pass()
    expect(vault.get(b.id)!.content).toBe('b edited in another app')
    expect((await vault.revisions(b.id)).map((r) => r.content)).toContain('b')
    expect(vault.all().map((n) => n.path).sort()).toEqual(['B.md', 'New.md'])
    expect(vault.get(a.id)!.deleted).toBe(true)
  })

  it('follows a file renamed outside the app and a note renamed inside it', async () => {
    const { root, list, pass } = setup()
    const n = await vault.create(PERSONAL, 'Old.md', 'same text')
    await pass()
    await root.removeEntry('Old.md')
    ;(await root.getFileHandle('New.md', { create: true })).put('same text')
    await pass()
    expect(vault.get(n.id)).toMatchObject({ path: 'New.md', deleted: false })
    await vault.move([{ id: n.id, path: 'Sub/Newer.md' }])
    await pass()
    expect(list()).toEqual({ 'Sub/Newer.md': 'same text' })
  })

  it.each([true, false])('keeps a rename that only changes letter case (disk ignores case: %s)', async (ignoreCase) => {
    const { list, pass } = setup(ignoreCase)
    const n = await vault.create(PERSONAL, 'work/ideas.md', 'x')
    await pass()
    await vault.move([{ id: n.id, path: 'Work/Ideas.md' }])
    await pass()
    await pass()
    expect(vault.all().map((x) => x.path)).toEqual(['Work/Ideas.md'])
    await vault.edit(n.id, 'y')
    await pass()
    await pass()
    expect(vault.all().map((x) => [x.path, x.content])).toEqual([['Work/Ideas.md', 'y']])
    expect(Object.values(list())).toEqual(['y'])
  })

  it('does not trash everything when the folder turns up empty', async () => {
    const { root, pass } = setup()
    for (const p of 'abcd') await vault.create(PERSONAL, `${p}.md`, p)
    await pass()
    root.items.clear()
    await expect(pass()).rejects.toThrow(/empty/)
    expect(vault.all()).toHaveLength(4)
  })

  it('puts view-only group files back and keeps the edit in history', async () => {
    const { root, list, pass } = setup()
    const n = await vault.create('g1', 'Brief.md', 'official')
    await pass()
    const dir = await (await root.getDirectoryHandle('Shared')).getDirectoryHandle('Studio')
    ;(dir.items.get('Brief.md') as Entry).put('mine')
    await pass()
    expect(list()).toEqual({ 'Shared/Studio/Brief.md': 'official' })
    expect(vault.get(n.id)!.content).toBe('official')
    expect((await vault.revisions(n.id)).map((r) => r.content)).toContain('mine')
  })
})
