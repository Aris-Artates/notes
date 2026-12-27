import { beforeEach, expect, it, vi } from 'vitest'
import { LimitReached } from '../src/cloud/types'
import { pickEngine, previewAvailable, webSpeech, whisper, type Handlers } from '../src/voice/recognizers'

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
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(1000)
  await stopped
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
it('still hears a word finished just after stop is tapped', async () => {
  const { heard, rec } = rig()
  await rec.start()
  const s = FakeSpeech.all[0]
  s.emit(['the last', false])
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(300)
  s.emit(['the last word', false])
  await vi.advanceTimersByTimeAsync(300)
  await stopped
  expect(heard.at(-1)).toEqual(['the last word', true, undefined])
})
it('waits for a slow engine, then keeps what it has', async () => {
  const { heard, rec } = rig()
  await rec.start()
  const s = FakeSpeech.all[0]
  s.stop = () => {}
  s.emit(['the last', false])
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(3000)
  s.emit(['the last word', false])
  await vi.advanceTimersByTimeAsync(2000)
  await stopped
  expect(heard.at(-1)).toEqual(['the last word', true, undefined])
})
it('keeps words the engine withdraws or closes with nothing', async () => {
  const { heard, rec } = rig()
  await rec.start()
  const s = FakeSpeech.all[0]
  s.emit(['keep me', false])
  s.emit(['', true])
  expect(heard.at(-1)).toEqual(['keep me', true, false])
  s.emit(['', true], ['me too', false])
  s.emit(['', true])
  s.onend!()
  expect(heard.at(-1)).toEqual(['me too', true, undefined])
})
it('restarts without a gap after a normal phrase', async () => {
  const { rec } = rig()
  await rec.start()
  vi.advanceTimersByTime(3000)
  FakeSpeech.all[0].onend!()
  expect(FakeSpeech.all).toHaveLength(2)
})

/** A microphone whose loudness the test sets, and a recorder that only counts. */
async function whisperRig(transcribe: () => Promise<string>, pauseMatters?: () => boolean, live?: (h: Handlers) => ReturnType<typeof webSpeech>) {
  const mic = { level: 0 }
  const log: string[] = []
  class Recorder extends EventTarget {
    state = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable?: (e: { data: Blob }) => void
    onstop?: () => void
    start() {
      this.state = 'recording'
    }
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['x']) })
        this.onstop?.()
        this.dispatchEvent(new Event('stop'))
      })
    }
  }
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('AudioContext', class {
    createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData: (a: Float32Array) => void a.fill(mic.level) })
    createMediaStreamSource = () => ({ connect: () => {} })
    close = async () => {}
  })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } })
  let place = 0
  const rec = whisper({
    hear: () => {}, reserve: () => ++place, fill: (p, t) => void log.push(`${p}:${t}`), pause: () => void log.push('pause'),
    status: (s) => void log.push(s), error: (m) => void log.push(m),
    pauseMatters, preview: (p, t) => void log.push(`${p}~${t}`),
  }, transcribe, live)
  await rec.start()
  return { mic, log, rec }
}
it('whisper: is not stopped until the last phrase has its text', async () => {
  const { mic, log, rec } = await whisperRig(() => new Promise((r) => setTimeout(() => r('last words'), 2000)))
  mic.level = 0.1
  await vi.advanceTimersByTimeAsync(500)
  const stopped = Promise.all([rec.stop(), rec.stop()])
  await vi.advanceTimersByTimeAsync(1000)
  expect(log).not.toContain('stopped')
  await vi.advanceTimersByTimeAsync(2000)
  await stopped
  expect(log.slice(-2)).toEqual(['1:last words', 'stopped'])
})
it('whisper: hears quiet words in a quiet room, and tries a failed phrase again', async () => {
  let calls = 0
  const { mic, log, rec } = await whisperRig(async () => {
    if (!calls++) throw new Error('offline')
    return 'quiet'
  })
  mic.level = 0.001
  await vi.advanceTimersByTimeAsync(3000)
  mic.level = 0.012
  await vi.advanceTimersByTimeAsync(400)
  mic.level = 0.001
  await vi.advanceTimersByTimeAsync(2000)
  expect(log).toContain('1:quiet')
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(1000)
  await stopped
  expect(calls).toBe(2)
})
it('whisper: cuts long speech between words, not through one', async () => {
  let calls = 0
  const { mic, rec } = await whisperRig(async () => `${++calls}`)
  mic.level = 0.1
  await vi.advanceTimersByTimeAsync(21_000)
  expect(calls).toBe(0)
  mic.level = 0
  await vi.advanceTimersByTimeAsync(250)
  expect(calls).toBe(1)
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(1000)
  await stopped
})
it('whisper: rides over short pauses where they change nothing', async () => {
  let matters = false
  let calls = 0
  const { mic, rec } = await whisperRig(async () => `${++calls}`, () => matters)
  const say = async (quiet: number) => {
    mic.level = 0.1
    await vi.advanceTimersByTimeAsync(1000)
    mic.level = 0
    await vi.advanceTimersByTimeAsync(quiet)
  }
  await say(1000)
  await say(1000)
  expect(calls).toBe(0)
  await say(3000)
  expect(calls).toBe(1)
  matters = true
  await say(1000)
  expect(calls).toBe(2)
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(1000)
  await stopped
  expect(calls).toBe(2)
})

/** A live engine the test speaks for. */
const fakeLive = () => {
  const live = { hear: (() => {}) as Handlers['hear'], stopped: 0 }
  return { live, make: (h: Handlers) => ((live.hear = h.hear), { start: async () => {}, stop: async () => void live.stopped++, cut() {} }) }
}
it('whisper: shows a first version, then replaces it, without mixing phrases', async () => {
  const { live, make } = fakeLive()
  let n = 0
  const { mic, log, rec } = await whisperRig(async () => `exact ${++n}`, undefined, make)
  mic.level = 0.1
  await vi.advanceTimersByTimeAsync(200)
  live.hear('ruff', false)
  live.hear('ruff one', false)
  expect(log.slice(-2)).toEqual(['1~ruff', '1~ruff one'])
  // A button tap in the middle of the live engine's phrase: later words belong to the next place.
  rec.cut()
  await vi.advanceTimersByTimeAsync(100)
  expect(log).toContain('1:exact 1')
  live.hear('ruff one two', false)
  expect(log.at(-1)).toBe('2~two')
  live.hear('rough one two', true)
  live.hear('three', false)
  expect(log.at(-1)).toBe('2~two three')
  const stopped = rec.stop()
  await vi.advanceTimersByTimeAsync(1000)
  await stopped
  expect(live.stopped).toBe(1)
  expect(log.slice(-2)).toEqual(['2:exact 2', 'stopped'])
  live.hear('too late', false)
  expect(log.at(-1)).toBe('stopped')
})
it('whisper: keeps the first version when the service fails or answers with nothing', async () => {
  for (const service of [async () => '', async () => Promise.reject(new Error('limit reached'))]) {
    const { live, make } = fakeLive()
    const { mic, log, rec } = await whisperRig(service, undefined, make)
    mic.level = 0.1
    await vi.advanceTimersByTimeAsync(200)
    live.hear('do not lose me', false)
    const stopped = rec.stop()
    await vi.advanceTimersByTimeAsync(2000)
    await stopped
    expect(log).toContain('1:do not lose me')
  }
})
it('whisper: sends nothing more once the daily limit is reached', async () => {
  for (const withLive of [true, false]) {
    const { live, make } = fakeLive()
    let calls = 0
    const { mic, log, rec } = await whisperRig(async () => (calls++, Promise.reject(new LimitReached('Used up.'))), undefined, withLive ? make : undefined)
    for (const words of ['first', 'second']) {
      mic.level = 0.1
      await vi.advanceTimersByTimeAsync(500)
      live.hear(words, true)
      mic.level = 0
      await vi.advanceTimersByTimeAsync(3000)
    }
    expect(calls).toBe(1)
    expect(log.filter((l) => l.includes('Used up.'))).toHaveLength(1)
    // With a live engine its words are kept and it goes on. Without one, it stops before more is lost.
    if (withLive) expect(log).toEqual(expect.arrayContaining(['1:first', '2:second']))
    expect(log.includes('stopped')).toBe(!withLive)
    const stopped = rec.stop()
    await vi.advanceTimersByTimeAsync(1000)
    await stopped
  }
})
it('shows a first version only where recording and recognition can share the microphone', () => {
  const on = (userAgent: string) => (vi.stubGlobal('navigator', { userAgent }), previewAvailable())
  expect(on('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36')).toBe(true)
  expect(on('Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36')).toBe(false)
  expect(on('Mozilla/5.0 (Macintosh) Version/19.0 Safari/605.1.15')).toBe(false)
})
it('picks an engine that will work: Whisper needs an account', () => {
  const all = ['webspeech', 'whisper', 'demo'] as const
  expect(pickEngine('auto', [...all], true, 'whisper')).toBe('whisper')
  expect(pickEngine('auto', [...all], false, 'whisper')).toBe('webspeech')
  // Firefox has no recognition of its own. Asking to sign in beats typing demo text into someone's note.
  expect(pickEngine('auto', ['whisper', 'demo'], false, 'whisper')).toBe('whisper')
  expect(pickEngine('whisper', [...all], false)).toBe('whisper')
  expect(pickEngine('webspeech', ['whisper', 'demo'], true, 'whisper')).toBe('whisper')
})
