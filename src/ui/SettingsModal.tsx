import { ExternalLink, FolderSync, LogOut, Monitor, Smartphone, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  cloud, DEVICE_TAG, deviceId, linkFolder, message, MOCK, openFolder, openModal, renameDevice, saveSettings, signOut, syncNow, toast, unlinkFolder,
  useApp, vault,
} from '../app'
import { DEMO_ACCOUNTS, type MockCloud, type MockMail } from '../cloud/mock'
import { DEFAULT_WEIGHTS, type Weights } from '../core/ranking'
import { folderAccessAvailable } from '../storage/folder'
import { ENGINES, resolveEngine } from '../voice/useVoice'
import { ago, Avatar, Button, cx, IconButton, inputClass, Modal, Section, Select, Toggle } from './kit'

const LANGS = [
  'en-US', 'en-GB', 'en-IN', 'es-ES', 'es-MX', 'fr-FR', 'de-DE', 'it-IT', 'pt-BR', 'pt-PT', 'nl-NL', 'pl-PL', 'sv-SE', 'tr-TR', 'uk-UA', 'ru-RU', 'ar-EG',
  'hi-IN', 'ta-IN', 'te-IN', 'bn-IN', 'mr-IN', 'id-ID', 'vi-VN', 'th-TH', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW',
]
const langName = (code: string) => {
  try {
    return new Intl.DisplayNames([navigator.language], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const { user, devices, sync, settings, folder } = useApp()
  const [name, setName] = useState(settings.deviceName)
  const langs = [...new Set([settings.lang, ...LANGS])]
  const current = resolveEngine(settings.engine, !!user)

  return (
    <Modal title="Settings" onClose={onClose}>
      <Section title="Account">
        {user ? (
          <div className="flex items-center gap-3">
            <Avatar name={user.name} src={user.avatar} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{user.name}</span>
              <span className="block truncate text-sm text-soft">{user.email}</span>
            </span>
            <Button onClick={() => openModal({ kind: 'signout' })}>
              <LogOut size={15} /> Sign out
            </Button>
          </div>
        ) : (
          <>
            <p className="mb-3 text-soft">Your notes are only on this device. Sign in to sync them and to share groups.</p>
            <Button kind="primary" onClick={() => openModal({ kind: 'signin' })}>
              Sign in with Google
            </Button>
          </>
        )}
      </Section>

      {user && (
        <Section title="Sync and devices">
          <Toggle
            label="Sync automatically"
            hint="When off, changes stay here until you sync by hand."
            checked={settings.autoSync}
            onChange={(autoSync) => saveSettings({ autoSync })}
          />
          <div className="flex items-center justify-between gap-3 py-2">
            <span className={cx('text-sm', sync.status === 'error' ? 'text-red' : 'text-soft')}>
              {sync.status === 'error' ? `Last try failed: ${sync.error}` : sync.at ? `Last synced ${ago(sync.at)}` : 'Not synced yet'}
            </span>
            <Button onClick={() => void syncNow()} disabled={sync.status === 'syncing'}>
              Sync now
            </Button>
          </div>
          <ul className="mt-2 border-t border-line pt-2">
            {devices.map((d) => {
              const here = d.id === deviceId()
              return (
                <li key={d.id} className="flex min-h-12 items-center gap-3 py-1">
                  {/iOS|Android/.test(d.platform) ? <Smartphone size={18} className="text-soft" /> : <Monitor size={18} className="text-soft" />}
                  <span className="min-w-0 flex-1">
                    {here ? (
                      <input
                        aria-label="Name of this device"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        onBlur={() => renameDevice(name)}
                        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                        className="w-full rounded bg-transparent font-semibold focus:outline-none"
                      />
                    ) : (
                      <span className="block truncate font-semibold">{d.name}</span>
                    )}
                    <span className="block truncate text-sm text-soft">
                      {d.platform}, {here ? 'this device' : ago(d.lastSeenAt)}
                    </span>
                  </span>
                  {!here && (
                    <IconButton
                      label={`Sign out ${d.name}`}
                      onClick={() =>
                        void cloud.revokeDevice(d.id).then(
                          () => {
                            toast(`${d.name} will sign out the next time it connects.`)
                            void syncNow()
                          },
                          (e) => toast(message(e)),
                        )
                      }
                    >
                      <X size={16} />
                    </IconButton>
                  )}
                </li>
              )
            })}
          </ul>
        </Section>
      )}

      <Section title="Folder on this computer">
        {folder.status === 'none' ? (
          folderAccessAvailable() ? (
            <>
              <p className="mb-3 text-soft">
                Keep every note as a .md file in a folder you choose. Changes go both ways, so an existing Obsidian vault works too. The notes
                already here are added to that folder.
              </p>
              <Button onClick={() => void linkFolder()}>
                <FolderSync size={16} /> Choose a folder
              </Button>
            </>
          ) : (
            <p className="text-soft">
              This browser cannot open folders, so notes are kept in its own storage. Use Chrome or Edge on a computer to link a folder.
            </p>
          )
        ) : (
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{folder.name}</span>
              <span className={cx('block text-sm', folder.status === 'linked' ? 'text-soft' : 'text-red')}>
                {folder.status === 'linked'
                  ? 'Up to date'
                  : folder.status === 'needs-permission'
                    ? 'The browser needs your permission again'
                    : folder.error}
              </span>
            </span>
            {folder.status !== 'linked' && <Button onClick={() => void openFolder(true)}>Reconnect</Button>}
            <Button onClick={() => void unlinkFolder()}>Unlink</Button>
          </div>
        )}
      </Section>

      <Section title="Voice">
        <label className="flex min-h-11 items-center justify-between gap-3">
          <span>Engine</span>
          <Select value={current} onChange={(e) => saveSettings({ engine: e.target.value as 'demo' })}>
            {ENGINES.map((e) => (
              <option key={e.id} value={e.id} disabled={!e.available()}>
                {e.label}
              </option>
            ))}
          </Select>
        </label>
        {ENGINES.filter((e) => !e.available()).map((e) => (
          <p key={e.id} className="text-sm text-soft">
            {e.label}: {e.why}
          </p>
        ))}
        {current === 'webspeech' && (
          <p className="text-sm text-soft">The browser does the transcription. Chrome and Edge send the audio to their own speech service.</p>
        )}
        <label className="flex min-h-11 items-center justify-between gap-3">
          <span>Language</span>
          <Select className="max-w-56" value={settings.lang} onChange={(e) => saveSettings({ lang: e.target.value })}>
            {langs.map((l) => (
              <option key={l} value={l}>
                {langName(l)}
              </option>
            ))}
          </Select>
        </label>
        <Toggle
          label="Start the next block when I pause"
          hint="After a title or header comes a paragraph, and each pause in a list starts a new bullet."
          checked={settings.autoContinue}
          onChange={(autoContinue) => saveSettings({ autoContinue })}
        />
      </Section>

      <Section title="@ suggestions">
        <p className="mb-2 text-sm text-soft">How much each signal counts when notes are ranked.</p>
        {(
          [
            ['recency', 'Recency', 'Opened or changed lately'],
            ['frequency', 'Frequency', 'Opened, edited and linked often'],
            ['context', 'Context', 'Matches what you are writing'],
          ] as [keyof Weights, string, string][]
        ).map(([k, label, hint]) => (
          <label key={k} className="grid min-h-12 grid-cols-[1fr_8rem_2.5rem] items-center gap-3">
            <span>
              {label}
              <span className="block text-sm text-soft">{hint}</span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.weights[k]}
              onChange={(e) => saveSettings({ weights: { ...settings.weights, [k]: Number(e.target.value) } })}
              className="accent-(--blue-fill)"
            />
            <span className="text-right font-mono text-sm tabular-nums">{settings.weights[k].toFixed(2)}</span>
          </label>
        ))}
        <Toggle label="Show scores in the list" checked={settings.showScores} onChange={(showScores) => saveSettings({ showScores })} />
        <Button kind="quiet" className="-ml-3" onClick={() => saveSettings({ weights: DEFAULT_WEIGHTS })}>
          Reset weights
        </Button>
      </Section>

      <Section title="Appearance">
        <label className="flex min-h-11 items-center justify-between gap-3">
          <span>Theme</span>
          <Select value={settings.theme} onChange={(e) => saveSettings({ theme: e.target.value as 'system' })}>
            <option value="system">Same as the system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </Select>
        </label>
      </Section>

      {MOCK && <MockSection />}
    </Modal>
  )
}

/** Mock mode only: stand-ins for a second device and for the invitees' inboxes. */
function MockSection() {
  const user = useApp((s) => s.user)
  return (
    <Section title="Mock mode">
      <p className="mb-3 text-soft">
        No cloud keys are set, so the “server” lives in this browser. Open a second device in another tab and sign in as the same person to watch
        sync, or as someone else to try sharing.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => window.open(`?device=${DEVICE_TAG === 'phone' ? 'pc' : 'phone'}`, '_blank')}>
          <ExternalLink size={15} /> Open a second device
        </Button>
        {user && <Button onClick={() => openModal({ kind: 'outbox' })}>Invitation emails</Button>}
      </div>
    </Section>
  )
}

export function OutboxModal({ onClose }: { onClose: () => void }) {
  const [mail, setMail] = useState<MockMail[]>()
  useEffect(() => void (cloud as unknown as MockCloud).outbox().then(setMail), [])
  return (
    <Modal title="Invitation emails (mock)" onClose={onClose}>
      {mail && !mail.length && <p className="text-soft">No invitations sent yet. Create a group and invite someone.</p>}
      <ul className="space-y-3">
        {mail?.map((m) => {
          const open = new URL(m.link)
          open.searchParams.set('device', m.to.split('@')[0])
          return (
            <li key={m.id} className="rounded-lg border border-line p-3">
              <p className="text-sm text-soft">
                To {m.to}, {ago(m.sentAt)}
              </p>
              <p className="font-semibold">{m.subject}</p>
              {m.body && <p className="mt-1 whitespace-pre-wrap">{m.body}</p>}
              <a href={open.href} target="_blank" className="mt-2 inline-flex min-h-9 items-center gap-1.5 font-semibold text-blue">
                <ExternalLink size={15} /> Open the join link as {m.to.split('@')[0]}
              </a>
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}

export function SignInModal({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (as?: string) => {
    setBusy(true)
    try {
      await cloud.signIn(as)
      if (MOCK) onClose()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <Modal title="Sign in" onClose={onClose}>
      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-red-wash px-3 py-2">
          {error}
        </p>
      )}
      <p className="mb-4 text-soft">Your notes sync to your other devices and you can share groups. Notes already here come with you.</p>
      {MOCK ? (
        <>
          <p className="mb-2 font-semibold">Pretend to be</p>
          <ul className="mb-4 space-y-1">
            {DEMO_ACCOUNTS.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void go(a.email)}
                  className="flex min-h-13 w-full items-center gap-3 rounded-lg border border-line px-3 text-left hover:bg-sunk"
                >
                  <Avatar name={a.name} size={32} />
                  <span>
                    <span className="block font-semibold">{a.name}</span>
                    <span className="block text-sm text-soft">{a.email}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (/^\S+@\S+\.\S+$/.test(email.trim())) void go(email)
            }}
          >
            <input type="email" aria-label="Another email" className={inputClass} placeholder="Or any email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button type="submit" disabled={busy}>
              Use it
            </Button>
          </form>
          <p className="mt-4 text-sm text-soft">This is mock mode, so nothing leaves the browser. With cloud keys set, this is Google sign-in.</p>
        </>
      ) : (
        <Button kind="primary" disabled={busy} onClick={() => void go()} className="w-full">
          Continue with Google
        </Button>
      )}
      <p className="mt-4 text-sm">
        <a href="/privacy.html" target="_blank" rel="noopener" className="text-blue underline">
          Privacy policy
        </a>
      </p>
    </Modal>
  )
}

export function SignOutModal({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const waiting = vault.dirty().length
  const go = async (erase: boolean) => {
    setBusy(true)
    await signOut(erase)
    onClose()
  }
  return (
    <Modal
      title="Sign out"
      onClose={onClose}
      footer={
        <>
          <Button className="text-red" disabled={busy} onClick={() => void go(true)}>
            Sign out and remove notes
          </Button>
          <Button kind="primary" disabled={busy} onClick={() => void go(false)}>
            Keep notes here
          </Button>
        </>
      }
    >
      <p>You can keep a copy of your notes on this device, or remove them if other people use it.</p>
      {waiting > 0 && (
        <p className="mt-3 rounded-lg bg-red-wash px-3 py-2">
          {waiting === 1 ? 'One note has' : `${waiting} notes have`} changes that are not synced yet. Removing notes would lose them.
        </p>
      )}
    </Modal>
  )
}
