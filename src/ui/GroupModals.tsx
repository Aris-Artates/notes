import { Check, Copy, LogOut, UserPlus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cloud, local, message, openModal, selectSpace, syncNow, toast, useApp, vault } from '../app'
import type { InvitePeek, InviteResult } from '../cloud/types'
import { basename } from '../core/markdown'
import type { AccessRule, Contact, Role } from '../core/types'
import { ago, Avatar, Button, cx, IconButton, inputClass, Modal, Section, Select } from './kit'

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/
const ROLE: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' }

/** Runs a server change, refreshes, and reports a failure next to the control instead of losing it. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      await syncNow()
      return true
    } catch (e) {
      setError(navigator.onLine ? message(e) : 'You are offline. Group changes need a connection.')
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

const Problem = ({ text }: { text: string }) =>
  text ? (
    <p role="alert" className="mb-3 rounded-lg bg-red-wash px-3 py-2">
      {text}
    </p>
  ) : null

export function NewGroupModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const { busy, error, run } = useAction()
  const go = async () => {
    let id = ''
    if (!name.trim() || !(await run(async () => void (id = await cloud.createGroup(name))))) return
    selectSpace(id)
    openModal({ kind: 'invite', spaceId: id })
  }
  return (
    <Modal
      title="New group"
      onClose={onClose}
      footer={
        <Button kind="primary" disabled={busy || !name.trim()} onClick={() => void go()}>
          Create group
        </Button>
      }
    >
      <Problem text={error} />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void go()
        }}
      >
        <label className="block">
          <span className="mb-1 block font-semibold">Name</span>
          <input data-autofocus maxLength={80} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Design studio" />
          <span className="mt-1 block text-sm text-soft">
            A group has its own notes and folders. Your personal notes stay private.
          </span>
        </label>
      </form>
    </Modal>
  )
}

export function InviteModal({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const space = useApp((s) => s.spaces.find((x) => x.id === spaceId))
  const contacts = useApp((s) => s.contacts)
  const [people, setPeople] = useState<string[]>([])
  const [text, setText] = useState('')
  const [role, setRole] = useState<'editor' | 'viewer'>('editor')
  const [note, setNote] = useState('')
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState<{ email: string; result?: InviteResult; error?: string }[]>()
  const field = useRef<HTMLInputElement>(null)

  const members = new Set(space?.members.map((m) => m.email))
  const typed = text.trim().toLowerCase()
  const mention = typed.startsWith('@')
  const query = mention ? typed.slice(1) : typed
  const options = typed
    ? contacts.filter(
        (c) => !members.has(c.email) && !people.includes(c.email) && `${c.name} ${c.email}`.toLowerCase().includes(query),
      )
    : []
  const already = mention && query && contacts.find((c) => (members.has(c.email) || people.includes(c.email)) && `${c.name} ${c.email}`.toLowerCase().includes(query))
  useEffect(() => setActive(0), [text])
  if (!space) return null

  const add = (raw: string) => {
    const found = raw.toLowerCase().split(/[\s,;]+/).filter(Boolean)
    const bad = found.find((e) => !EMAIL.test(e))
    if (bad) {
      setError(`“${bad}” is not a full email address.`)
      return undefined
    }
    const next = [...new Set([...people, ...found.filter((e) => !members.has(e))])]
    setPeople(next)
    setText('')
    setError(found.some((e) => members.has(e)) ? 'That person is already in this group.' : '')
    field.current?.focus()
    return next
  }
  const choose = (c: Contact) => add(c.email)

  const send = async () => {
    const all = typed ? add(typed) : people
    if (!all?.length) return
    setBusy(true)
    const out: NonNullable<typeof sent> = []
    for (const email of all) {
      try {
        out.push({ email, result: await cloud.invite(spaceId, email, role, note) })
      } catch (e) {
        out.push({ email, error: navigator.onLine ? message(e) : 'You are offline.' })
      }
    }
    setSent(out)
    setBusy(false)
    void syncNow()
  }

  if (sent) {
    return (
      <Modal
        title="Invitations"
        onClose={onClose}
        footer={
          <>
            {cloud.kind === 'mock' && <Button onClick={() => openModal({ kind: 'outbox' })}>See the emails</Button>}
            <Button kind="primary" onClick={onClose}>
              Done
            </Button>
          </>
        }
      >
        <ul className="space-y-3">
          {sent.map((s) => (
            <li key={s.email} className="flex items-center gap-3">
              <span className={cx('grid size-7 shrink-0 place-items-center rounded-full', s.result ? 'bg-blue-wash text-blue' : 'bg-red-wash text-red')}>
                {s.result ? <Check size={15} /> : <X size={15} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{s.email}</span>
                <span className="block text-sm text-soft">
                  {s.error ?? (s.result!.emailed ? 'Invitation emailed' : `${s.result!.problem} Send them the link yourself.`)}
                </span>
              </span>
              {s.result && <CopyLink link={s.result.link} />}
            </li>
          ))}
        </ul>
      </Modal>
    )
  }

  return (
    <Modal
      title={`Invite to ${space.name}`}
      onClose={onClose}
      footer={
        <Button kind="primary" disabled={busy || (!people.length && !EMAIL.test(typed))} onClick={() => void send()}>
          {busy ? 'Sending…' : people.length > 1 ? `Send ${people.length} invitations` : 'Send invitation'}
        </Button>
      }
    >
      <Problem text={error} />
      <div className="space-y-4">
        <div>
          <label htmlFor="invitees" className="mb-1 block font-semibold">
            People
          </label>
          <div
            className="relative flex flex-wrap items-center gap-1.5 rounded-lg border border-line p-1.5 focus-within:border-blue"
            onClick={() => field.current?.focus()}
          >
            {people.map((p) => (
              <span key={p} className="flex items-center gap-1 rounded-md bg-blue-wash py-0.5 pr-0.5 pl-2 text-blue">
                {p}
                <button
                  type="button"
                  aria-label={`Remove ${p}`}
                  onClick={() => setPeople(people.filter((x) => x !== p))}
                  className="grid size-6 place-items-center rounded pointer-coarse:size-9"
                >
                  <X size={13} />
                </button>
              </span>
            ))}
            <input
              id="invitees"
              ref={field}
              data-autofocus
              type="text"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              value={text}
              // Splits here rather than on key presses, because phone keyboards do not report which key was pressed.
              onChange={(e) => {
                const parts = e.target.value.split(/[\s,;]+/)
                const rest = parts.pop()!
                const whole = parts.filter(Boolean)
                if (!whole.length || !whole.every((p) => EMAIL.test(p))) return setText(e.target.value)
                add(whole.join(' '))
                setText(rest)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && options.length) setActive((a) => (a + 1) % options.length)
                else if (e.key === 'ArrowUp' && options.length) setActive((a) => (a - 1 + options.length) % options.length)
                else if (e.key === 'Enter' || (e.key === 'Tab' && typed)) {
                  if (options.length && !EMAIL.test(typed)) choose(options[active])
                  else if (typed) add(typed)
                  else if (people.length) void send()
                } else if (e.key === 'Backspace' && !text) return setPeople(people.slice(0, -1))
                else return
                e.preventDefault()
              }}
              placeholder={people.length ? '' : 'Email address, or @ for people you know'}
              className="min-h-8 min-w-40 flex-1 bg-transparent px-1.5 placeholder:text-soft focus:outline-none"
            />
          </div>
          {(options.length > 0 || mention) && (
            <ul role="listbox" aria-label="People you know" className="mt-1 max-h-52 overflow-y-auto rounded-lg border border-line p-1">
              {options.map((c, i) => (
                <li key={c.email}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    onPointerMove={() => setActive(i)}
                    onClick={() => choose(c)}
                    className={cx('flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-left', i === active && 'bg-blue-wash')}
                  >
                    <Avatar name={c.name} src={c.avatar} />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{c.name}</span>
                      <span className="block truncate text-sm text-soft">{c.email}</span>
                    </span>
                  </button>
                </li>
              ))}
              {!options.length && (
                <li className="px-2 py-2 text-sm text-soft">
                  {already
                    ? `${already.name} is already ${members.has(already.email) ? 'in this group' : 'on the list'}.`
                    : 'No match. People you have invited or share a group with appear here. For anyone else, type their email address.'}
                </li>
              )}
            </ul>
          )}
        </div>
        <label className="flex items-center justify-between gap-3">
          <span className="font-semibold">They can</span>
          <Select value={role} onChange={(e) => setRole(e.target.value as 'editor')}>
            <option value="editor">View and edit</option>
            <option value="viewer">Only view</option>
          </Select>
        </label>
        <label className="block">
          <span className="mb-1 block font-semibold">Message (optional)</span>
          <textarea rows={3} maxLength={1000} className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="text-sm text-soft">
          Each person gets a link that works once, for 14 days, and only with the Google account it was sent to.
        </p>
      </div>
    </Modal>
  )
}

function CopyLink({ link }: { link: string }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      onClick={() =>
        navigator.clipboard.writeText(link).then(
          () => setDone(true),
          () => prompt('Copy this link:', link),
        )
      }
    >
      {done ? <Check size={15} /> : <Copy size={15} />} {done ? 'Copied' : 'Copy link'}
    </Button>
  )
}

export function GroupModal({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const space = useApp((s) => s.spaces.find((x) => x.id === spaceId))
  const user = useApp((s) => s.user)
  const { busy, error, run } = useAction()
  const [name, setName] = useState(space?.name ?? '')
  const [sure, setSure] = useState(false)
  if (!space) return null
  const owner = space.role === 'owner'
  const leave = async () => {
    const ok = await run(() => (owner ? cloud.deleteGroup(spaceId) : cloud.removeMember(spaceId, user!.id)))
    if (!ok) return
    toast(owner ? `${space.name} was deleted.` : `You left ${space.name}.`)
    onClose()
  }
  return (
    <Modal title={space.name} onClose={onClose}>
      <Problem text={error} />
      <Section title="Members">
        <ul>
          {space.members.map((m) => (
            <li key={m.userId} className="flex min-h-12 items-center gap-3 py-1">
              <Avatar name={m.name} src={m.avatar} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">
                  {m.name}
                  {m.userId === user?.id && ' (you)'}
                </span>
                <span className="block truncate text-sm text-soft">{m.email}</span>
              </span>
              {owner && m.role !== 'owner' ? (
                <>
                  <Select
                    aria-label={`What ${m.name} can do`}
                    value={m.role}
                    disabled={busy}
                    onChange={(e) => void run(() => cloud.setMemberRole(spaceId, m.userId, e.target.value as 'editor'))}
                  >
                    <option value="editor">Can edit</option>
                    <option value="viewer">Can view</option>
                  </Select>
                  <IconButton label={`Remove ${m.name}`} disabled={busy} onClick={() => void run(() => cloud.removeMember(spaceId, m.userId))}>
                    <X size={16} />
                  </IconButton>
                </>
              ) : (
                <span className="text-sm text-soft">{ROLE[m.role]}</span>
              )}
            </li>
          ))}
        </ul>
        {owner && (
          <Button className="mt-2" onClick={() => openModal({ kind: 'invite', spaceId })}>
            <UserPlus size={16} /> Invite people
          </Button>
        )}
      </Section>

      {owner && space.invites.length > 0 && (
        <Section title="Waiting to join">
          <ul>
            {space.invites.map((i) => (
              <li key={i.id} className="flex min-h-11 items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{i.email}</span>
                  <span className="block text-sm text-soft">
                    {ROLE[i.role]}, invited {ago(i.createdAt)}
                  </span>
                </span>
                <Button kind="quiet" disabled={busy} onClick={() => void run(() => cloud.revokeInvite(i.id))}>
                  Withdraw
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Folder and note access">
        {space.rules.length ? (
          <ul className="space-y-1">
            {space.rules.map((r) => (
              <RuleRow key={r.id} rule={r} spaceId={spaceId} owner={owner} busy={busy} onRemove={() => run(() => cloud.setRule(spaceId, r.scope, r.target, r.userId, null))} />
            ))}
          </ul>
        ) : (
          <p className="text-soft">
            Everyone has the same access everywhere.{owner && ' To change it for one folder or note, choose “Who can edit” in its menu.'}
          </p>
        )}
      </Section>

      {owner && (
        <Section title="Group name">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) void run(() => cloud.renameGroup(spaceId, name))
            }}
          >
            <input aria-label="Group name" maxLength={80} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" disabled={busy || !name.trim() || name.trim() === space.name}>
              Rename
            </Button>
          </form>
        </Section>
      )}

      <Section title={owner ? 'Delete group' : 'Leave group'}>
        {sure ? (
          <>
            <p className="mb-3">
              {owner
                ? `This deletes ${space.name} and all its notes for every member. It cannot be undone.`
                : 'Its notes are removed from your devices. You need a new invitation to come back.'}
            </p>
            <div className="flex gap-2">
              <Button kind="danger" disabled={busy} onClick={() => void leave()}>
                {owner ? 'Delete group for everyone' : 'Leave group'}
              </Button>
              <Button onClick={() => setSure(false)}>Cancel</Button>
            </div>
          </>
        ) : (
          <Button onClick={() => setSure(true)} className="text-red">
            <LogOut size={16} /> {owner ? 'Delete group…' : 'Leave group…'}
          </Button>
        )}
      </Section>
    </Modal>
  )
}

function RuleRow({ rule, spaceId, owner, busy, onRemove }: { rule: AccessRule; spaceId: string; owner: boolean; busy: boolean; onRemove: () => void }) {
  const space = useApp((s) => s.spaces.find((x) => x.id === spaceId))
  const note = rule.scope === 'note' ? vault.get(rule.target) : undefined
  const what = rule.scope === 'folder' ? `${rule.target}/` : note ? basename(note.path) : 'A deleted note'
  const who = rule.userId ? (space?.members.find((m) => m.userId === rule.userId)?.name ?? 'Former member') : 'Everyone'
  return (
    <li className="flex min-h-10 items-center gap-2">
      <span className="min-w-0 flex-1 truncate">
        <b>{what}</b> <span className="text-soft">{who}</span>
      </span>
      <span className="text-sm text-soft">{ROLE[rule.role]}</span>
      {owner && (
        <IconButton label={`Remove access rule for ${what}`} disabled={busy} onClick={onRemove}>
          <X size={15} />
        </IconButton>
      )}
    </li>
  )
}

/** Access to one folder or note: a setting for everyone, and one for each member. */
export function AccessModal({ scope, target, label, onClose }: { scope: 'folder' | 'note'; target: string; label: string; onClose: () => void }) {
  const space = useApp((s) => s.spaces.find((x) => x.id === s.spaceId))
  const { busy, error, run } = useAction()
  if (!space) return null
  const roleOf = (userId: string | null) =>
    space.rules.find((r) => r.scope === scope && r.target === target && r.userId === userId)?.role ?? ''
  const save = (userId: string | null, role: string) =>
    void run(() => cloud.setRule(space.id, scope, target, userId, (role || null) as 'editor' | 'viewer' | null))
  const picker = (userId: string | null, name: string, none: string) => (
    <Select aria-label={`Access for ${name}`} disabled={busy} value={roleOf(userId)} onChange={(e) => save(userId, e.target.value)}>
      <option value="">{none}</option>
      <option value="editor">Can edit</option>
      <option value="viewer">Can view</option>
    </Select>
  )
  return (
    <Modal title={`Who can edit ${label}`} onClose={onClose}>
      <Problem text={error} />
      <div className="flex min-h-12 items-center justify-between gap-3">
        <span className="font-semibold">Everyone in {space.name}</span>
        {picker(null, 'everyone', 'Same as the group')}
      </div>
      <ul className="border-t border-line pt-1">
        {space.members
          .filter((m) => m.role !== 'owner')
          .map((m) => (
            <li key={m.userId} className="flex min-h-12 items-center gap-3">
              <Avatar name={m.name} src={m.avatar} />
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              {picker(m.userId, m.name, 'Same as everyone')}
            </li>
          ))}
      </ul>
      <p className="mt-3 text-sm text-soft">
        {scope === 'folder' ? 'This covers everything inside the folder. A setting on a note or a deeper folder comes first.' : 'This comes before any folder setting.'}{' '}
        You own the group, so you can always edit.
      </p>
    </Modal>
  )
}

export function JoinModal({ token, onClose }: { token: string; onClose: () => void }) {
  const user = useApp((s) => s.user)
  const [peek, setPeek] = useState<InvitePeek | null>()
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const tried = useRef('')
  const done = () => {
    local.set('pending-join', undefined)
    onClose()
  }
  useEffect(() => {
    cloud.peekInvite(token).then(setPeek, () => setError('The invitation could not be checked. Connect to the internet and open the link again.'))
  }, [token])

  const matches = !!user && peek?.email === user.email
  const usable = peek?.status === 'open' || (peek?.status === 'used' && matches)
  useEffect(() => {
    if (!peek || !matches || !usable || tried.current === user.id) return
    tried.current = user.id
    setWorking(true)
    void (async () => {
      try {
        const id = await cloud.acceptInvite(token)
        await syncNow()
        // A sync that was already under way may have started before we joined.
        if (!useApp.getState().spaces.some((s) => s.id === id)) await syncNow()
        selectSpace(id)
        toast(`You joined ${peek.groupName}.`)
        done()
      } catch (e) {
        setError(message(e))
        setWorking(false)
      }
    })()
  })

  const signIn = async () => {
    setWorking(true)
    try {
      if (user) await cloud.signOut()
      await cloud.signIn(peek!.email)
    } catch (e) {
      setError(message(e))
    }
    setWorking(false)
  }
  const title = peek ? `Join ${peek.groupName}` : 'Invitation'
  const text = useMemo(() => {
    if (peek === undefined) return 'Checking the invitation…'
    if (peek === null) return 'This invitation link is not valid. Check that you copied all of it.'
    if (!usable) return peek.status === 'used' ? 'This invitation has already been used.' : `This invitation has expired. Ask ${peek.inviterName} for a new one.`
    return `${peek.inviterName} invited you to ${peek.role === 'editor' ? 'view and edit' : 'view'} the notes in ${peek.groupName}.`
  }, [peek, usable])

  return (
    <Modal
      title={title}
      onClose={done}
      footer={
        usable && !matches ? (
          <Button kind="primary" disabled={working} onClick={() => void signIn()}>
            {user ? 'Switch Google account' : 'Sign in with Google'}
          </Button>
        ) : undefined
      }
    >
      <Problem text={error} />
      <p>{text}</p>
      {usable && !matches && (
        <p className="mt-2 text-soft">
          The invitation was sent to <b className="text-ink">{peek!.email}</b>.{' '}
          {user ? `You are signed in as ${user.email}.` : 'Sign in with that Google account to join.'}
        </p>
      )}
      {matches && working && <p className="mt-2 text-soft">Joining…</p>}
    </Modal>
  )
}
