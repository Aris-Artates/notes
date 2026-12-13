/** Local id of the personal space until the first sign-in maps it to a cloud id. */
export const PERSONAL = 'personal'

export type Role = 'owner' | 'editor' | 'viewer'

/** One Markdown file plus the bookkeeping sync needs. */
export interface Note {
  id: string
  spaceId: string
  /** Path inside the space, always ending in .md, e.g. "Projects/Roadmap.md" */
  path: string
  content: string
  createdAt: number
  /** Last-write-wins clock. Always moves forward for edits that have seen the previous version. */
  updatedAt: number
  deleted: boolean
  /** Server revision this copy was last in step with. 0 = never uploaded. */
  baseRev: number
  /** Has local changes the server has not acknowledged. */
  dirty: boolean
}

/** A note as the server stores it. */
export interface RemoteNote {
  id: string
  spaceId: string
  path: string
  content: string
  createdAt: number
  updatedAt: number
  deleted: boolean
  rev: number
  deviceId: string
}

export type RevisionReason = 'edit' | 'conflict' | 'delete' | 'restore' | 'external'

export interface Revision {
  id: string
  noteId: string
  path: string
  content: string
  /** When the saved version was written. */
  updatedAt: number
  savedAt: number
  reason: RevisionReason
  deviceName?: string
}

export interface Usage {
  noteId: string
  opens: number
  edits: number
  lastOpenedAt: number
}

export interface Member {
  userId: string
  email: string
  name: string
  avatar?: string
  role: Role
}

/** Narrows or widens a member's role for one folder or one note. */
export interface AccessRule {
  id: string
  scope: 'folder' | 'note'
  /** Folder path without trailing slash, or a note id. */
  target: string
  /** null applies to every non-owner. */
  userId: string | null
  role: 'editor' | 'viewer'
}

export interface Invite {
  id: string
  email: string
  role: 'editor' | 'viewer'
  createdAt: number
  expiresAt: number
}

export interface Space {
  id: string
  name: string
  kind: 'personal' | 'group'
  role: Role
  headRev: number
  members: Member[]
  rules: AccessRule[]
  invites: Invite[]
}

export interface Device {
  id: string
  name: string
  platform: string
  lastSeenAt: number
}

export interface User {
  id: string
  email: string
  name: string
  avatar?: string
}

export interface Contact {
  email: string
  name: string
  avatar?: string
}
