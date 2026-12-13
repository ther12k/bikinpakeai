import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  ChevronDown,
  LockKeyhole,
  X,
  type LucideIcon,
} from 'lucide-react'

export function AvatarImage({ name }: { name: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    const initials = name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join('')
    return (
      <span className="avatar-fallback" role="img" aria-label={name}>
        {initials || '?'}
      </span>
    )
  }
  return (
    <img src="/images/avatar.jpg" alt={name} onError={() => setFailed(true)} />
  )
}

export function SafeImage({
  src,
  alt,
  className,
}: {
  src: string
  alt: string
  className?: string
}) {
  const [failed, setFailed] = useState(false)
  // A new src gets a fresh chance; a previous failure must not stick.
  useEffect(() => setFailed(false), [src])
  if (failed) {
    // Placeholder keeps the alt available to assistive tech without ever
    // leaking raw alt text into the visual layout.
    return (
      <div
        className={`${className ?? ''} image-placeholder`}
        role={alt ? 'img' : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
      />
    )
  }
  return (
    <img src={src} alt={alt} className={className} onError={() => setFailed(true)} />
  )
}

export function BrandMark({ size = 31 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
    >
      <path
        d="M17.5 9H9a4 4 0 0 0-4 4v13h10a4 4 0 0 0 4-4V11"
        stroke="#8c6af1"
        strokeWidth="4.3"
        strokeLinejoin="round"
      />
      <path
        d="M18.5 25H27a4 4 0 0 0 4-4V8H21a4 4 0 0 0-4 4v11"
        stroke="#6945d1"
        strokeWidth="4.3"
        strokeLinejoin="round"
      />
      <path
        d="M3.2 27.2h5.5M27.5 6.8h5.3"
        stroke="#a48cff"
        strokeWidth="3.8"
        strokeLinecap="round"
      />
    </svg>
  )
}
export function Tooth({
  size = 22,
  className = '',
  variant = 'plain',
}: {
  size?: number
  className?: string
  variant?: 'plain' | 'care' | 'sparkle' | 'braces'
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      className={className}
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13.8 5.1C10.9 3.5 8.3 2.6 5.5 4.4 1.2 7.3 4.8 12.8 5.6 16.5c.6 2.6 1.4 7.4 3.4 7.4 2.3 0 1.9-8.1 4.9-8.1s2.7 8.1 5 8.1c2.1 0 2.8-4.8 3.4-7.4.9-3.7 4.4-9.2.1-12.1-2.5-1.7-5.1-1-7.9.4" />
      <path d="M10.8 4c1.7 1.1 3.4 2.4 5.1 2.6" />
      {variant === 'care' && <path d="M12 10h4m-2-2v4" />}
      {variant === 'sparkle' && (
        <path
          fill="white"
          d="m22 1 1.1 3.1L26 5.3l-2.9 1.2L22 9.6l-1.1-3.1L18 5.3l2.9-1.2z"
        />
      )}
      {variant === 'braces' && (
        <>
          <path d="M4.8 11.5c5.7 2.1 12.6 2.1 18.4 0" />
          <rect x="8" y="10.8" width="3" height="3" rx=".5" fill="white" />
          <rect x="16.5" y="10.8" width="3" height="3" rx=".5" fill="white" />
        </>
      )}
    </svg>
  )
}
export function IconButton({
  icon: Icon,
  label,
  size = 16,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon
  label: string
  size?: number
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={`icon-btn ${className}`}
      {...props}
    >
      <Icon size={size} strokeWidth={1.7} />
    </button>
  )
}
export function Modal({
  title,
  subtitle,
  children,
  onClose,
  wide = false,
}: {
  title: string
  subtitle?: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const focusable = () =>
      Array.from(
        box.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input, textarea, select, [tabindex="0"]',
        ) || [],
      )
    const timer = window.setTimeout(
      () =>
        (
          box.current?.querySelector<HTMLElement>(
            '[autofocus], input, textarea, select',
          ) || focusable()[0]
        )?.focus(),
      30,
    )
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current()
      if (event.key === 'Tab') {
        const list = focusable()
        const first = list[0]
        const last = list[list.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        }
        if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }
    }
    document.addEventListener('keydown', handle)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('keydown', handle)
      document.body.style.overflow = originalOverflow
      previous?.focus()
    }
  }, [])
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`modal ${wide ? 'modal-wide' : ''}`}
      >
        <div className="modal-heading">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton icon={X} label="Close dialog" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}
export function Dropdown({
  trigger,
  children,
  align = 'left',
  className = '',
  label,
  portal = false,
}: {
  trigger: ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right'
  className?: string
  label: string
  portal?: boolean
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  useLayoutEffect(() => {
    if (!open || !portal) return
    const place = () => {
      const anchor = ref.current?.getBoundingClientRect()
      const menu = menuRef.current?.getBoundingClientRect()
      if (!anchor || !menu) return
      setPosition({
        top:
          anchor.bottom + menu.height + 10 > innerHeight
            ? Math.max(8, anchor.top - menu.height - 7)
            : anchor.bottom + 7,
        left: Math.max(
          8,
          Math.min(
            innerWidth - menu.width - 8,
            align === 'right' ? anchor.right - menu.width : anchor.left,
          ),
        ),
      })
    }
    place()
    const focusFrame = requestAnimationFrame(() =>
      menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus(),
    )
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      cancelAnimationFrame(focusFrame)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, portal, align])
  useEffect(() => {
    if (!open) return
    const hide = (e: MouseEvent) => {
      if (
        !ref.current?.contains(e.target as Node) &&
        !menuRef.current?.contains(e.target as Node)
      )
        setOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
      }
      if (!portal || !menuRef.current?.contains(e.target as Node)) return
      const buttons = Array.from(
        menuRef.current.querySelectorAll<HTMLButtonElement>(
          'button:not([disabled])',
        ),
      )
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) %
                buttons.length
        buttons[next]?.focus()
      }
      if (
        e.key === 'Tab' &&
        ((e.shiftKey && index === 0) ||
          (!e.shiftKey && index === buttons.length - 1))
      ) {
        e.preventDefault()
        setOpen(false)
        ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
      }
    }
    document.addEventListener('mousedown', hide)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', hide)
      document.removeEventListener('keydown', esc)
    }
  }, [open, portal])
  const menu = (
    <div
      ref={menuRef}
      className={`dropdown-menu align-${align}`}
      style={
        portal
          ? {
              position: 'fixed',
              top: position.top,
              left: position.left,
              right: 'auto',
              zIndex: 90,
            }
          : undefined
      }
    >
      {children(() => setOpen(false))}
    </div>
  )
  return (
    <div ref={ref} className="dropdown">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        className={className || 'toolbar-button'}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open && (portal ? createPortal(menu, document.body) : menu)}
    </div>
  )
}
export function MenuItem({
  children,
  icon: Icon,
  selected,
  onClick,
}: {
  children: ReactNode
  icon?: LucideIcon
  selected?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className={`menu-item ${selected ? 'is-selected' : ''}`}
      onClick={onClick}
    >
      {Icon && <Icon size={15} />}
      {children}
      {selected && <Check size={14} className="push-right" />}
    </button>
  )
}
export function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: string[]
  onChange: (value: string) => void
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="select-wrap">
        <select
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
        <ChevronDown size={15} />
      </span>
    </label>
  )
}
export function BrowserChrome({
  address = 'klinikgigi.app',
  trailing,
}: {
  address?: string
  trailing?: ReactNode
}) {
  return (
    <div className="browser-chrome">
      <div className="window-lights">
        <i />
        <i />
        <i />
      </div>
      <span className="browser-address">
        <LockKeyhole size={9} />
        {address}
      </span>
      <span className="browser-trailing">{trailing}</span>
    </div>
  )
}
export function CheckLine({ children }: { children: ReactNode }) {
  return (
    <li className="check-line">
      <Check size={14} strokeWidth={2.3} />
      <span>{children}</span>
    </li>
  )
}
