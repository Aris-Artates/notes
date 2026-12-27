/** Connects a speech engine to the composer and keeps the draft safe while recording. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { cloud, local, MOCK, toast, useApp } from '../app'
import * as C from './composer'
import { demoSpeech, pickEngine, previewAvailable, recorderAvailable, webSpeech, webSpeechAvailable, whisper, type EngineId, type Recognizer } from './recognizers'

export const ENGINES: { id: EngineId; label: string; available: () => boolean; why: string }[] = [
  { id: 'webspeech', label: 'Live microphone', available: webSpeechAvailable, why: 'This browser has no live speech recognition.' },
  {
    id: 'whisper',
    label: 'Whisper',
    available: () => !MOCK && recorderAvailable(),
    why: 'Whisper needs the cloud backend. See the README.',
  },
  { id: 'demo', label: 'Demo voice', available: () => true, why: '' },
]

/** The chosen engine, or the best one this browser and setup can run. */
export const resolveEngine = (choice: EngineId | 'auto', signedIn: boolean): EngineId =>
  pickEngine(choice, ENGINES.filter((e) => e.available()).map((e) => e.id), signedIn, import.meta.env.VITE_VOICE_ENGINE)

/** A saved draft has no recording attached any more, so a first version is all there will be of its last words. */
function reopen(saved: C.Draft | null): C.Draft {
  if (!saved?.blocks?.length) return C.emptyDraft()
  const settled = C.cancelMention({ ...saved, targets: [], heard: 0, paused: true })
  return { ...settled, blocks: settled.blocks.map((b) => ({ ...b, segs: b.segs.filter((s) => !s.pending || s.text).map((s) => ({ ...s, pending: false })) })) }
}

export type VoiceStatus = 'idle' | 'starting' | 'listening' | 'stopping'

export function useVoice() {
  const settings = useApp((s) => s.settings)
  const signedIn = useApp((s) => !!s.user)
  const engineId = resolveEngine(settings.engine, signedIn)
  const needsSignIn = engineId === 'whisper' && !signedIn
  const [draft, setDraft] = useState(() => reopen(local.get<C.Draft | null>('voice-draft', null)))
  const [status, setStatus] = useState<VoiceStatus>('idle')
  const [error, setError] = useState<string>()
  // Speech callbacks fire between renders, so the newest draft lives in a ref and the state follows it.
  const now = useRef(draft)
  const engine = useRef<Recognizer | null>(null)
  const level = useRef(0)
  const auto = useRef(settings.autoContinue)
  auto.current = settings.autoContinue

  const update = useCallback((fn: (d: C.Draft) => C.Draft) => {
    now.current = fn(now.current)
    setDraft(now.current)
  }, [])

  useEffect(() => {
    const save = setTimeout(() => local.set('voice-draft', C.hasContent(draft) ? draft : undefined), 250)
    return () => clearTimeout(save)
  }, [draft])

  const start = useCallback(async () => {
    // Recording now would only lose the words: the server refuses audio from people who are not signed in.
    if (engine.current || needsSignIn) return
    setError(undefined)
    const handlers = {
      hear: (text: string, final: boolean, more?: boolean) => {
        if (final) level.current = 0
        else if (engineId === 'webspeech') level.current = 0.35 + Math.random() * 0.5
        update((d) => C.hear(d, text, final, auto.current, more))
      },
      reserve: () => {
        const [next, place] = C.reserve(now.current, auto.current)
        update(() => next)
        return place
      },
      fill: (place: number, text: string) => update((d) => C.fill(d, place, text)),
      preview: (place: number, text: string) => update((d) => C.preview(d, place, text)),
      pause: () => update(C.pause),
      pauseMatters: () => C.pauseMatters(now.current, auto.current),
      status: (s: 'starting' | 'listening' | 'stopped') => {
        if (s !== 'stopped') return setStatus((was) => (was === 'stopping' ? was : s))
        engine.current = null
        level.current = 0
        setStatus('idle')
      },
      error: (text: string, fatal: boolean) => (fatal ? setError(text) : toast(text)),
      level: (v: number) => void (level.current = v),
    }
    const { lang } = settings
    const r =
      engineId === 'webspeech'
        ? webSpeech(handlers, lang)
        : engineId === 'whisper'
          ? whisper(
              handlers,
              // Only settled text: a first version's mistakes would lead the service to repeat them.
              (audio) => cloud.transcribe!(audio, lang, C.mentionContext(C.settledOnly(now.current)).slice(-400)),
              previewAvailable() ? (h) => webSpeech(h, lang) : undefined,
            )
          : demoSpeech(handlers)
    engine.current = r
    await r.start()
  }, [engineId, needsSignIn, settings, update])

  const stop = useCallback(async () => {
    const r = engine.current
    if (!r) return
    setStatus('stopping')
    await r.stop()
    if (engine.current === r) engine.current = null
    level.current = 0
    setStatus('idle')
  }, [])

  useEffect(() => () => void engine.current?.stop(), [])

  // Keep the phone screen on while recording, or the microphone stops with it.
  const recording = status === 'listening' || status === 'starting'
  useEffect(() => {
    if (!recording || !navigator.wakeLock) return
    let lock: WakeLockSentinel | undefined
    let over = false
    navigator.wakeLock.request('screen').then(
      (l) => (over ? void l.release() : (lock = l)),
      () => {},
    )
    return () => {
      over = true
      void lock?.release()
    }
  }, [recording])

  return {
    draft,
    latest: () => now.current,
    status,
    recording,
    error,
    needsSignIn,
    engineId,
    level,
    start,
    stop,
    setType: (t: C.BlockType) => {
      engine.current?.cut()
      update((d) => C.setType(d, t))
    },
    openMention: () => {
      engine.current?.cut()
      update(C.openMention)
    },
    pickMention: (link: string, title: string) => update((d) => C.pickMention(d, link, title)),
    cancelMention: () => update(C.cancelMention),
    edit: (id: number, text: string) => update((d) => C.editBlock(d, id, text)),
    convert: (id: number, t: C.BlockType) => update((d) => C.convertBlock(d, id, t)),
    remove: (id: number) => update((d) => C.removeBlock(d, id)),
    clear: () => {
      update(() => C.emptyDraft())
      local.set('voice-draft', undefined)
    },
  }
}
