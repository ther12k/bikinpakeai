import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import {
  CalendarDays,
  Check,
  CircleCheck,
  ClipboardList,
  LayoutDashboard,
  Minus,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Store,
  TriangleAlert,
  Users,
} from 'lucide-react'
import type { DesignSettings, Device, Screen } from '../model'
import { getDesignStarter, type StarterId } from '../design-starters'

// Sample interactions are session-only. A workspace's canvases read the
// same state, scoped to a verified starter copy or one isolated screen.
type SessionValues = Record<string, unknown>
const PreviewSession = createContext<[
  SessionValues,
  Dispatch<SetStateAction<SessionValues>>,
] | null>(null)

export function StarterPreviewSession({ children, sessionKey }: { children: ReactNode; sessionKey?: string }) {
  const [activeKey, setActiveKey] = useState(sessionKey)
  const [values, setValues] = useState<SessionValues>({})
  if (activeKey !== sessionKey) {
    setActiveKey(sessionKey)
    setValues({})
  }
  return <PreviewSession.Provider value={[values, setValues]}>{children}</PreviewSession.Provider>
}

function useSessionState<T>(key: string, initial: T) {
  const session = useContext(PreviewSession)
  if (!session) throw new Error('Starter preview requires a session')
  const [values, setValues] = session
  const [fallback] = useState(() => initial)
  const set = useCallback((next: SetStateAction<T>) => {
    setValues((previous) => {
      const value = (previous[key] as T | undefined) ?? fallback
      const resolved = typeof next === 'function' ? (next as (value: T) => T)(value) : next
      return Object.is(resolved, value) ? previous : { ...previous, [key]: resolved }
    })
  }, [fallback, key, setValues])
  return [(values[key] as T | undefined) ?? fallback, set] as const
}

function useSimulatedLoad(key: string) {
  const [until, setUntil] = useSessionState(key, 0)
  useEffect(() => {
    if (!until) return
    const timer = setTimeout(() => setUntil((current) => current === until ? 0 : current), Math.max(0, until - Date.now()))
    return () => clearTimeout(timer)
  }, [until, setUntil])
  return { loading: until > Date.now(), reload: () => setUntil(Date.now() + 700) }
}

const rp = (value: number) => `Rp${value.toLocaleString('id-ID')}`

type StarterProps = {
  screen: Screen
  project: string
  settings: DesignSettings
  device: Device
  /** Switch the canvas to the sibling starter screen with this variant. */
  navigateVariant?: (variant: string) => void
  copyId?: string
  /** Shared visit identity when a workspace mirrors one screen in two canvases. */
  screenVisit?: object
}

export function StarterPreview(props: StarterProps) {
  const session = useContext(PreviewSession)
  const scope = JSON.stringify([
    props.project, props.screen.starter,
    props.copyId === undefined ? ['screen', props.screen.id] : ['copy', props.copyId],
  ])
  const canvas = <StarterCanvas key={JSON.stringify([scope, props.screen.id, props.screen.variant])} {...props} scope={scope} />
  return session ? canvas : (
    <StarterPreviewSession key={scope}>
      {canvas}
    </StarterPreviewSession>
  )
}

function StarterCanvas(props: StarterProps & { scope: string }) {
  const starter = getDesignStarter(props.screen.starter ?? '')
  const [localVariant, setLocalVariant] = useState(props.screen.variant ?? '')
  if (!starter) return null
  const go = props.navigateVariant ?? setLocalVariant
  const variant = props.navigateVariant ? props.screen.variant ?? '' : localVariant
  const inner = { ...props, variant, go }
  return (
    <div
      className={`starter-site device-${props.device.toLowerCase()} ${props.settings.typography === 'Modern' ? 'modern-type' : ''}`}
      style={{ '--starter-accent': props.settings.accent } as CSSProperties}
    >
      {starter.id === 'umkm' && <UmkmPreview {...inner} />}
      {starter.id === 'booking' && <BookingPreview {...inner} />}
      {starter.id === 'crud' && <CrudPreview {...inner} />}
    </div>
  )
}

type InnerProps = StarterProps & { scope: string; variant: string; go: (v: string) => void }

function Shell({
  project,
  icon,
  nav,
  variant,
  go,
  children,
}: {
  project: string
  icon: ReactNode
  nav: { variant: string; label: string }[]
  variant: string
  go: (v: string) => void
  children: ReactNode
}) {
  return (
    <>
      <div className="st-nav">
        <span className="st-brand">
          {icon}
          <span className="st-brand-name">{project}</span>
        </span>
        <span className="st-nav-links">
          {nav.map((item) => (
            <button
              key={item.variant}
              type="button"
              className={variant === item.variant ? 'current' : ''}
              aria-current={variant === item.variant || undefined}
              onClick={() => go(item.variant)}
            >
              {item.label}
            </button>
          ))}
        </span>
        <span className="st-sample-tag">Simulated preview · sample data</span>
      </div>
      <div className="st-body">{children}</div>
    </>
  )
}

function StateBox({
  tone,
  title,
  children,
}: {
  tone: 'empty' | 'error' | 'success'
  title: string
  children?: ReactNode
}) {
  return (
    <div className={`st-state st-state-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {tone === 'error' ? (
        <TriangleAlert size={18} aria-hidden="true" />
      ) : tone === 'success' ? (
        <CircleCheck size={18} aria-hidden="true" />
      ) : (
        <Package size={18} aria-hidden="true" />
      )}
      <div>
        <strong>{title}</strong>
        {children && <p>{children}</p>}
      </div>
    </div>
  )
}

function LoadingRows({ label }: { label: string }) {
  return (
    <div className="st-loading" role="status" aria-label={label}>
      <span className="st-skeleton st-skeleton-wide" />
      <span className="st-skeleton" />
      <span className="st-skeleton st-skeleton-narrow" />
      <small>{label}</small>
    </div>
  )
}

function ReloadButton({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return (
    <button type="button" className="st-btn st-btn-ghost" onClick={onClick} disabled={loading}>
      <RefreshCw size={13} aria-hidden="true" className={loading ? 'st-spin' : ''} />
      {loading ? 'Memuat…' : 'Muat ulang'}
    </button>
  )
}

// ---------------------------------------------------------------- UMKM

const umkmProducts = [
  { id: 'kopi', name: 'Kopi Arabika Gayo 200g', category: 'Minuman', price: 85000, stock: 24, note: 'Biji sangrai medium, kemasan ziplock' },
  { id: 'keripik', name: 'Keripik Singkong Balado', category: 'Camilan', price: 18000, stock: 60, note: 'Pedas manis, 150g per bungkus' },
  { id: 'sambal', name: 'Sambal Bawang Bu Tini 150g', category: 'Camilan', price: 32000, stock: 35, note: 'Dibuat segar tiap Senin & Kamis' },
  { id: 'madu', name: 'Madu Hutan Sumbawa 250ml', category: 'Minuman', price: 120000, stock: 12, note: 'Murni tanpa campuran gula' },
  { id: 'batik', name: 'Kemeja Batik Mega Mendung', category: 'Fashion', price: 275000, stock: 8, note: 'Katun primis, ukuran M–XL' },
  { id: 'tas', name: 'Tas Anyaman Pandan', category: 'Kerajinan', price: 95000, stock: 15, note: 'Anyaman tangan pengrajin lokal' },
] as const

type UmkmOrder = { code: string; buyer: string; items: string; total: number; status: string }
const umkmOrderStatuses = ['Baru', 'Diproses', 'Dikirim', 'Selesai']

function UmkmPreview({ project, settings, variant, go, scope: key }: InnerProps) {
  const [cart, setCart] = useSessionState<Record<string, number>>(`${key}:cart`, {})
  const [query, setQuery] = useSessionState(`${key}:query`, '')
  const [category, setCategory] = useSessionState(`${key}:category`, 'Semua')
  const [picked, setPicked] = useSessionState(`${key}:picked`, 'kopi')
  const [qty, setQty] = useSessionState(`${key}:qty`, 1)
  const [buyer, setBuyer] = useSessionState(`${key}:buyer`, { name: '', phone: '' })
  const [checkoutError, setCheckoutError] = useSessionState(`${key}:checkoutError`, '')
  const [placed, setPlaced] = useSessionState(`${key}:placed`, '')
  const [showReceipt, setShowReceipt] = useSessionState(`${key}:showReceipt`, false)
  const [orders, setOrders] = useSessionState<UmkmOrder[]>(`${key}:orders`, [
    { code: 'ORD-2401', buyer: 'Sinta (contoh)', items: '2× Kopi Arabika Gayo', total: 170000, status: 'Baru' },
    { code: 'ORD-2400', buyer: 'Budi (contoh)', items: '1× Madu Hutan Sumbawa', total: 120000, status: 'Diproses' },
    { code: 'ORD-2399', buyer: 'Rina (contoh)', items: '3× Keripik Singkong Balado', total: 54000, status: 'Dikirim' },
  ])
  const [orderFilter, setOrderFilter] = useSessionState(`${key}:orderFilter`, 'Semua')
  const tracking = useSimulatedLoad(`${key}:tracking`)
  const seller = useSimulatedLoad(`${key}:seller`)

  const cartCount = Object.values(cart).reduce((sum, n) => sum + n, 0)
  const cartLines = umkmProducts
    .filter((p) => (cart[p.id] ?? 0) > 0)
    .map((p) => ({ product: p, qty: cart[p.id] }))
  const subtotal = cartLines.reduce((sum, line) => sum + line.product.price * line.qty, 0)
  const shipping = subtotal === 0 || subtotal >= 150000 ? 0 : 10000
  const addToCart = (id: string, amount = 1) => {
    if (amount > 0) {
      setShowReceipt(false)
      setCheckoutError('')
    }
    setCart((old) => ({ ...old, [id]: Math.max(0, (old[id] ?? 0) + amount) }))
  }
  const categories = ['Semua', ...new Set(umkmProducts.map((p) => p.category))]
  const visible = umkmProducts.filter(
    (p) =>
      (category === 'Semua' || p.category === category) &&
      p.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const product = umkmProducts.find((p) => p.id === picked) ?? umkmProducts[0]
  const visibleOrders = orders.filter(
    (o) => orderFilter === 'Semua' || o.status === orderFilter,
  )

  return (
    <Shell
      project={project}
      icon={<Store size={16} aria-hidden="true" />}
      variant={variant}
      go={go}
      nav={[
        { variant: 'catalog', label: 'Katalog' },
        { variant: 'cart', label: `Keranjang${cartCount ? ` (${cartCount})` : ''}` },
        { variant: 'tracking', label: 'Lacak' },
        { variant: 'seller', label: 'Penjual' },
      ]}
    >
      {variant === 'catalog' && (
        <>
          <h2 className="st-headline">{settings.headline || 'Produk lokal, pesan gampang.'}</h2>
          <p className="st-sub">Belanja langsung dari {project}. Contoh katalog — harga dan stok adalah data contoh.</p>
          <div className="st-toolbar">
            <label className="st-search">
              <Search size={14} aria-hidden="true" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Cari produk…"
                aria-label="Cari produk"
              />
            </label>
            <span className="st-chips" role="group" aria-label="Kategori">
              {categories.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={category === c ? 'selected' : ''}
                  aria-pressed={category === c}
                  onClick={() => setCategory(c)}
                >
                  {c}
                </button>
              ))}
            </span>
          </div>
          {visible.length === 0 ? (
            <StateBox tone="empty" title="Tidak ada produk yang cocok">
              Coba kata kunci lain atau{' '}
              <button type="button" className="st-link" onClick={() => { setQuery(''); setCategory('Semua') }}>
                tampilkan semua produk
              </button>
              .
            </StateBox>
          ) : (
            <div className="st-grid">
              {visible.map((p) => (
                <article key={p.id} className="st-card">
                  <span className="st-card-tag">{p.category}</span>
                  <h3>{p.name}</h3>
                  <p>{p.note}</p>
                  <div className="st-card-foot">
                    <strong>{rp(p.price)}</strong>
                    <span className="st-muted">Stok contoh: {p.stock}</span>
                  </div>
                  <div className="st-card-actions">
                    <button type="button" className="st-btn st-btn-ghost" onClick={() => { setPicked(p.id); setQty(1); go('product') }}>
                      Detail
                    </button>
                    <button type="button" className="st-btn" onClick={() => addToCart(p.id)}>
                      <Plus size={13} aria-hidden="true" /> Keranjang
                      {(cart[p.id] ?? 0) > 0 && ` (${cart[p.id]})`}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
          {cartCount > 0 && (
            <button type="button" className="st-btn st-btn-wide" onClick={() => go('cart')}>
              <ShoppingCart size={14} aria-hidden="true" /> Lihat keranjang ({cartCount} item) · {rp(subtotal)}
            </button>
          )}
        </>
      )}

      {variant === 'product' && (
        <>
          <button type="button" className="st-link" onClick={() => go('catalog')}>← Kembali ke katalog</button>
          <div className="st-detail">
            <div className="st-detail-art" aria-hidden="true">
              <Package size={44} />
              <span>{product.category}</span>
            </div>
            <div>
              <h2 className="st-title">{product.name}</h2>
              <p className="st-sub">{product.note}. Dikemas rapi, dikirim dari toko {project}.</p>
              <p className="st-price">{rp(product.price)}</p>
              <p className="st-muted">Stok contoh tersisa {product.stock} pcs.</p>
              <div className="st-qty" role="group" aria-label="Jumlah">
                <button type="button" aria-label="Kurangi jumlah" onClick={() => setQty((q) => Math.max(1, q - 1))}>
                  <Minus size={14} />
                </button>
                <strong aria-live="polite">{qty}</strong>
                <button type="button" aria-label="Tambah jumlah" onClick={() => setQty((q) => Math.min(product.stock, q + 1))}>
                  <Plus size={14} />
                </button>
              </div>
              <button
                type="button"
                className="st-btn"
                onClick={() => { addToCart(product.id, qty); go('cart') }}
              >
                <ShoppingCart size={14} aria-hidden="true" /> Tambah {qty} ke keranjang · {rp(product.price * qty)}
              </button>
              <div className="st-chips st-chips-wrap" role="group" aria-label="Produk lain">
                {umkmProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={picked === p.id ? 'selected' : ''}
                    aria-pressed={picked === p.id}
                    onClick={() => { setPicked(p.id); setQty(1) }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {variant === 'cart' && (
        <>
          <h2 className="st-title">Keranjang & checkout</h2>
          {showReceipt && placed ? (
            <>
              <StateBox tone="success" title={`Pesanan contoh ${placed} diterima`}>
                Ini simulasi — tidak ada pembayaran atau pengiriman nyata. Lanjut ke lacak pesanan untuk melihat status contohnya.
              </StateBox>
              <div className="st-actions">
                <button type="button" className="st-btn" onClick={() => go('tracking')}>Lacak pesanan</button>
                <button type="button" className="st-btn st-btn-ghost" onClick={() => { setShowReceipt(false); go('catalog') }}>
                  Belanja lagi
                </button>
              </div>
            </>
          ) : cartLines.length === 0 ? (
            <StateBox tone="empty" title="Keranjang masih kosong">
              Tambahkan produk dari{' '}
              <button type="button" className="st-link" onClick={() => go('catalog')}>katalog</button>{' '}
              dulu, ya.
            </StateBox>
          ) : (
            <>
              <ul className="st-lines">
                {cartLines.map(({ product: p, qty: n }) => (
                  <li key={p.id}>
                    <span className="st-line-name">
                      <strong>{p.name}</strong>
                      <small>{rp(p.price)} / pcs</small>
                    </span>
                    <span className="st-qty st-qty-small" role="group" aria-label={`Jumlah ${p.name}`}>
                      <button type="button" aria-label={`Kurangi ${p.name}`} onClick={() => addToCart(p.id, -1)}>
                        <Minus size={12} />
                      </button>
                      <strong>{n}</strong>
                      <button type="button" aria-label={`Tambah ${p.name}`} onClick={() => addToCart(p.id, 1)}>
                        <Plus size={12} />
                      </button>
                    </span>
                    <strong className="st-line-total">{rp(p.price * n)}</strong>
                  </li>
                ))}
              </ul>
              <dl className="st-totals">
                <div><dt>Subtotal</dt><dd>{rp(subtotal)}</dd></div>
                <div><dt>Ongkir contoh {shipping === 0 && '(gratis ≥ Rp150.000)'}</dt><dd>{shipping === 0 ? 'Gratis' : rp(shipping)}</dd></div>
                <div className="st-grand"><dt>Total</dt><dd>{rp(subtotal + shipping)}</dd></div>
              </dl>
              <div className="st-form">
                <label>
                  Nama penerima
                  <input value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} placeholder="Nama kamu" />
                </label>
                <label>
                  No. WhatsApp
                  <input value={buyer.phone} onChange={(e) => setBuyer({ ...buyer, phone: e.target.value })} placeholder="08xxxxxxxxxx" inputMode="tel" />
                </label>
              </div>
              {checkoutError && <StateBox tone="error" title="Checkout belum bisa dilanjut">{checkoutError}</StateBox>}
              <button
                type="button"
                className="st-btn st-btn-wide"
                onClick={() => {
                  if (!buyer.name.trim() || buyer.phone.replace(/\D/g, '').length < 9) {
                    setCheckoutError('Isi nama penerima dan nomor WhatsApp yang valid (minimal 9 digit) supaya penjual bisa menghubungimu.')
                    return
                  }
                  setCheckoutError('')
                  setPlaced('ORD-2402')
                  setShowReceipt(true)
                  setCart({})
                  setBuyer({ name: '', phone: '' })
                }}
              >
                Buat pesanan contoh · {rp(subtotal + shipping)}
              </button>
            </>
          )}
        </>
      )}

      {variant === 'tracking' && (
        <>
          <div className="st-heading-row">
            <h2 className="st-title">Lacak pesanan {placed || 'ORD-2401'}</h2>
            <ReloadButton onClick={tracking.reload} loading={tracking.loading} />
          </div>
          {tracking.loading ? (
            <LoadingRows label="Memuat status pesanan contoh…" />
          ) : (
            <ol className="st-timeline">
              {[
                ['Pesanan diterima', 'Penjual menerima pesanan contohmu.'],
                ['Sedang dikemas', 'Produk disiapkan dan dicek ulang.'],
                ['Dikirim', 'Kurir contoh membawa paket ke alamatmu.'],
                ['Selesai', 'Paket diterima. Terima kasih sudah belanja lokal!'],
              ].map(([title, note], index) => (
                <li key={title} className={index <= 1 ? 'done' : ''}>
                  <span className="st-timeline-dot">{index <= 1 && <Check size={11} aria-hidden="true" />}</span>
                  <span>
                    <strong>{title}</strong>
                    <small>{note}</small>
                  </span>
                </li>
              ))}
            </ol>
          )}
          <p className="st-muted">Status di atas adalah contoh alur, bukan data pengiriman nyata.</p>
        </>
      )}

      {variant === 'seller' && (
        <>
          <div className="st-heading-row">
            <h2 className="st-title">Pesanan masuk</h2>
            <ReloadButton onClick={seller.reload} loading={seller.loading} />
          </div>
          <div className="st-chips st-chips-wrap" role="group" aria-label="Filter status pesanan">
            {['Semua', ...umkmOrderStatuses].map((s) => (
              <button
                key={s}
                type="button"
                className={orderFilter === s ? 'selected' : ''}
                aria-pressed={orderFilter === s}
                onClick={() => setOrderFilter(s)}
              >
                {s}
              </button>
            ))}
          </div>
          {seller.loading ? (
            <LoadingRows label="Memuat pesanan contoh…" />
          ) : visibleOrders.length === 0 ? (
            <StateBox tone="empty" title={`Tidak ada pesanan berstatus “${orderFilter}”`}>
              Pesanan contoh dengan status lain tetap ada di filter Semua.
            </StateBox>
          ) : (
            <ul className="st-lines">
              {visibleOrders.map((order) => (
                <li key={order.code}>
                  <span className="st-line-name">
                    <strong>{order.code} · {order.buyer}</strong>
                    <small>{order.items} · {rp(order.total)}</small>
                  </span>
                  <span className="st-badge">{order.status}</span>
                  {order.status !== 'Selesai' && (
                    <button
                      type="button"
                      className="st-btn st-btn-small"
                      onClick={() =>
                        setOrders((old) =>
                          old.map((o) =>
                            o.code === order.code
                              ? { ...o, status: umkmOrderStatuses[umkmOrderStatuses.indexOf(o.status) + 1] }
                              : o,
                          ),
                        )
                      }
                    >
                      Lanjut status
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Shell>
  )
}

// -------------------------------------------------------------- Booking

const bookingServices = [
  { id: 'potong', name: 'Potong Rambut', price: 45000, minutes: 30, note: 'Konsultasi gaya + keramas' },
  { id: 'cukur', name: 'Cukur + Styling', price: 65000, minutes: 45, note: 'Cukur rapi, pomade, pijat bahu' },
  { id: 'warna', name: 'Pewarnaan Rambut', price: 150000, minutes: 90, note: 'Warna fashion atau uban tertutup' },
  { id: 'wajah', name: 'Perawatan Wajah', price: 80000, minutes: 60, note: 'Facial ringan untuk kulit segar' },
] as const
const bookingStaff = ['Raka', 'Dimas', 'Sari'] as const
const bookingSlots = ['09.00', '10.00', '11.00', '13.00', '14.00', '15.00', '16.00', '19.00'] as const

type BookingPick = { service: string; staff: string; day: number; slot: string }
type BookingRow = { code: string; service: string; staff: string; when: string; status: string }

function bookingDays() {
  const format = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short' })
  return Array.from({ length: 5 }, (_, i) => {
    const date = new Date()
    date.setDate(date.getDate() + i + 1)
    return format.format(date)
  })
}

function BookingPreview({ project, settings, variant, go, scope: key }: InnerProps) {
  const labelId = useId()
  const days = bookingDays()
  const [pick, setPick] = useSessionState<BookingPick>(`${key}:pick`, {
    service: 'potong',
    staff: 'Raka',
    day: 0,
    slot: '',
  })
  const [contact, setContact] = useSessionState(`${key}:contact`, { name: '', phone: '' })
  const [confirmError, setConfirmError] = useSessionState(`${key}:confirmError`, '')
  const [confirmedCode, setConfirmedCode] = useSessionState(`${key}:confirmed`, '')
  const [bookings, setBookings] = useSessionState<BookingRow[]>(`${key}:rows`, [
    { code: 'BK-1042', service: 'Potong Rambut', staff: 'Raka', when: `${days[1]} · 10.00`, status: 'Terjadwal' },
  ])
  const confirmed = bookings.find((b) => b.code === confirmedCode && b.status === 'Terjadwal')
  const updatePick = (changes: Partial<BookingPick>) => {
    setPick((old) => ({ ...old, ...changes }))
    setConfirmedCode('')
    setConfirmError('')
  }
  const schedule = useSimulatedLoad(`${key}:schedule`)
  const service = bookingServices.find((s) => s.id === pick.service) ?? bookingServices[0]
  // Deterministic sample availability; the last day is fully booked so
  // the empty state is reachable, some slots on other days are taken.
  const slotTaken = (day: number, index: number) =>
    day === days.length - 1 || (day * 3 + index) % 4 === 1
  const anySlot = bookingSlots.some((_, i) => !slotTaken(pick.day, i))

  return (
    <Shell
      project={project}
      icon={<CalendarDays size={16} aria-hidden="true" />}
      variant={variant}
      go={go}
      nav={[
        { variant: 'services', label: 'Layanan' },
        { variant: 'slots', label: 'Pilih jadwal' },
        { variant: 'mine', label: 'Booking saya' },
        { variant: 'schedule', label: 'Jadwal tim' },
      ]}
    >
      {variant === 'services' && (
        <>
          <h2 className="st-headline">{settings.headline || 'Pilih jadwal, langsung beres.'}</h2>
          <p className="st-sub">{project} — contoh layanan barber/studio. Harga dan durasi adalah data contoh, sesuaikan dengan usahamu.</p>
          <div className="st-grid st-grid-2">
            {bookingServices.map((s) => (
              <article key={s.id} className="st-card">
                <h3>{s.name}</h3>
                <p>{s.note}</p>
                <div className="st-card-foot">
                  <strong>{rp(s.price)}</strong>
                  <span className="st-muted">±{s.minutes} menit</span>
                </div>
                <button
                  type="button"
                  className="st-btn"
                  onClick={() => { updatePick({ service: s.id, slot: '' }); go('slots') }}
                >
                  Booking layanan ini
                </button>
              </article>
            ))}
          </div>
        </>
      )}

      {variant === 'slots' && (
        <>
          <h2 className="st-title">Pilih jadwal — {service.name}</h2>
          <p className="st-sub">{rp(service.price)} · ±{service.minutes} menit. Slot abu-abu sudah terisi (contoh ketersediaan).</p>
          <div className="st-field-label" id={`${labelId}-staff`}>Pilih staf</div>
          <div className="st-chips st-chips-wrap" role="group" aria-labelledby={`${labelId}-staff`}>
            {bookingStaff.map((name) => (
              <button
                key={name}
                type="button"
                className={pick.staff === name ? 'selected' : ''}
                aria-pressed={pick.staff === name}
                onClick={() => updatePick({ staff: name })}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="st-field-label" id={`${labelId}-day`}>Pilih hari</div>
          <div className="st-chips st-chips-wrap" role="group" aria-labelledby={`${labelId}-day`}>
            {days.map((day, i) => (
              <button
                key={day}
                type="button"
                className={pick.day === i ? 'selected' : ''}
                aria-pressed={pick.day === i}
                onClick={() => updatePick({ day: i, slot: '' })}
              >
                {day}
              </button>
            ))}
          </div>
          <div className="st-field-label" id={`${labelId}-slot`}>Pilih jam</div>
          {!anySlot ? (
            <StateBox tone="empty" title={`Semua slot ${days[pick.day]} sudah penuh`}>
              Coba hari lain — contoh hari terakhir memang dibuat penuh supaya keadaan kosong ini terlihat.
            </StateBox>
          ) : (
            <div className="st-slot-grid" role="group" aria-labelledby={`${labelId}-slot`}>
              {bookingSlots.map((slot, i) => {
                const taken = slotTaken(pick.day, i)
                return (
                  <button
                    key={slot}
                    type="button"
                    disabled={taken}
                    className={pick.slot === slot ? 'selected' : ''}
                    aria-pressed={pick.slot === slot}
                    aria-label={taken ? `${slot} sudah terisi` : `Pilih jam ${slot}`}
                    onClick={() => updatePick({ slot })}
                  >
                    {slot}
                    {taken && <small>penuh</small>}
                  </button>
                )
              })}
            </div>
          )}
          <button
            type="button"
            className="st-btn st-btn-wide"
            disabled={!pick.slot}
            onClick={() => go('confirm')}
          >
            {pick.slot
              ? `Lanjut konfirmasi · ${days[pick.day]} ${pick.slot} dengan ${pick.staff}`
              : 'Pilih jam dulu untuk lanjut'}
          </button>
        </>
      )}

      {variant === 'confirm' && (
        <>
          <h2 className="st-title">Konfirmasi booking</h2>
          {confirmed ? (
            <>
              <StateBox tone="success" title={`Booking contoh ${confirmed.code} terkonfirmasi`}>
                {confirmed.service} dengan {confirmed.staff}, {confirmed.when}. Ini simulasi — tidak ada reservasi nyata yang dibuat.
              </StateBox>
              <div className="st-actions">
                <button type="button" className="st-btn" onClick={() => go('mine')}>Lihat booking saya</button>
                <button type="button" className="st-btn st-btn-ghost" onClick={() => { setConfirmedCode(''); go('services') }}>
                  Booking lagi
                </button>
              </div>
            </>
          ) : (
            <>
              <dl className="st-totals">
                <div><dt>Layanan</dt><dd>{service.name} (±{service.minutes} menit)</dd></div>
                <div><dt>Staf</dt><dd>{pick.staff}</dd></div>
                <div><dt>Jadwal</dt><dd>{pick.slot ? `${days[pick.day]} · ${pick.slot}` : 'Belum dipilih'}</dd></div>
                <div className="st-grand"><dt>Bayar di tempat</dt><dd>{rp(service.price)}</dd></div>
              </dl>
              {!pick.slot && (
                <StateBox tone="error" title="Jadwal belum dipilih">
                  Pilih jam dulu di{' '}
                  <button type="button" className="st-link" onClick={() => go('slots')}>halaman pilih jadwal</button>.
                </StateBox>
              )}
              <div className="st-form">
                <label>
                  Nama
                  <input value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} placeholder="Nama kamu" />
                </label>
                <label>
                  No. WhatsApp
                  <input value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} placeholder="08xxxxxxxxxx" inputMode="tel" />
                </label>
              </div>
              {confirmError && <StateBox tone="error" title="Booking belum bisa dikonfirmasi">{confirmError}</StateBox>}
              <button
                type="button"
                className="st-btn st-btn-wide"
                onClick={() => {
                  if (!pick.slot) {
                    setConfirmError('Pilih hari dan jam dulu, ya.')
                    return
                  }
                  if (!contact.name.trim() || contact.phone.replace(/\D/g, '').length < 9) {
                    setConfirmError('Isi nama dan nomor WhatsApp yang valid (minimal 9 digit) untuk pengingat jadwal.')
                    return
                  }
                  setConfirmError('')
                  const code = `BK-${1043 + bookings.length}`
                  setBookings((old) => [
                    ...old,
                    { code, service: service.name, staff: pick.staff, when: `${days[pick.day]} · ${pick.slot}`, status: 'Terjadwal' },
                  ])
                  setConfirmedCode(code)
                  setPick((old) => ({ ...old, slot: '' }))
                  setContact({ name: '', phone: '' })
                }}
              >
                Konfirmasi booking contoh
              </button>
            </>
          )}
        </>
      )}

      {variant === 'mine' && (
        <>
          <h2 className="st-title">Booking saya</h2>
          {bookings.length === 0 ? (
            <StateBox tone="empty" title="Belum ada booking">
              Booking contoh yang kamu buat akan muncul di sini.
            </StateBox>
          ) : (
            <ul className="st-lines">
              {bookings.map((booking) => (
                <li key={booking.code}>
                  <span className="st-line-name">
                    <strong>{booking.service} · {booking.code}</strong>
                    <small>dengan {booking.staff} · {booking.when}</small>
                  </span>
                  <span className="st-badge">{booking.status}</span>
                  {booking.status === 'Terjadwal' && (
                    <button
                      type="button"
                      className="st-btn st-btn-ghost st-btn-small"
                      onClick={() =>
                        setBookings((old) =>
                          old.map((b) => (b.code === booking.code ? { ...b, status: 'Dibatalkan' } : b)),
                        )
                      }
                    >
                      Batalkan
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="st-btn" onClick={() => go('services')}>Buat booking baru</button>
        </>
      )}

      {variant === 'schedule' && (
        <>
          <div className="st-heading-row">
            <h2 className="st-title">Jadwal tim — {days[0]}</h2>
            <ReloadButton onClick={schedule.reload} loading={schedule.loading} />
          </div>
          {schedule.loading ? (
            <LoadingRows label="Memuat jadwal tim contoh…" />
          ) : (
            <div className="st-grid st-grid-3">
              {bookingStaff.map((name, staffIndex) => (
                <article key={name} className="st-card">
                  <h3>{name}</h3>
                  <ul className="st-mini-list">
                    {bookingSlots
                      .filter((_, i) => slotTaken(0, i) && i % 3 === staffIndex)
                      .map((slot) => (
                        <li key={slot}><strong>{slot}</strong> Terisi (contoh)</li>
                      ))}
                    <li className="st-muted">Slot lain masih kosong</li>
                  </ul>
                </article>
              ))}
            </div>
          )}
          <p className="st-muted">Jadwal contoh untuk melihat kepadatan tim; bukan data reservasi nyata.</p>
        </>
      )}
    </Shell>
  )
}

// ----------------------------------------------------------------- CRUD

type CrudRecord = {
  id: string
  title: string
  owner: string
  category: string
  status: string
  updated: string
}
const crudStatuses = ['Baru', 'Diproses', 'Selesai']
const crudCategories = ['IT', 'Operasional', 'Keuangan', 'HR']
const crudSeed: CrudRecord[] = [
  { id: 'REQ-101', title: 'Pengadaan laptop tim desain', owner: 'Andi', category: 'IT', status: 'Diproses', updated: 'Hari ini' },
  { id: 'REQ-102', title: 'Perpanjangan lisensi software', owner: 'Bella', category: 'IT', status: 'Baru', updated: 'Hari ini' },
  { id: 'REQ-103', title: 'Reimburse perjalanan dinas', owner: 'Citra', category: 'Keuangan', status: 'Diproses', updated: 'Kemarin' },
  { id: 'REQ-104', title: 'Jadwal onboarding karyawan baru', owner: 'Dodi', category: 'HR', status: 'Selesai', updated: 'Kemarin' },
  { id: 'REQ-105', title: 'Perbaikan AC ruang rapat', owner: 'Eka', category: 'Operasional', status: 'Baru', updated: '2 hari lalu' },
  { id: 'REQ-106', title: 'Audit stok gudang bulanan', owner: 'Fajar', category: 'Operasional', status: 'Selesai', updated: '3 hari lalu' },
]

function CrudPreview({ project, settings, variant, go, scope: key, screenVisit }: InnerProps) {
  const [records, setRecords] = useSessionState(`${key}:records`, crudSeed)
  const [query, setQuery] = useSessionState(`${key}:query`, '')
  const [category, setCategory] = useSessionState(`${key}:category`, 'Semua')
  const [status, setStatus] = useSessionState(`${key}:status`, 'Semua')
  const [selectedId, setSelectedId] = useSessionState(`${key}:selected`, 'REQ-101')
  const [notes, setNotes] = useSessionState<Record<string, { draft: string; saved?: string }>>(`${key}:notes`, {})
  const [form, setForm] = useSessionState(`${key}:form`, { title: '', owner: '', category: 'IT' })
  const [formError, setFormError] = useSessionState(`${key}:formError`, '')
  const [localVisit] = useState(() => ({}))
  const visit = screenVisit ?? localVisit
  const [creation, setCreation] = useSessionState<{ id: string; visit: object } | null>(`${key}:added`, null)
  const added = creation?.visit === visit ? creation.id : ''
  const setAdded = (id: string) => setCreation(id ? { id, visit } : null)
  const [roles, setRoles] = useSessionState<Record<string, string>>(`${key}:roles`, {
    Andi: 'Admin',
    Bella: 'Editor',
    Citra: 'Editor',
    Dodi: 'Viewer',
  })
  const table = useSimulatedLoad(`${key}:table`)

  const visible = records.filter(
    (r) =>
      (category === 'Semua' || r.category === category) &&
      (status === 'Semua' || r.status === status) &&
      `${r.id} ${r.title} ${r.owner}`.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const selected = records.find((r) => r.id === selectedId) ?? records[0]
  const note = selected ? notes[selected.id] : undefined
  const setFilters = (nextStatus = 'Semua') => {
    setQuery('')
    setCategory('Semua')
    setStatus(nextStatus)
  }
  const navigate = (next: string) => {
    if (next === 'add' || variant === 'add') setAdded('')
    go(next)
  }
  const cycleStatus = (id: string) =>
    setRecords((old) =>
      old.map((r) =>
        r.id === id
          ? { ...r, status: crudStatuses[(crudStatuses.indexOf(r.status) + 1) % crudStatuses.length], updated: 'Baru saja' }
          : r,
      ),
    )

  return (
    <Shell
      project={project}
      icon={<LayoutDashboard size={16} aria-hidden="true" />}
      variant={variant}
      go={navigate}
      nav={[
        { variant: 'overview', label: 'Ringkasan' },
        { variant: 'records', label: 'Records' },
        { variant: 'add', label: 'Tambah' },
        { variant: 'team', label: 'Tim' },
      ]}
    >
      {variant === 'overview' && (
        <>
          <h2 className="st-headline">{settings.headline || 'Data tim, rapi dan cepat dicari.'}</h2>
          <p className="st-sub">Ringkasan {project} dari data contoh di bawah — angka dihitung langsung dari records contoh, bukan metrik nyata.</p>
          <div className="st-grid st-grid-3">
            {crudStatuses.map((s) => (
              <article key={s} className="st-card st-stat">
                <span className="st-muted">Status {s}</span>
                <strong>{records.filter((r) => r.status === s).length}</strong>
                <button type="button" className="st-link" onClick={() => { setFilters(s); go('records') }}>
                  Lihat records
                </button>
              </article>
            ))}
          </div>
          <h3 className="st-subtitle">Aktivitas terakhir (contoh)</h3>
          <ul className="st-lines">
            {records.slice(0, 4).map((r) => (
              <li key={r.id}>
                <span className="st-line-name">
                  <strong>{r.id} · {r.title}</strong>
                  <small>{r.owner} · {r.category} · diperbarui {r.updated.toLowerCase()}</small>
                </span>
                <span className="st-badge">{r.status}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {variant === 'records' && (
        <>
          <div className="st-heading-row">
            <h2 className="st-title">Data records</h2>
            <span className="st-actions">
              <ReloadButton onClick={table.reload} loading={table.loading} />
              <button type="button" className="st-btn" onClick={() => navigate('add')}>
                <Plus size={13} aria-hidden="true" /> Tambah record
              </button>
            </span>
          </div>
          <div className="st-toolbar">
            <label className="st-search">
              <Search size={14} aria-hidden="true" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari judul, ID, pemilik…" aria-label="Cari records" />
            </label>
            <label className="st-select">
              Kategori
              <select aria-label="Kategori" value={category} onChange={(e) => setCategory(e.target.value)}>
                {['Semua', ...crudCategories].map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="st-select">
              Status
              <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
                {['Semua', ...crudStatuses].map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
          </div>
          {table.loading ? (
            <LoadingRows label="Memuat records contoh…" />
          ) : visible.length === 0 ? (
            <StateBox tone="empty" title="Tidak ada record yang cocok">
              Ubah pencarian/filter, atau{' '}
              <button type="button" className="st-link" onClick={() => setFilters()}>
                reset filter
              </button>
              .
            </StateBox>
          ) : (
            <div className="st-table-wrap">
              <table className="st-table">
                <thead>
                  <tr><th>ID</th><th>Judul</th><th>Pemilik</th><th>Kategori</th><th>Status</th><th aria-label="Aksi" /></tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.id}>
                      <td>{r.id}</td>
                      <td>
                        <button type="button" className="st-link" onClick={() => { setSelectedId(r.id); go('record') }}>
                          {r.title}
                        </button>
                      </td>
                      <td>{r.owner}</td>
                      <td>{r.category}</td>
                      <td>
                        <button
                          type="button"
                          className="st-badge st-badge-btn"
                          aria-label={`Ubah status ${r.id} dari ${r.status}`}
                          title="Klik untuk lanjut status"
                          onClick={() => cycleStatus(r.id)}
                        >
                          {r.status} ⟳
                        </button>
                      </td>
                      <td className="st-muted">{r.updated}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="st-muted">Klik badge status untuk memajukan status record contoh.</p>
        </>
      )}

      {variant === 'record' && selected && (
        <>
          <button type="button" className="st-link" onClick={() => go('records')}>← Kembali ke records</button>
          <h2 className="st-title">{selected.id} · {selected.title}</h2>
          <dl className="st-totals">
            <div><dt>Pemilik</dt><dd>{selected.owner}</dd></div>
            <div><dt>Kategori</dt><dd>{selected.category}</dd></div>
            <div><dt>Status</dt><dd>{selected.status}</dd></div>
            <div><dt>Terakhir diperbarui</dt><dd>{selected.updated}</dd></div>
          </dl>
          <button type="button" className="st-btn" onClick={() => cycleStatus(selected.id)}>
            Lanjut status dari {selected.status}
          </button>
          <div className="st-form st-form-single">
            <label>
              Catatan internal (contoh)
              <textarea
                value={note?.draft ?? ''}
                onChange={(e) => {
                  const draft = e.target.value
                  setNotes((old) => ({ ...old, [selected.id]: { ...old[selected.id], draft } }))
                }}
                placeholder="Tulis catatan untuk tim…"
                rows={3}
              />
            </label>
          </div>
          {note?.saved && note.saved === note.draft && <StateBox tone="success" title="Catatan contoh tersimpan di sesi ini" />}
          <button
            type="button"
            className="st-btn st-btn-ghost"
            disabled={!note?.draft.trim()}
            onClick={() => setNotes((old) => {
              const entry = old[selected.id]
              if (!entry?.draft.trim()) return old
              return { ...old, [selected.id]: { ...entry, saved: entry.draft } }
            })}
          >
            Simpan catatan
          </button>
          <div className="st-chips st-chips-wrap" role="group" aria-label="Record lain">
            {records.map((r) => (
              <button
                key={r.id}
                type="button"
                className={selected.id === r.id ? 'selected' : ''}
                aria-pressed={selected.id === r.id}
                onClick={() => setSelectedId(r.id) }
              >
                {r.id}
              </button>
            ))}
          </div>
        </>
      )}

      {variant === 'add' && (
        <>
          <h2 className="st-title">Tambah record</h2>
          {added ? (
            <>
              <StateBox tone="success" title={`Record contoh ${added} ditambahkan`}>
                Record baru langsung muncul di tabel dan ringkasan sesi ini.
              </StateBox>
              <div className="st-actions">
                <button type="button" className="st-btn" onClick={() => { setFilters(); navigate('records') }}>Lihat records</button>
                <button type="button" className="st-btn st-btn-ghost" onClick={() => setAdded('')}>Tambah lagi</button>
              </div>
            </>
          ) : (
            <>
              <div className="st-form">
                <label>
                  Judul record
                  <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Mis. Pengadaan kursi kerja" />
                </label>
                <label>
                  Pemilik
                  <input value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} placeholder="Nama anggota tim" />
                </label>
                <label>
                  Kategori
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    {crudCategories.map((c) => <option key={c}>{c}</option>)}
                  </select>
                </label>
              </div>
              {formError && <StateBox tone="error" title="Record belum bisa disimpan">{formError}</StateBox>}
              <button
                type="button"
                className="st-btn st-btn-wide"
                onClick={() => {
                  if (!form.title.trim() || !form.owner.trim()) {
                    setFormError('Judul dan pemilik wajib diisi supaya record bisa ditindaklanjuti.')
                    return
                  }
                  setFormError('')
                  const id = `REQ-${107 + records.length - crudSeed.length}`
                  setRecords((old) => [
                    { id, title: form.title.trim(), owner: form.owner.trim(), category: form.category, status: 'Baru', updated: 'Baru saja' },
                    ...old,
                  ])
                  setForm({ title: '', owner: '', category: 'IT' })
                  setAdded(id)
                }}
              >
                <ClipboardList size={14} aria-hidden="true" /> Simpan record contoh
              </button>
            </>
          )}
        </>
      )}

      {variant === 'team' && (
        <>
          <h2 className="st-title"><Users size={18} aria-hidden="true" /> Tim & peran</h2>
          <p className="st-sub">Contoh anggota tim dan peran aksesnya. Ubah peran untuk melihat state-nya berubah di sesi ini.</p>
          <ul className="st-lines">
            {Object.entries(roles).map(([name, role]) => (
              <li key={name}>
                <span className="st-line-name">
                  <strong>{name}</strong>
                  <small>{name.toLowerCase()}@contoh.id</small>
                </span>
                <label className="st-select">
                  Peran {name}
                  <select
                    value={role}
                    onChange={(e) => setRoles((old) => ({ ...old, [name]: e.target.value }))}
                  >
                    {['Admin', 'Editor', 'Viewer'].map((r) => <option key={r}>{r}</option>)}
                  </select>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </Shell>
  )
}

export function StarterMiniPreview({
  starterId,
  variant,
  accent,
  project,
  name,
}: {
  starterId: StarterId
  variant: string
  accent: string
  project: string
  name: string
}) {
  const starter = getDesignStarter(starterId)
  return (
    <div
      className="mini-preview mini-starter"
      aria-hidden="true"
      style={{ '--mini-accent': accent } as CSSProperties}
    >
      <div className="mini-nav">
        <span>{project}</span>
        <i />
        <i />
        <b />
      </div>
      <div className="mini-starter-body">
        <small>{starter ? `${starter.id} starter` : 'Design starter'}</small>
        <strong>{name}</strong>
        <span className="mini-starter-rows">
          <i style={{ width: variant === 'catalog' || variant === 'services' ? '82%' : '64%' }} />
          <i style={{ width: '52%' }} />
          <i style={{ width: '70%' }} />
        </span>
        <b />
      </div>
    </div>
  )
}
