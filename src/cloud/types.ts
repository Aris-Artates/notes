import type { Contact, Device, RemoteNote, Revision, Space, User } from '../core/types'

/** This person's daily transcription requests are used up, so trying again now is pointless. */
export class LimitReached extends Error {}

export interface Hello {
  /** This device was removed from the account on another device. */
  revoked: boolean
  spaces: Space[]
  devices: Device[]
  contacts: Contact[]
}

export interface PushResult {
  status: 'ok' | 'stale' | 'denied'
  note: RemoteNote | null
}

export interface InvitePeek {
  groupName: string
  inviterName: string
  email: string
  role: 'editor' | 'viewer'
  status: 'open' | 'used' | 'expired'
}

export interface InviteResult {
  link: string
  emailed: boolean
  /** Why the email did not go out. The link still works. */
  problem?: string
}

export interface Outgoing extends Omit<RemoteNote, 'rev' | 'deviceId'> {
  baseRev: number
}

/** Everything the app needs from a server. MockCloud and SupabaseCloud pass the same contract test. */
export interface Cloud {
  readonly kind: 'mock' | 'supabase'
  user(): Promise<User | null>
  onUser(fn: (user: User | null) => void): () => void
  /** Mock mode takes an email to sign in as. The real one redirects to Google. */
  signIn(email?: string): Promise<void>
  signOut(): Promise<void>

  hello(device: { id: string; name: string; platform: string }): Promise<Hello>
  revokeDevice(id: string): Promise<void>
  /** Calls back when something changed on the server. */
  subscribe(fn: () => void): () => void

  pull(spaceId: string, since: number, limit: number): Promise<RemoteNote[]>
  push(note: Outgoing, deviceId: string): Promise<PushResult>
  revisions(noteId: string): Promise<Revision[]>

  createGroup(name: string): Promise<string>
  renameGroup(spaceId: string, name: string): Promise<void>
  deleteGroup(spaceId: string): Promise<void>
  setMemberRole(spaceId: string, userId: string, role: 'editor' | 'viewer'): Promise<void>
  removeMember(spaceId: string, userId: string): Promise<void>
  setRule(spaceId: string, scope: 'folder' | 'note', target: string, userId: string | null, role: 'editor' | 'viewer' | null): Promise<void>

  invite(spaceId: string, email: string, role: 'editor' | 'viewer', message: string): Promise<InviteResult>
  revokeInvite(id: string): Promise<void>
  peekInvite(token: string): Promise<InvitePeek | null>
  acceptInvite(token: string): Promise<string>

  /** Speech to text on a server. `before` is what was just said, which helps with names and spelling. Absent when no endpoint is set up. */
  transcribe?(audio: Blob, lang: string, before?: string): Promise<string>
}
