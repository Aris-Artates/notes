import { describe, expect, it } from 'vitest'
import * as C from '../src/voice/composer'

const run = (...steps: ((d: C.Draft) => C.Draft)[]) => steps.reduce((d, f) => f(d), C.emptyDraft())
const say = (text: string, final = false, more = false) => (d: C.Draft) => C.hear(d, text, final, true, more)
const tap = (t: C.BlockType) => (d: C.Draft) => C.setType(d, t)
const at = (d: C.Draft) => C.openMention(d)
const pick = (name: string) => (d: C.Draft) => C.pickMention(d, `[[${name}]]`, name)

describe('voice composer', () => {
  it('structures a whole note from taps alone', () => {
    const d = run(
      tap('title'), say('project kickoff', true),
      say('we met today', true), say('and it went well', true),
      tap('header'), say('actions', true),
      tap('bullet'), say('book a room', true), say('send the deck', true),
    )
    expect(C.toMarkdown(d)).toBe('# Project kickoff\n\nWe met today and it went well\n\n## Actions\n\n- Book a room\n- Send the deck')
    expect(C.suggestName(d)).toBe('Project kickoff')
  })
  it('splits speech at the word where the button was tapped, even after the engine revises it', () => {
    const d = run(say('the budget is fine next'), tap('header'), say('the budget is fine next steps'), say('The budget is fine, next steps today', true))
    expect(C.toMarkdown(d)).toBe('The budget is fine, next\n\n## Steps today')
  })
  it('retypes an empty block instead of leaving it behind', () => {
    expect(C.toMarkdown(run(tap('title'), tap('bullet'), say('milk', true)))).toBe('- Milk')
  })
  it('keeps a tap that landed in the part the engine had not closed yet', () => {
    const d = run(say('one two three four'), tap('bullet'), say('one two', true, true), say('three four five'), say('three four five six', true))
    expect(C.toMarkdown(d)).toBe('One two three four\n\n- Five six')
  })
  it('links a file mid-sentence without losing words', () => {
    const d = run(say('talk to design about'), at, say('talk to design about product roadmap'), pick('Product Roadmap'), say('talk to design about product roadmap before friday', true))
    expect(C.toMarkdown(d)).toBe('Talk to design about [[Product Roadmap]] before friday')
  })
  it('keeps dictation that was not naming the file', () => {
    const d = run(say('see', true), at, say('and we should also ship'), pick('Q3 Plan'), say('and we should also ship it', true))
    expect(C.toMarkdown(d)).toBe('See [[Q3 Plan]] and we should also ship it')
  })
  it('does not swallow the file name when it is said again later', () => {
    const d = run(say('see', true), at, pick('Roadmap'), say('roadmap is late', true))
    expect(C.toMarkdown(d)).toBe('See [[Roadmap]] roadmap is late')
  })
  it('puts words back when the drawer is closed', () => {
    const d = run(say('hello', true), at, say('big world', true), C.cancelMention)
    expect(C.toMarkdown(d)).toBe('Hello big world')
  })
  it('keeps recording across a pause while the drawer is open', () => {
    const d = run(tap('bullet'), say('ask', true), at, say('um', true), say('design review'))
    expect(C.spokenQuery(d)).toBe('um design review')
    expect(d.blocks).toHaveLength(1)
  })
  it('does not overwrite a correction typed while speaking', () => {
    const d = run(say('helo wrld'), (x) => C.editBlock(x, 1, 'Hello world'), say('helo wrld how are you', true))
    expect(C.toMarkdown(d)).toBe('Hello world how are you')
  })
  it('drops a removed block and the words already said in it', () => {
    const d = run(say('wrong words'), (x) => C.removeBlock(x, 1), say('wrong words right words', true))
    expect(C.toMarkdown(d)).toBe('Right words')
  })
  it('holds places for batch transcription so late text lands in the right block', () => {
    let d = C.setType(C.emptyDraft(), 'title')
    let a: number, b: number
    ;[d, a] = C.reserve(d, true)
    d = C.setType(d, 'bullet')
    ;[d, b] = C.reserve(d, true)
    d = C.fill(d, b, 'second')
    d = C.fill(d, a, 'first')
    expect(C.toMarkdown(d)).toBe('# First\n\n- Second')
  })
  it('splits text without spaces by character', () => {
    expect(C.toMarkdown(run(say('今日は'), tap('bullet'), say('今日は会議', true)))).toBe('今日は\n\n- 会議')
  })
  it('does not turn spoken text into accidental Markdown', () => {
    expect(C.toMarkdown(run(say('- not a list', true)))).toBe('\\- not a list')
  })
})

it('knows when a pause changes the note', () => {
  expect(C.pauseMatters(C.emptyDraft('bullet'), true)).toBe(true)
  expect(C.pauseMatters(C.emptyDraft('bullet'), false)).toBe(false)
  expect(C.pauseMatters(C.emptyDraft(), true)).toBe(false)
  expect(C.pauseMatters(C.openMention(C.emptyDraft()), false)).toBe(true)
})

it('marks a first version as provisional until the final text replaces it', () => {
  let [d, a] = C.reserve(C.emptyDraft(), true)
  d = C.fill(d, a, 'Settled words.')
  let b: number
  ;[d, b] = C.reserve(d, true)
  d = C.preview(d, b, 'ruff words')
  expect(C.splitProvisional(d, d.blocks[0])).toEqual({ sure: 'Settled words.', rough: ' ruff words' })
  expect(C.mentionContext(C.settledOnly(d))).toBe('Settled words.')
  d = C.fill(d, b, 'rough words')
  d = C.preview(d, b, 'late guess')
  expect(C.splitProvisional(d, d.blocks[0])).toEqual({ sure: 'Settled words. rough words', rough: '' })
  d = C.hear(d, 'still talking', false, true)
  expect(C.splitProvisional(d, d.blocks[0]).rough).toBe(' still talking')
})
