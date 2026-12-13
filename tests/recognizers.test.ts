import { beforeEach, expect, it, vi } from 'vitest'
import { webSpeech, type Handlers } from '../src/voice/recognizers'

/** Stands in for the browser's engine, so its known quirks can be replayed. */
class FakeSpeech {
  static all: FakeSpeech[] = []
  continuous = false
  onresult: ((e: unknown) => void) | null = null
  onerror: ((e: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  onstart: (() => void) | null = null
  constructor() {
    FakeSpeech.all.push(this)
  }
  start() {
    this.onstart?.()
  }
  stop() {
    this.onend?.()
  }
  abort() {}
  emit(...parts: [string, boolean][]) {
    this.onresult?.({ results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) })
  }
}
const rig = () => {
  const heard: [string, boolean, boolean?][] = []
  const errors: string[] = []
  const h: Handlers = {
    hear: (t, f, m) => void heard.push([t, f, m]), error: (m) => void errors.push(m),
    reserve: () => 0, fill: () => {}, pause: () => {}, status: () => {},
  }
  return { heard, errors, rec: webSpeech(h, 'en-US') }
}
beforeEach(() => {
  FakeSpeech.all = []
  vi.useFakeTimers()
  vi.stubGlobal('window', { webkitSpeechRecognition: FakeSpeech })
  vi.stubGlobal('navigator', { userAgent: 'Chrome' })
})

it('joins interim pieces and reports each final phrase once', async () => {
  const { heard, rec } = rig()
  await rec.start()
  const s = FakeSpeech.all[0]
  s.emit(['hello', false], [' world', false])
  s.emit(['hello world', true])
  s.emit(['hello world', true], ['next', false])
  s.emit(['hello world', true], ['next one', true])
  expect(heard).toEqual([['hello world', false, undefined], ['hello world', true, false], ['next', false, undefined], ['next one', true, false]])
})
it('restarts when the engine stops by itself, keeping unconfirmed words', async () => {
  const { heard, rec } = rig()
  await rec.start()
  FakeSpeech.all[0].emit(['half a sent', false])
  FakeSpeech.all[0].onend!()
  vi.advanceTimersByTime(200)
  expect(heard.at(-1)).toEqual(['half a sent', true, undefined])
  expect(FakeSpeech.all).toHaveLength(2)
  await rec.stop()
  vi.advanceTimersByTime(500)
  expect(FakeSpeech.all).toHaveLength(2)
})
it('does not restart after the microphone is refused', async () => {
  const { errors, rec } = rig()
  await rec.start()
  FakeSpeech.all[0].onerror!({ error: 'not-allowed' })
  FakeSpeech.all[0].onend!()
  vi.advanceTimersByTime(500)
  expect(errors[0]).toMatch(/blocked/)
  expect(FakeSpeech.all).toHaveLength(1)
})
it('listens phrase by phrase on Android', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome' })
  await rig().rec.start()
  expect(FakeSpeech.all[0].continuous).toBe(false)
})
