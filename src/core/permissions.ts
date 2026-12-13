import { dirname } from './markdown'
import type { AccessRule, Role, Space } from './types'

/**
 * A member's role for one note. The closest rule wins: a note rule beats a folder rule, a deeper folder beats a
 * shallower one, and a rule naming the person beats one for everyone. Owners are never narrowed.
 * `effective_role` in the SQL migration must give the same answers; tests/cloud-contract.test.ts runs both.
 */
export function effectiveRole(base: Role, rules: AccessRule[], userId: string, path: string, noteId?: string): Role {
  if (base === 'owner') return 'owner'
  const folder = `${dirname(path)}/`
  let best: { weight: number; role: Role } | undefined
  for (const rule of rules) {
    if (rule.userId !== null && rule.userId !== userId) continue
    const hit = rule.scope === 'note' ? rule.target === noteId : folder.startsWith(`${rule.target}/`)
    if (!hit) continue
    const weight = (rule.scope === 'note' ? 1_000_000 : rule.target.length * 2) + (rule.userId ? 1 : 0)
    if (!best || weight > best.weight) best = { weight, role: rule.role }
  }
  return best?.role ?? base
}

export function canEdit(space: Space | undefined, userId: string | undefined, path: string, noteId?: string): boolean {
  if (!space || space.kind === 'personal') return true
  if (!userId) return false
  return effectiveRole(space.role, space.rules, userId, path, noteId) !== 'viewer'
}
