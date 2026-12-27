import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { GUIDE } from '../src/guide'

it('gives every topic its pictures and at most three steps', () => {
  for (const t of GUIDE) {
    expect(t.steps.length, t.id).toBeLessThanOrEqual(3)
    for (const kind of ['gif', 'png']) expect(existsSync(`public/guide/${t.id}.${kind}`), `${t.id}.${kind}`).toBe(true)
  }
})

// After changing src/guide.ts, run `npx vitest run tests/guide.test.ts -u` to write docs/guide.md again.
it('matches the guide in docs', async () => {
  const link = (title: string) => `#${title.toLowerCase().replace(/[^\w -]/g, '').replace(/ /g, '-')}`
  const topics = GUIDE.map((t) =>
    [`## ${t.title}`, `![${t.title}](../public/guide/${t.id}.gif)`, t.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'), (t.notes ?? []).map((n) => `- ${n}`).join('\n')]
      .filter(Boolean)
      .join('\n\n'),
  )
  const md = ['# How to use Sotto', 'The same guide is in the app: select the question mark next to Settings.', GUIDE.map((t) => `- [${t.title}](${link(t.title)})`).join('\n'), ...topics].join('\n\n')
  await expect(`${md}\n`).toMatchFileSnapshot('../docs/guide.md')
})
