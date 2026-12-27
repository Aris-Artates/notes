import { readdirSync, readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { SupabaseClient } from '@supabase/supabase-js'

/** The parts of a Supabase project the migration relies on. */
const STUB = `
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', email_confirmed_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  create publication supabase_realtime;
`

export async function freshDatabase() {
  const pg = await PGlite.create()
  await pg.exec(STUB)
  for (const file of readdirSync('supabase/migrations').sort()) await pg.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  return pg
}

/** A supabase-js look-alike that runs rpc() on the real schema as the given user. */
export function clientFor(pg: PGlite, user: { id: string; email: string } | null): SupabaseClient {
  const as = <T>(fn: (q: (sql: string, args?: unknown[]) => Promise<T[]>) => Promise<T[]>) =>
    pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user?.id ?? ''])
      await tx.exec(`set local role ${user ? 'authenticated' : 'anon'}`)
      return fn(async (sql, args) => (await tx.query<T>(sql, args)).rows)
    })
  return {
    async rpc(name: string, args: Record<string, unknown>) {
      try {
        const keys = Object.keys(args)
        const rows = await as<{ r: unknown }>((q) =>
          q(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k])),
        )
        return { data: rows[0]?.r ?? null, error: null }
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } }
      }
    },
    sql: (text: string) => as((q) => q(text)),
    auth: { getSession: async () => ({ data: { session: user && { user: { ...user, user_metadata: {} } } } }) },
    functions: { invoke: async () => ({ data: null, error: {} }) },
  } as unknown as SupabaseClient
}
