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

export function webSpeech(h: Handlers, lang: string): Recognizer {
  const Ctor = speechCtor()!
  // Android Chrome repeats earlier results in continuous mode, so there it runs one phrase at a time and restarts.
  const continuous = !/Android/i.test(navigator.userAgent)
  let wanted = false
  let rec: InstanceType<SpeechCtor> | undefined
  let interim = ''
  let failures = 0
  let finished: (() => void) | undefined

  const launch = () => {
    const r = new Ctor()
    rec = r
    r.lang = lang
    r.continuous = continuous
    r.interimResults = true
    let done = 0
    r.onstart = () => h.status('listening')
    r.onresult = (e) => {
      failures = 0
      const open = Array.from(e.results).slice(done)
      interim = ''
      open.forEach((result, i) => {
        const text = result[0].transcript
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
      // The engine sometimes stops without confirming its last words. Keep them.
      if (interim) h.hear(interim, true)
      interim = ''
      if (wanted) {
        setTimeout(() => wanted && launch(), 120)
        return
      }
      h.status('stopped')
      finished?.()
    }
    try {
      r.start()
    } catch {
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
      wanted = false
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          rec?.abort()
          resolve()
        }, 1500)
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
    },
    cut() {},
  }
}

const SPEECH_LEVEL = 0.018
const PAUSE_MS = 700
const MAX_SEGMENT_MS = 14_000

/** Records short segments, cut at pauses or button taps, and sends each one to a Whisper endpoint. */
export function whisper(h: Handlers, transcribe: (audio: Blob) => Promise<string>): Recognizer {
  let stream: MediaStream | undefined
  let audio: AudioContext | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let queue: Promise<void> = Promise.resolve()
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
      const result = transcribe(new Blob(chunks, { type: rec.mimeType }))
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

  return {
    async start() {
      h.status('starting')
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      } catch {
        h.error('The microphone is blocked or missing. Check the browser’s site settings, then tap the mic again.', true)
        h.status('stopped')
        return
      }
      audio = new AudioContext()
      const analyser = audio.createAnalyser()
      analyser.fftSize = 1024
      audio.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      open()
      h.status('listening')
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples)
        const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
        h.level?.(Math.min(1, rms * 8))
        if (!segment) return
        const now = Date.now()
        if (rms > SPEECH_LEVEL) {
          segment.lastLoud = now
          segment.place ??= h.reserve()
        }
        if (segment.place !== null && now - segment.lastLoud > PAUSE_MS) {
          close()
          h.pause()
          open()
        } else if (now - segment.startedAt > MAX_SEGMENT_MS) {
          close()
          open()
        }
      }, 50)
    },
    async stop() {
      clearInterval(timer)
      const rec = segment?.rec
      const flushed = rec?.state === 'recording' ? new Promise((r) => rec.addEventListener('stop', r, { once: true })) : undefined
      close()
      await flushed
      stream?.getTracks().forEach((t) => t.stop())
      void audio?.close()
      h.status('stopped')
      await queue
    },
    cut() {
      if (!segment || segment.place === null) return
      close()
      open()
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
