import { describe, expect, it } from 'vitest'
import { freePath, headings, linkTo, resolveLink, retargetLinks, safeName, tags, wikilinks } from '../src/core/markdown'
import { effectiveRole } from '../src/core/permissions'
import { HALF_LIFE, matchQuery, MentionRanker, recency, stem } from '../src/core/ranking'
import type { AccessRule } from '../src/core/types'

const NOW = 1_800_000_000_000
const DAY = 86_400_000
const note = (path: string, content = '', age = 30 * DAY) => ({ id: path, path, content, updatedAt: NOW - age })

describe('markdown', () => {
  it('ignores headings, tags and links inside code fences', () => {
    const md = '# Real #tag\n```\n# Fake #no\n[[No]]\n```\nSee [[Plan|the plan]] and #work/q3'
    expect(headings(md).map((h) => h.text)).toEqual(['Real #tag'])
    expect(tags(md)).toEqual(['tag', 'work/q3'])
    expect(wikilinks(md)).toEqual([{ target: 'Plan', label: 'the plan', line: 5 }])
  })
  it('reads frontmatter tags', () => expect(tags('---\ntags: [Alpha, "beta"]\n---\n')).toEqual(['alpha', 'beta']))
  it('makes safe, unique file names', () => {
    expect(safeName('a/b: c?')).toBe('a b c')
    expect(safeName('CON')).toBe('CON_')
    expect(safeName('[[x]]')).toBe('x')
    expect(safeName('  ')).toBe('Untitled')
    expect(freePath('A.md', ['a.md', 'A 2.md'])).toBe('A 3.md')
  })
  it('links by name, or by path when the name is ambiguous', () => {
    const notes = [{ path: 'Plan.md' }, { path: 'Work/Plan.md' }, { path: 'Work/Other.md' }]
    expect(linkTo(notes[0], notes)).toBe('[[Plan]]')
    expect(linkTo(notes[1], notes)).toBe('[[Work/Plan|Plan]]')
    expect(resolveLink('plan', notes)?.path).toBe('Plan.md')
    expect(resolveLink('work/plan', notes)?.path).toBe('Work/Plan.md')
  })
  it('retargets links and keeps anchors and labels', () =>
    expect(retargetLinks('[[Old#A|x]] [[Old]] [[Older]]', (t) => t === 'Old', 'New')).toBe('[[New#A|x]] [[New]] [[Older]]'))
})

describe('ranking', () => {
  const rank = (notes: ReturnType<typeof note>[], opts: Partial<Parameters<MentionRanker<(typeof notes)[0]>['rank']>[0]> = {}) => {
    const r = new MentionRanker<(typeof notes)[0]>()
    r.update(notes)
    return r.rank({ context: '', usage: () => undefined, now: NOW, ...opts })
  }

  it('recency halves every half-life', () => {
    expect(recency(NOW, NOW, NOW)).toBeCloseTo(1)
    expect(recency(NOW - HALF_LIFE, NOW - HALF_LIFE, NOW)).toBeCloseTo(0.5)
  })
  it('puts the file that matches the spoken context first', () => {
    const rows = rank([note('Groceries.md', '', 0), note('Budget Review.md', '# Quarterly numbers'), note('Trip.md')], {
      context: 'we need to finish reviewing the budgets',
    })
    expect(rows[0].note.path).toBe('Budget Review.md')
    expect(rows[0].because).toContain('budgets')
  })
  it('uses headings and tags as well as titles', () => {
    expect(rank([note('A.md', '#hiring'), note('B.md', '## Interview loop'), note('C.md')], { context: 'hiring' })[0].note.path).toBe('A.md')
    expect(rank([note('A.md', '#hiring'), note('B.md', '## Interview loop'), note('C.md')], { context: 'the interview' })[0].note.path).toBe('B.md')
  })
  it('counts opens, edits and inbound links as frequency', () => {
    const rows = rank([note('A.md', '[[B]]'), note('B.md'), note('C.md')])
    expect(rows[0].note.path).toBe('B.md')
    expect(rows[0].frequency).toBe(1)
  })
  it('filters by what is typed, best match first', () => {
    const rows = rank([note('My Road.md'), note('Roadmap.md'), note('Road.md'), note('Other.md')], { query: 'road' })
    expect(rows.map((r) => r.note.path)).toEqual(['Road.md', 'Roadmap.md', 'My Road.md'])
    expect(matchQuery('rdmp', 'Roadmap.md')).toBe(1)
    expect(matchQuery('zzz', 'Roadmap.md')).toBe(0)
  })
  it('never empties the list because of speech that is not a file name', () => {
    expect(rank([note('A.md'), note('B.md')], { query: 'and then we', spoken: true })).toHaveLength(2)
    expect(rank([note('A.md'), note('B.md')], { query: 'and then we' })).toHaveLength(0)
  })
  it('finds a spoken name inside filler, and ignores filler alone', () => {
    const notes = [note('Budget Review.md'), note('Theme Ideas.md'), note('Roadmap.md')]
    expect(rank(notes, { query: 'um the budget one', spoken: true }).map((r) => r.note.path)).toEqual(['Budget Review.md'])
    expect(rank(notes, { query: 'the', spoken: true })).toHaveLength(3)
  })
  it('is deterministic, bounded, and leaves out the current note', () => {
    const notes = [note('B.md'), note('A.md'), note('C.md')]
    const rows = rank(notes, { excludeId: 'C.md' })
    expect(rows.map((r) => r.note.path)).toEqual(['A.md', 'B.md'])
    for (const r of rank(notes, { context: 'a b c d' })) for (const v of [r.recency, r.frequency, r.context]) expect(v >= 0 && v <= 1).toBe(true)
  })
  it('stems related words together', () => {
    expect(stem('planning')).toBe(stem('plans'))
    expect(stem('meetings')).toBe(stem('meeting'))
    expect(stem('scheduled')).toBe(stem('schedule'))
  })
  it('ranks 5,000 notes fast enough for every keystroke', () => {
    const r = new MentionRanker<ReturnType<typeof note>>()
    r.update(Array.from({ length: 5000 }, (_, i) => note(`Folder ${i % 40}/Note about topic ${i}.md`, `# Heading ${i}\n#tag${i % 90}`)))
    const start = performance.now()
    for (let i = 0; i < 5; i++) r.rank({ context: 'a note about topic 42 and tag12', query: 'topic 4', usage: () => undefined, now: NOW })
    expect((performance.now() - start) / 5).toBeLessThan(100)
  })
})

describe('permissions', () => {
  const rule = (r: Partial<AccessRule>): AccessRule => ({ id: 'r', scope: 'folder', target: 'Docs', userId: null, role: 'viewer', ...r })
  it('lets the closest rule win', () => {
    const rules = [rule({}), rule({ target: 'Docs/Open', role: 'editor' }), rule({ scope: 'note', target: 'n1', role: 'editor' })]
    expect(effectiveRole('editor', rules, 'u', 'Docs/A.md', 'n0')).toBe('viewer')
    expect(effectiveRole('editor', rules, 'u', 'Docs/Open/A.md', 'n0')).toBe('editor')
    expect(effectiveRole('viewer', rules, 'u', 'Docs/A.md', 'n1')).toBe('editor')
    expect(effectiveRole('editor', rules, 'u', 'Docs2/A.md', 'n0')).toBe('editor')
    expect(effectiveRole('owner', rules, 'u', 'Docs/A.md', 'n0')).toBe('owner')
  })
  it('prefers a personal rule to one for everyone', () => {
    const rules = [rule({}), rule({ userId: 'u', role: 'editor' })]
    expect(effectiveRole('viewer', rules, 'u', 'Docs/A.md')).toBe('editor')
    expect(effectiveRole('editor', rules, 'v', 'Docs/A.md')).toBe('viewer')
  })
})
