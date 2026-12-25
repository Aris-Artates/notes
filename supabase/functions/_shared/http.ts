export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

/** The project's public key. Supabase is retiring the older SUPABASE_ANON_KEY, so that is only the fallback. */
export const publicKey = (): string => {
  const keys: Record<string, string> = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}')
  return keys.default ?? Object.values(keys)[0] ?? Deno.env.get('SUPABASE_ANON_KEY') ?? ''
}
