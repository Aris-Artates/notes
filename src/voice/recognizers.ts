/** The three ways speech becomes text. All of them drive the same handlers. */
import { LimitReached } from '../cloud/types'
import { tokenStarts } from './composer'

export type EngineId = 'webspeech' | 'whisper' | 'demo'

export interface Handlers {
  /** Streaming engines. Interim text replaces itself until final. */
  hear(text: string, final: boolean, more?: boolean): void
  /** Batch engines: hold a place when speech starts, fill it when the text returns. */
  reserve(): number
  fill(place: number, text: string): void
  /** Batch engines: a quick first version for a place that is not filled yet. */
  preview?(place: number, text: string): void
  pause(): void
  /** Whether a short pause changes the note right now. If not, a batch engine can send longer recordings. */
  pauseMatters?(): boolean
  status(s: 'starting' | 'listening' | 'stopped'): void
  error(message: string, fatal: boolean): void
  /** Loudness in 0–1, where the engine can measure it. */
  level?(value: number): void
}

export interface Recognizer {
  start(): Promise<void>
  /** Resolves once everything said so far has been delivered. */
  stop(): Promise<void>
  /** Called just before a button tap changes the block, so a batch engine can close its segment there. */
  cut(): void
}

type SpeechCtor = new () => {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  onstart: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

const speechCtor = (): SpeechCtor | undefined => {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}

export const webSpeechAvailable = () => typeof window !== 'undefined' && !!speechCtor()
export const recorderAvailable = () => typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/**
 * Whether live recognition can run while the microphone is also being recorded. Desktop Chrome and Edge manage it.
 * Phones and Safari give the microphone to one of the two, which would leave the recording silent.
 */
export const previewAvailable = () =>
  webSpeechAvailable() && /Chrome\//.test(navigator.userAgent) && !/Android|Mobile/.test(navigator.userAgent)

/** Whisper runs on the server for signed-in people only, so signed out the browser's own recognition is the better default. */
export function pickEngine(choice: EngineId | 'auto', usable: EngineId[], signedIn: boolean, preferred?: string): EngineId {
  if (choice !== 'auto' && usable.includes(choice)) return choice
  if (!signedIn && usable.includes('webspeech')) return 'webspeech'
  return usable.find((id) => id === preferred) ?? usable[0]
}

/** People tap stop on their last word, so keep listening this long after the tap. */
const TAIL_MS = 500
/** How long the browser's service may take to confirm the last words. */
const CONFIRM_MS = 4000
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function webSpeech(h: Handlers, lang: string): Recognizer {
  const Ctor = speechCtor()!
  // Android Chrome repeats earlier results in continuous mode, so there it runs one phrase at a time and restarts.
  const continuous = !/Android/i.test(navigator.userAgent)
  let wanted = false
  let rec: InstanceType<SpeechCtor> | undefined
  let interim = ''
  let failures = 0
  let live = false
  let finished: (() => void) | undefined
  let stopping: Promise<void> | undefined

  /** The engine sometimes stops without confirming its last words. Keep them. */
  const keepInterim = () => {
    if (interim) h.hear(interim, true)
    interim = ''
  }

  const launch = () => {
    const r = new Ctor()
    const startedAt = Date.now()
    rec = r
    live = true
    r.lang = lang
    r.continuous = continuous
    r.interimResults = true
    let done = 0
    /** The last words shown for each result, in case the engine closes it with nothing. */
    const shown: string[] = []
    r.onstart = () => h.status('listening')
    r.onresult = (e) => {
      failures = 0
      const first = done
      const open = Array.from(e.results).slice(first)
      // A withdrawn guess with nothing in its place: what is on screen is still the best there is.
      if (!open.length) return
      interim = ''
      open.forEach((result, i) => {
        const text = result[0].transcript.trim() ? result[0].transcript : (shown[first + i] ?? '')
        shown[first + i] = text
        if (result.isFinal && !interim) {
          done++
          h.hear(text, true, i < open.length - 1)
        } else interim += text
      })
      if (interim) h.hear(interim, false)
    }
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        wanted = false
        h.error('The microphone is blocked. Allow it in the browser’s site settings, then tap the mic again.', true)
      } else if (e.error === 'audio-capture') {
        wanted = false
        h.error('No microphone found. Connect one, then tap the mic again.', true)
      } else if (e.error === 'network' || ++failures > 3) {
        wanted = false
        h.error('Live transcription needs a connection in this browser. Your words so far are safe.', true)
      }
    }
    r.onend = () => {
      live = false
      keepInterim()
      if (wanted) {
        // Words spoken before the restart are lost, so restart at once unless the engine is failing straight away.
        if (Date.now() - startedAt > 1000) launch()
        else setTimeout(() => wanted && launch(), 150)
        return
      }
      h.status('stopped')
      finished?.()
    }
    try {
      r.start()
    } catch {
      live = false
      wanted = false
      h.error('The browser could not start listening. Tap the mic to try again.', true)
      h.status('stopped')
    }
  }

  return {
    async start() {
      wanted = true
      failures = 0
      h.status('starting')
      launch()
    },
    stop() {
      return (stopping ??= (async () => {
        if (wanted) await wait(TAIL_MS)
        wanted = false
        if (!live) return
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (rec) rec.onresult = rec.onend = null
            keepInterim()
            rec?.abort()
            resolve()
          }, CONFIRM_MS)
          finished = () => {
            clearTimeout(timer)
            resolve()
          }
          try {
            rec?.stop()
          } catch {
            finished()
          }
        })
      })())
    },
    cut() {},
  }
}

// What counts as speech follows the room's own noise, between these two, so quiet word endings are not taken for silence.
const MIN_SPEECH_LEVEL = 0.008
const MAX_SPEECH_LEVEL = 0.018
const PAUSE_MS = 700
/** Where a short pause changes nothing, wait this long: services limit how many recordings they take a day. */
const REST_MS = 2500
/** After this long, cut at the next short gap between words. */
const LONG_SEGMENT_MS = 20_000
const GAP_MS = 150
/** Cut here even in the middle of a word. */
const MAX_SEGMENT_MS = 28_000

/** Words the live engine has heard for one held place. `from` skips those that belong to the place before it. */
interface Rough {
  place: number
  from: number
  text: string
}

/**
 * Records short segments, cut at pauses or button taps, and sends each one to a Whisper endpoint.
 * `live` is a streaming engine that shows a first version meanwhile. If it fails, only the first version is missing.
 */
export function whisper(
  h: Handlers,
  transcribe: (audio: Blob) => Promise<string>,
  live?: (h: Handlers) => Recognizer,
): Recognizer {
  let stream: MediaStream | undefined
  let audio: AudioContext | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let queue: Promise<void> = Promise.resolve()
  let stopping: Promise<void> | undefined
  let segment: { rec: MediaRecorder; rough: Rough | null; startedAt: number; lastLoud: number } | undefined
  let over = false
  /** Set once the service says this person's requests for today are used up. Nothing more is sent after that. */
  let limit: LimitReached | undefined
  let toldLimit = false
  /** Where the live engine's words go: the newest place, which also gets words that arrive after its recording ended. */
  let rough: Rough | undefined
  /** Phrases the live engine closed since that place was opened, and the one it is still changing. */
  let closed = ''
  let interim = ''
  const liveEngine = live?.({
    hear(text, final) {
      interim = final ? '' : text
      if (final) closed += `${text} `
      if (!rough || over) return
      const all = closed + interim
      const start = tokenStarts(all)[rough.from]
      rough.text = start === undefined ? '' : all.slice(start).trim()
      h.preview?.(rough.place, rough.text)
    },
    reserve: () => 0,
    fill: () => {},
    pause: () => {},
    status: () => {},
    error: () => {},
  })
  const reserve = (): Rough => {
    closed = ''
    return (rough = { place: h.reserve(), from: tokenStarts(interim).length, text: '' })
  }

  const open = () => {
    const chunks: Blob[] = []
    const rec = new MediaRecorder(stream!)
    const mine = { rec, rough: null as Rough | null, startedAt: Date.now(), lastLoud: 0 }
    segment = mine
    rec.ondataavailable = (e) => void (e.data.size && chunks.push(e.data))
    rec.onstop = () => {
      const held = mine.rough
      if (!held) return
      const speech = new Blob(chunks, { type: rec.mimeType || chunks[0]?.type }) // Firefox names the type only on the data
      // One retry, so a brief network problem does not cost a phrase.
      const send = async () => {
        if (limit) throw limit
        try {
          return await transcribe(speech)
        } catch (e) {
          if (e instanceof LimitReached) limit = e
          throw e
        }
      }
      const result = send().catch(() => wait(600).then(send))
      result.catch(() => {})
      queue = queue.then(async () => {
        try {
          // An empty answer means it heard only noise. If the live engine heard words, keep those.
          h.fill(held.place, (await result).trim() || held.text)
        } catch (e) {
          h.fill(held.place, held.text)
          if (e instanceof LimitReached) {
            if (toldLimit) return
            toldLimit = true
            // Without a live engine, anything said from here on would be lost, so stop listening.
            if (!liveEngine) void recognizer.stop()
            h.error(liveEngine ? `${e.message} Until then, Sotto uses your browser’s voice typing.` : `One phrase could not be transcribed. ${e.message}`, !liveEngine)
            return
          }
          const why = e instanceof Error ? e.message : 'unknown error'
          h.error(held.text ? `Kept the first version of one phrase: ${why}` : `One phrase could not be transcribed: ${why}`, false)
        }
      })
    }
    rec.start()
  }
  const close = () => {
    if (segment?.rec.state === 'recording') segment.rec.stop()
    segment = undefined
  }
  /** Starts the next recording before ending this one, so no sound falls between them. */
  const next = () => {
    const old = segment
    open()
    if (old?.rec.state === 'recording') old.rec.stop()
  }

  const recognizer: Recognizer = {
    async start() {
      h.status('starting')
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
      } catch {
        h.error('The microphone is blocked or missing. Check the browser’s site settings, then tap the mic again.', true)
        h.status('stopped')
        return
      }
      if (stopping) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      audio = new AudioContext()
      const analyser = audio.createAnalyser()
      analyser.fftSize = 1024
      audio.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      let noise = MIN_SPEECH_LEVEL
      open()
      void liveEngine?.start()
      h.status('listening')
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples)
        const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
        h.level?.(Math.min(1, rms * 8))
        if (!segment) return
        const now = Date.now()
        noise += (rms - noise) * (rms < noise ? 0.1 : 0.002)
        if (rms > Math.min(MAX_SPEECH_LEVEL, Math.max(MIN_SPEECH_LEVEL, noise * 2.5))) {
          segment.lastLoud = now
          segment.rough ??= reserve()
        }
        if (segment.rough && now - segment.lastLoud > ((h.pauseMatters?.() ?? true) ? PAUSE_MS : REST_MS)) {
          next()
          h.pause()
        } else {
          const age = now - segment.startedAt
          if (age > MAX_SEGMENT_MS || (age > LONG_SEGMENT_MS && now - segment.lastLoud > GAP_MS)) next()
        }
      }, 50)
    },
    stop() {
      return (stopping ??= (async () => {
        void liveEngine?.stop()
        if (segment) await wait(TAIL_MS)
        clearInterval(timer)
        const rec = segment?.rec
        const flushed = rec?.state === 'recording' ? new Promise((r) => rec.addEventListener('stop', r, { once: true })) : undefined
        close()
        await flushed
        stream?.getTracks().forEach((t) => t.stop())
        void audio?.close()
        // Not stopped until the text is in: whoever saves the note waits for this.
        await queue
        over = true
        h.status('stopped')
      })())
    },
    cut() {
      if (segment?.rough) next()
    },
  }
  return recognizer
}

const SCRIPT = [
  'weekly planning notes',
  'we agreed the launch moves to the second week of march so design has time to finish',
  'the budget needs one more review before friday',
  'ask the research team for the interview summaries',
  'book a room for the retrospective',
  'next time we should start with the open questions from last week',
]

/** Plays a script as if someone were speaking, so every control can be tried without a microphone. */
export function demoSpeech(h: Handlers): Recognizer {
  let timer: ReturnType<typeof setTimeout> | undefined
  let line = 0
  let spoken: string[] = []
  const step = () => {
    const all = SCRIPT[line % SCRIPT.length].split(' ')
    h.level?.(0.3 + 0.5 * Math.random())
    spoken = all.slice(0, spoken.length + 1)
    const final = spoken.length === all.length
    h.hear(spoken.join(' '), final)
    if (final) {
      spoken = []
      line++
      h.level?.(0)
    }
    timer = setTimeout(step, final ? 1500 : 260)
  }
  return {
    async start() {
      h.status('listening')
      timer = setTimeout(step, 500)
    },
    async stop() {
      clearTimeout(timer)
      if (spoken.length) {
        h.hear(spoken.join(' '), true)
        spoken = []
        line++
      }
      h.level?.(0)
      h.status('stopped')
    },
    cut() {},
  }
}
