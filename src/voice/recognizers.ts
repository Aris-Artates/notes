/** The three ways speech becomes text. All of them drive the same handlers. */

export type EngineId = 'webspeech' | 'whisper' | 'demo'

export interface Handlers {
  /** Streaming engines. Interim text replaces itself until final. */
  hear(text: string, final: boolean, more?: boolean): void
  /** Batch engines: hold a place when speech starts, fill it when the text returns. */
  reserve(): number
  fill(place: number, text: string): void
  pause(): void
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
/** After this long, cut at the next short gap between words. */
const LONG_SEGMENT_MS = 14_000
const GAP_MS = 150
/** Cut here even in the middle of a word. */
const MAX_SEGMENT_MS = 28_000

/** Records short segments, cut at pauses or button taps, and sends each one to a Whisper endpoint. */
export function whisper(h: Handlers, transcribe: (audio: Blob) => Promise<string>): Recognizer {
  let stream: MediaStream | undefined
  let audio: AudioContext | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let queue: Promise<void> = Promise.resolve()
  let stopping: Promise<void> | undefined
  let segment: { rec: MediaRecorder; place: number | null; startedAt: number; lastLoud: number } | undefined

  const open = () => {
    const chunks: Blob[] = []
    const rec = new MediaRecorder(stream!)
    const mine = { rec, place: null as number | null, startedAt: Date.now(), lastLoud: 0 }
    segment = mine
    rec.ondataavailable = (e) => void (e.data.size && chunks.push(e.data))
    rec.onstop = () => {
      if (mine.place === null) return
      const { place } = mine
      const speech = new Blob(chunks, { type: rec.mimeType })
      // One retry, so a brief network problem does not cost a phrase.
      const result = transcribe(speech).catch(() => wait(600).then(() => transcribe(speech)))
      result.catch(() => {})
      queue = queue.then(async () => {
        try {
          h.fill(place, await result)
        } catch (e) {
          h.fill(place, '')
          h.error(`One phrase could not be transcribed: ${e instanceof Error ? e.message : 'unknown error'}`, false)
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

  return {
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
          segment.place ??= h.reserve()
        }
        if (segment.place !== null && now - segment.lastLoud > PAUSE_MS) {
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
        h.status('stopped')
      })())
    },
    cut() {
      if (segment && segment.place !== null) next()
    },
  }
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
