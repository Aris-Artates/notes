/**
 * Speech to text on a server. Keeps the API key on the server.
 *
 * Secrets: WHISPER_API_KEY, and optionally WHISPER_URL and WHISPER_MODEL for any OpenAI-compatible endpoint.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { cors, json, publicKey } from '../_shared/http.ts'

const env = (k: string) => Deno.env.get(k) ?? ''
const MAX_BYTES = 10 * 1024 * 1024

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const db = createClient(env('SUPABASE_URL'), publicKey(), { global: { headers: { Authorization: `Bearer ${jwt}` } } })
    const { data, error } = await db.auth.getUser(jwt)
    if (error || !data.user) return json({ error: 'Sign in first' }, 401)

    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof File) || file.size > MAX_BYTES) return json({ error: 'Send one audio file under 10 MB' }, 400)

    const { data: allowed, error: uncounted } = await db.rpc('use_whisper')
    if (uncounted) throw uncounted
    if (!allowed) return json({ error: 'You have used all your Whisper requests for today.', code: 'daily_limit' }, 429)

    const body = new FormData()
    body.append('file', file, file.name)
    body.append('model', env('WHISPER_MODEL') || 'whisper-1')
    const language = String(form.get('language') ?? '')
    if (/^[a-z]{2,3}$/.test(language)) body.append('language', language)
    const before = String(form.get('prompt') ?? '').slice(-400)
    if (before) body.append('prompt', before)
    const res = await fetch(env('WHISPER_URL') || 'https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('WHISPER_API_KEY')}` },
      body,
    })
    if (!res.ok) {
      console.error('whisper', res.status, await res.text())
      if (res.status === 429) return json({ error: 'The transcription limit is used up for now. Try again later.' }, 429)
      return json({ error: 'The transcription service refused the audio' }, 502)
    }
    const { text } = await res.json()
    return json({ text })
  } catch (e) {
    console.error(e)
    return json({ error: 'Transcription failed' }, 500)
  }
})
