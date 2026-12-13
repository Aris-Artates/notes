/** Shared controls. Dialogs and sheets use the native <dialog>, which traps focus and closes on Escape. */
import { X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')

const phoneQuery = matchMedia('(max-width: 767px)')
export const usePhone = () =>
  useSyncExternalStore(
    (fn) => {
      phoneQuery.addEventListener('change', fn)
      return () => phoneQuery.removeEventListener('change', fn)
    },
    () => phoneQuery.matches,
  )

const KINDS = {
  primary: 'bg-blue-fill text-white hover:brightness-110',
  plain: 'border border-line bg-sheet hover:bg-sunk',
  quiet: 'hover:bg-sunk',
  danger: 'bg-red-fill text-white hover:brightness-110',
}
export function Button({ kind = 'plain', className, ...rest }: ComponentProps<'button'> & { kind?: keyof typeof KINDS }) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3.5 font-semibold transition-colors disabled:opacity-45 pointer-coarse:min-h-11',
        KINDS[kind],
        className,
      )}
    />
  )
}

export function IconButton({ label, className, pressed, ...rest }: ComponentProps<'button'> & { label: string; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      {...rest}
      className={cx(
        'inline-grid size-8 shrink-0 place-items-center rounded-lg text-soft transition-colors hover:bg-sunk hover:text-ink disabled:opacity-40 pointer-coarse:size-11',
        pressed && 'bg-sunk text-ink',
        className,
      )}
    />
  )
}

export const inputClass =
  'w-full min-h-9 rounded-lg border border-line bg-sheet px-3 py-1.5 placeholder:text-soft focus:border-blue focus:outline-none pointer-coarse:min-h-11'

export function Select(props: ComponentProps<'select'>) {
  return <select {...props} className={cx('min-h-9 rounded-lg border border-line bg-sheet px-2 pointer-coarse:min-h-11', props.className)} />
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-1.5">
      <span>
        {label}
        {hint && <span className="block text-sm text-soft">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className="mt-0.5 h-6 w-10 shrink-0 rounded-full bg-soft/40 p-0.5 transition-colors after:block after:size-5 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-blue-fill peer-checked:after:translate-x-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue"
      />
    </label>
  )
}

/** A centred dialog on a computer, a draggable bottom sheet on a phone. */
export function Modal({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const drag = useRef<{ y: number; t: number } | null>(null)
  const [offset, setOffset] = useState(0)
  const phone = usePhone()
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
    // React's autoFocus runs before the dialog is open, when nothing in it can take focus. So focus here instead.
    ;(d.querySelector<HTMLElement>('[data-autofocus]') ?? d).focus()
    return () => d.close()
  }, [])

  const pull = phone
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if ((e.target as HTMLElement).closest('button')) return
          drag.current = { y: e.clientY, t: e.timeStamp }
          e.currentTarget.setPointerCapture(e.pointerId)
        },
        onPointerMove: (e: React.PointerEvent) => drag.current && setOffset(Math.max(0, e.clientY - drag.current.y)),
        onPointerUp: (e: React.PointerEvent) => {
          if (!drag.current) return
          const speed = offset / Math.max(1, e.timeStamp - drag.current.t)
          drag.current = null
          if (offset > 120 || (offset > 30 && speed > 0.5)) onClose()
          else setOffset(0)
        },
        onPointerCancel: () => {
          drag.current = null
          setOffset(0)
        },
      }
    : {}

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
      style={offset ? { transform: `translateY(${offset}px)` } : undefined}
      className={cx(
        'sheet-in flex-col overflow-hidden bg-sheet p-0 text-ink shadow-float outline-none open:flex',
        'max-md:mt-auto max-md:mb-0 max-md:max-h-[92dvh] max-md:w-full max-md:rounded-t-2xl',
        'md:m-auto md:max-h-[86dvh] md:rounded-2xl',
        wide ? 'md:w-[760px]' : 'md:w-[480px]',
      )}
    >
      <header {...pull} className="relative flex shrink-0 touch-none items-center justify-between gap-2 px-5 pt-5 pb-3 md:touch-auto">
        <span aria-hidden className="absolute top-2 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-line md:hidden" />
        <h2 className="text-lg font-bold text-balance">{title}</h2>
        <IconButton label="Close" onClick={onClose} className="-mr-2">
          <X size={18} />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">{children}</div>
      {footer && <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</footer>}
    </dialog>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line py-5 first:border-0 first:pt-0 last:pb-0">
      <h3 className="mb-2 font-bold">{title}</h3>
      {children}
    </section>
  )
}

export interface MenuItem {
  label: string
  icon?: ReactNode
  danger?: boolean
  run: () => void
}
export function Menu({ at, items, onClose }: { at: { x: number; y: number }; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current!
    const { width, height } = el.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(at.x, innerWidth - width - 8))}px`
    el.style.top = `${Math.max(8, Math.min(at.y, innerHeight - height - 8))}px`
    el.querySelector('button')?.focus()
    const away = (e: PointerEvent) => !el.contains(e.target as Node) && onClose()
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [at, onClose])
  return (
    <div
      ref={ref}
      role="menu"
      onKeyDown={(e) => {
        const all = [...ref.current!.querySelectorAll('button')]
        const i = all.indexOf(document.activeElement as HTMLButtonElement)
        if (e.key === 'Escape') onClose()
        else if (e.key === 'ArrowDown') all[(i + 1) % all.length].focus()
        else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length].focus()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
      className="fixed z-50 min-w-48 rounded-xl border border-line bg-sheet p-1 shadow-float"
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            item.run()
          }}
          className={cx(
            'flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left hover:bg-sunk focus:bg-sunk focus:outline-none pointer-coarse:min-h-11',
            item.danger && 'text-red',
          )}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>
  )
}

export function Avatar({ name, src, size = 28 }: { name: string; src?: string; size?: number }) {
  if (src) return <img src={src} alt="" referrerPolicy="no-referrer" width={size} height={size} className="shrink-0 rounded-full" />
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      className="inline-grid shrink-0 place-items-center rounded-full bg-blue-wash font-bold text-blue"
    >
      {name
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join('')}
    </span>
  )
}

export function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 45) return 'just now'
  const f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (s < 3600) return f.format(-Math.round(s / 60), 'minute')
  if (s < 86400) return f.format(-Math.round(s / 3600), 'hour')
  if (s < 86400 * 14) return f.format(-Math.round(s / 86400), 'day')
  return new Date(t).toLocaleDateString()
}
