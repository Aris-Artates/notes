import type { SupabaseClient, User as AuthUser } from '@supabase/supabase-js'
import type { RemoteNote, Revision, User } from '../core/types'
import { LimitReached, type Cloud, type Hello, type InvitePeek, type InviteResult, type Outgoing, type PushResult } from './types'

const toUser = (u: AuthUser | null | undefined): User | null =>
  u
    ? {
        id: u.id,
        email: (u.email ?? '').toLowerCase(),
        name: (u.user_metadata?.full_name as string) || (u.email ?? '').split('@')[0],
        avatar: u.user_metadata?.avatar_url as string | undefined,
      }
    : null

export class SupabaseCloud implements Cloud {
  readonly kind = 'supabase'
  private db: SupabaseClient

  constructor(db: SupabaseClient) {
    this.db = db
  }

  private async rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.db.rpc(name, args)
    if (error) throw new Error(error.message)
    return data as T
  }

  async user() {
    // Reads the saved session, so a signed-in device still knows who it belongs to when offline.
    const { data } = await this.db.auth.getSession()
    return toUser(data.session?.user)
  }
  onUser(fn: (user: User | null) => void) {
    const { data } = this.db.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') fn(toUser(session?.user))
    })
    return () => data.subscription.unsubscribe()
  }
  async signIn() {
    const { error } = await this.db.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } },
    })
    if (error) throw new Error(error.message)
  }
  async signOut() {
    await this.db.auth.signOut({ scope: 'local' })
  }

  async hello(d: { id: string; name: string; platform: string }): Promise<Hello> {
    const res = await this.rpc<Partial<Hello>>('hello', { p_device: d.id, p_name: d.name, p_platform: d.platform })
    return { revoked: !!res.revoked, spaces: res.spaces ?? [], devices: res.devices ?? [], contacts: res.contacts ?? [] }
  }
  revokeDevice(id: string) {
    return this.rpc<void>('revoke_device', { p_device: id })
  }
  subscribe(fn: () => void) {
    // Every accepted write bumps its space row, so watching that one small row is enough to know when to pull.
    const channel = this.db
      .channel('sotto')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'spaces' }, fn)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'memberships' }, fn)
      .subscribe()
    return () => void this.db.removeChannel(channel)
  }

  pull(spaceId: string, since: number, limit: number) {
    return this.rpc<RemoteNote[]>('pull_notes', { p_space: spaceId, p_since: since, p_limit: limit })
  }
  push(n: Outgoing, deviceId: string) {
    return this.rpc<PushResult>('push_note', {
      p_space: n.spaceId,
      p_id: n.id,
      p_path: n.path,
      p_content: n.content,
      p_created_at: n.createdAt,
      p_updated_at: n.updatedAt,
      p_deleted: n.deleted,
      p_base_rev: n.baseRev,
      p_device: deviceId,
    })
  }
  revisions(noteId: string) {
    return this.rpc<Revision[]>('list_revisions', { p_note: noteId })
  }

  createGroup(name: string) {
    return this.rpc<string>('create_group', { p_name: name })
  }
  renameGroup(spaceId: string, name: string) {
    return this.rpc<void>('rename_group', { p_space: spaceId, p_name: name })
  }
  deleteGroup(spaceId: string) {
    return this.rpc<void>('delete_group', { p_space: spaceId })
  }
  setMemberRole(spaceId: string, userId: string, role: 'editor' | 'viewer') {
    return this.rpc<void>('set_member_role', { p_space: spaceId, p_user: userId, p_role: role })
  }
  removeMember(spaceId: string, userId: string) {
    return this.rpc<void>('remove_member', { p_space: spaceId, p_user: userId })
  }
  setRule(spaceId: string, scope: 'folder' | 'note', target: string, userId: string | null, role: 'editor' | 'viewer' | null) {
    return this.rpc<void>('set_rule', { p_space: spaceId, p_scope: scope, p_target: target, p_user: userId, p_role: role })
  }

  async invite(spaceId: string, email: string, role: 'editor' | 'viewer', message: string): Promise<InviteResult> {
    const { data, error } = await this.db.functions.invoke<InviteResult & { error?: string }>('send-invite', {
      body: { spaceId, email, role, message },
    })
    if (!error && data && !data.error) return data
    const context = (error as { context?: Response } | null)?.context
    const detail = data?.error ?? (await context?.json?.().catch(() => null))?.error
    if (detail) throw new Error(detail)
    // The email function is not deployed or not reachable. Make the link directly so the owner can share it.
    const made = await this.rpc<{ token: string }>('create_invite', { p_space: spaceId, p_email: email, p_role: role })
    return {
      link: `${location.origin}${location.pathname}?join=${made.token}`,
      emailed: false,
      problem: 'The email service did not answer.',
    }
  }
  revokeInvite(id: string) {
    return this.rpc<void>('revoke_invite', { p_invite: id })
  }
  peekInvite(token: string) {
    return this.rpc<InvitePeek | null>('peek_invite', { p_token: token })
  }
  acceptInvite(token: string) {
    return this.rpc<string>('accept_invite', { p_token: token })
  }

  async transcribe(audio: Blob, lang: string, before = '') {
    const form = new FormData()
    form.append('file', audio, `speech.${audio.type.includes('mp4') ? 'mp4' : audio.type.includes('ogg') ? 'ogg' : 'webm'}`)
    form.append('language', lang.split('-')[0])
    if (before) form.append('prompt', before)
    const { data, error } = await this.db.functions.invoke<{ text?: string }>('transcribe', { body: form, timeout: 25_000 })
    if (error) {
      // The function explains a refusal in the reply's body.
      const reply = error.context instanceof Response ? await error.context.json().catch(() => null) : null
      if (reply?.code === 'daily_limit') {
        const reset = new Date()
        reset.setUTCHours(24, 0, 0, 0)
        const time = reset.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        throw new LimitReached(`You have used all your Whisper requests for today. You get new ones at ${time}.`)
      }
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'the transcription service did not answer')
    }
    if (typeof data?.text !== 'string') throw new Error('the transcription service did not answer')
    return data.text
  }
}
