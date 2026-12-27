import { useState, type CSSProperties, type FormEvent } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock3,
  FileText,
  Menu,
  Plus,
} from 'lucide-react'
import {
  type Booking,
  type DesignSettings,
  type Device,
  type ProjectTemplate,
  type Screen,
  type ScreenKind,
  makeId,
  useStored,
} from '../model'
import { projectKey } from '../storage-keys'
import { Dropdown, MenuItem, Modal, SafeImage, Tooth } from './UI'
import { StarterMiniPreview, StarterPreview } from './StarterPreview'
import { isStarterScreenRef, type StarterId } from '../design-starters'

const services = [
  {
    name: 'General care',
    detail: 'Check-ups & prevention',
    variant: 'plain',
    duration: 30,
    description:
      'A thorough dental examination, gentle cleaning, and a personalized plan to keep your smile healthy.',
  },
  {
    name: 'Dental treatments',
    detail: 'Restorative dentistry',
    variant: 'care',
    duration: 45,
    description:
      'Comfortable, restorative treatments that protect your teeth and bring back their natural strength.',
  },
  {
    name: 'Cosmetic dentistry',
    detail: 'Your smile, enhanced',
    variant: 'sparkle',
    duration: 45,
    description:
      'A tailored consultation for whitening, veneers, and natural-looking improvements to your smile.',
  },
  {
    name: 'Orthodontics',
    detail: 'Alignment & braces',
    variant: 'braces',
    duration: 60,
    description:
      'Explore clear aligners and braces with a personalized assessment of your bite and alignment.',
  },
] as const

type Props = {
  screen: Screen
  project: string
  settings: DesignSettings
  navigate: (kind: ScreenKind) => void
  device?: Device
  /** Starter screens only: switch canvas to a sibling starter variant. */
  navigateVariant?: (variant: string) => void
  starterCopyId?: string
  starterScreenVisit?: object
}
export function ScreenPreview({ template = 'clinic', ...props }: Props & {
  template?: ProjectTemplate
}) {
  // A screen copied from a design starter renders its starter preview in
  // every template (blank, Q&A-created, or clinic) and on every surface
  // (Design canvas, share view, workflow previews).
  if (isStarterScreenRef(props.screen.starter, props.screen.variant))
    return (
      <StarterPreview
        screen={props.screen}
        project={props.project}
        settings={props.settings}
        device={props.device ?? 'Desktop'}
        navigateVariant={props.navigateVariant}
        copyId={props.starterCopyId}
        screenVisit={props.starterScreenVisit}
      />
    )
  if (template === 'clinic') return <ClinicPreview {...props} />
  const { screen, project, settings, device = 'Desktop' } = props
  return (
    <div
      className={`clinic-site device-${device.toLowerCase()} ${settings.typography === 'Modern' ? 'modern-type' : ''}`}
      style={{ '--clinic-accent': settings.accent, overflowWrap: 'anywhere' } as CSSProperties}
    >
      <div className="clinic-inner custom-screen">
        <div className="clinic-small-label">{project}</div>
        <h2
          style={settings.typography === 'Editorial'
            ? { fontFamily: "'Studio Serif', Georgia, serif" }
            : undefined}
        >
          {settings.headline || screen.name}
        </h2>
        {settings.headline && settings.headline !== screen.name && <h3>{screen.name}</h3>}
        <p>This screen does not have any content yet.</p>
      </div>
    </div>
  )
}
export function ClinicPreview({
  screen,
  project,
  settings,
  navigate,
  device = 'Desktop',
}: Props) {
  const [info, setInfo] = useState<'services' | 'team' | 'about' | null>(null)
  const [selectedService, setSelectedService] = useState(() => {
    try {
      return Math.max(
        0,
        Math.min(3, Number(sessionStorage.getItem(projectKey('service', project))) || 0),
      )
    } catch {
      return 0
    }
  })
  const [bookings, setBookings] = useStored<Booking[]>(
    projectKey('appointments', project),
    [],
  )
  const startBooking = (service = 0) => {
    setSelectedService(service)
    try {
      sessionStorage.setItem(projectKey('service', project), String(service))
    } catch {
      /* The booking works without persistence. */
    }
    setInfo(null)
    navigate('booking')
  }
  const nav = (item: string) => {
    if (item === 'Home') navigate('home')
    else if (item === 'Services') setInfo('services')
    else if (item === 'Our dentists') setInfo('team')
    else setInfo('about')
  }
  return (
    <div
      className={`clinic-site device-${device.toLowerCase()} ${settings.typography === 'Modern' ? 'modern-type' : ''}`}
      style={{ '--clinic-accent': settings.accent } as CSSProperties}
    >
      <div className="clinic-navbar">
        <button
          className="clinic-brand"
          onClick={() => navigate('home')}
          aria-label={`${project} home`}
        >
          <Tooth />
          <span>{project}</span>
        </button>
        <div className="clinic-links">
          {['Home', 'Services', 'Our dentists', 'About'].map((item) => (
            <button
              className={
                item === 'Home' && screen.kind === 'home' ? 'current' : ''
              }
              onClick={() => nav(item)}
              key={item}
            >
              {item}
            </button>
          ))}
        </div>
        <button className="clinic-nav-cta" onClick={() => startBooking()}>
          Book a visit <ArrowUpRight />
        </button>
        <div className="clinic-mobile-menu">
          <Dropdown
            label="Clinic navigation"
            className="icon-btn"
            align="right"
            trigger={<Menu size={16} />}
          >
            {(close) => (
              <>
                {['Home', 'Services', 'Our dentists', 'About'].map((item) => (
                  <MenuItem
                    key={item}
                    onClick={() => {
                      nav(item)
                      close()
                    }}
                  >
                    {item}
                  </MenuItem>
                ))}
              </>
            )}
          </Dropdown>
        </div>
      </div>
      {screen.kind === 'home' && (
        <>
          <section className="clinic-hero">
            <SafeImage
              className="clinic-hero-photo"
              src="/images/clinic-studio.jpg"
              alt="A sunlit dental studio with a comfortable blue treatment chair"
            />
            <div className="clinic-hero-wash" />
            <div className="clinic-hero-copy">
              <div className="clinic-eyebrow">
                <i />
                PERSONALIZED DENTAL CARE
              </div>
              <h2>
                {settings.headline}
                <br />
                <em>Brighter smiles.</em>
              </h2>
              <p>
                Modern dentistry, a gentle touch. Discover
                <br className="desktop-br" /> personalized care for your whole
                family.
              </p>
              <div className="clinic-hero-actions">
                <button
                  className="clinic-main-cta"
                  onClick={() => startBooking()}
                >
                  Book an appointment <ArrowRight />
                </button>
                <button
                  className="clinic-text-link"
                  onClick={() => setInfo('services')}
                >
                  Our services <ArrowUpRight />
                </button>
              </div>
            </div>
          </section>
          <div className="clinic-services">
            {services.map((service, i) => (
              <button
                onClick={() => {
                  setSelectedService(i)
                  setInfo('services')
                }}
                key={service.name}
              >
                <span className="service-symbol">
                  <Tooth variant={service.variant} />
                </span>
                <strong>{service.name}</strong>
                <span>{service.detail}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {screen.kind === 'booking' && (
        <BookingForm
          initialService={selectedService}
          onBook={(booking) => {
            setBookings((b) => [booking, ...b])
            navigate('success')
          }}
        />
      )}
      {screen.kind === 'success' && (
        <div className="clinic-inner confirmation-screen">
          <span className="confirmation-art">
            <CircleCheck />
          </span>
          <div className="clinic-small-label">BOOKING CONFIRMED</div>
          <h2>You're all booked in.</h2>
          <p>We look forward to welcoming you to {project}.</p>
          <div className="appointment-summary">
            <strong>{bookings[0]?.service || 'General care'}</strong>
            <span>
              <CalendarDays size={13} />
              {bookings[0]?.date || 'Monday, June 22'}
            </span>
            <span>
              <Clock3 size={13} />
              {bookings[0]?.time || '10:00 AM'}
            </span>
          </div>
          <button className="clinic-action" onClick={() => navigate('patient')}>
            View patient dashboard <ArrowRight size={13} />
          </button>
        </div>
      )}
      {screen.kind === 'login' && (
        <LoginScreen project={project} onLogin={() => navigate('patient')} />
      )}
      {(screen.kind === 'patient' || screen.kind === 'admin') && (
        <Dashboard
          admin={screen.kind === 'admin'}
          bookings={bookings}
          navigate={navigate}
        />
      )}
      {screen.kind === 'detail' && (
        <div className="clinic-inner">
          <div className="clinic-small-label">PATIENT DIRECTORY</div>
          <div className="patient-identity">
            <span className="initials-circle">AL</span>
            <div>
              <h2>Amelia Lewis</h2>
              <p>Patient ID: KG-00128</p>
            </div>
            <span className="small-tag green">Active</span>
          </div>
          <div className="patient-facts">
            <div>
              <label>Email address</label>
              <strong>amelia@example.com</strong>
            </div>
            <div>
              <label>Patient since</label>
              <strong>January 2025</strong>
            </div>
            <div>
              <label>Primary dentist</label>
              <strong>Dr. Maya Chen</strong>
            </div>
            <div>
              <label>Next appointment</label>
              <strong>June 22, 10:00 AM</strong>
            </div>
          </div>
          <button
            className="clinic-action"
            onClick={() => navigate('treatment')}
          >
            View treatment record <ArrowRight size={13} />
          </button>
        </div>
      )}
      {screen.kind === 'treatment' && <TreatmentScreen />}
      {screen.kind === 'custom' && (
        <div className="clinic-inner custom-screen">
          <div className="clinic-small-label">{project.toUpperCase()}</div>
          <h2>{screen.name}</h2>
          <p>Your dedicated {screen.name.toLowerCase()} page.</p>
          <div className="custom-screen-divider" />
          <h3>How can we help you?</h3>
          <p>
            Our team is here to answer your questions and arrange your next
            visit.
          </p>
          <button className="clinic-action" onClick={() => startBooking()}>
            Arrange a visit <ArrowRight size={13} />
          </button>
        </div>
      )}
      {info && (
        <Modal
          title={
            info === 'services'
              ? 'Our dental services'
              : info === 'team'
                ? 'Meet your dentists'
                : `About ${project}`
          }
          subtitle={
            info === 'services'
              ? 'Choose a service to start your appointment.'
              : 'Thoughtful care, from people you can trust.'
          }
          onClose={() => setInfo(null)}
        >
          {info === 'services' ? (
            <div className="service-detail-list">
              {services.map((s, i) => (
                <button
                  key={s.name}
                  className={selectedService === i ? 'selected' : ''}
                  onClick={() => startBooking(i)}
                >
                  <span className="soft-icon">
                    <Tooth variant={s.variant} />
                  </span>
                  <span>
                    <strong>{s.name}</strong>
                    <small>{s.description}</small>
                  </span>
                  <ChevronRight size={17} />
                </button>
              ))}
            </div>
          ) : info === 'team' ? (
            <div className="team-list">
              {[
                ['MC', 'Dr. Maya Chen', 'Lead dentist · Restorative dentistry'],
                ['JW', 'Dr. James Wilson', 'Orthodontist · Smile alignment'],
                ['SA', 'Dr. Sofia Alvarez', 'General dentist · Family care'],
              ].map((d) => (
                <div key={d[0]}>
                  <span className="initials-circle">{d[0]}</span>
                  <div>
                    <strong>{d[1]}</strong>
                    <p>{d[2]}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="about-clinic">
              <SafeImage
                src="/images/clinic-studio.jpg"
                alt="Inside our dental studio"
              />
              <p>
                At {project}, we pair modern dental expertise with a calm,
                welcoming space. From your first check-up to your personalized
                treatment plan, your comfort comes first.
              </p>
              <button className="primary-btn" onClick={() => startBooking()}>
                Book your first visit <ArrowRight size={15} />
              </button>
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}

function BookingForm({
  initialService,
  onBook,
}: {
  initialService: number
  onBook: (booking: Booking) => void
}) {
  const [step, setStep] = useState(0)
  const [service, setService] = useState(initialService)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const dates = Array.from({ length: 4 }, (_, i) => {
    const d = new Date()
    d.setDate(d.getDate() + i + 1)
    return d.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })
  })
  const [date, setDate] = useState(dates[0])
  const [time, setTime] = useState('10:00 AM')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (step < 3) setStep(step + 1)
    else onBook({ name, email, service: services[service].name, date, time })
  }
  return (
    <form className="clinic-inner booking-form" onSubmit={submit}>
      <div className="clinic-small-label">APPOINTMENTS</div>
      <h2>Book an appointment</h2>
      <div className="booking-progress">
        {['Service', 'Schedule', 'Details', 'Confirm'].map((label, i) => (
          <div key={label} className={i <= step ? 'active' : ''}>
            <span>{i < step ? <Check size={9} /> : i + 1}</span>
            {label}
            {i !== 3 && <i />}
          </div>
        ))}
      </div>
      <h3>
        {
          [
            'Choose a service',
            'Find a time that suits you',
            'Your details',
            'Review your appointment',
          ][step]
        }
      </h3>
      <p>
        {
          [
            'Select the dental care you need.',
            'Select an available date and time.',
            'Tell us who the appointment is for.',
            'Check your details before confirming.',
          ][step]
        }
      </p>
      {step === 0 && (
        <div className="booking-services">
          {services.map((s, i) => (
            <button
              type="button"
              className={service === i ? 'selected' : ''}
              key={s.name}
              onClick={() => setService(i)}
            >
              <Tooth size={19} variant={s.variant} />
              <span>
                <strong>{s.name}</strong>
                <small>{s.detail}</small>
              </span>
              <span className="duration">{s.duration} min</span>
              <i className="radio-dot" />
            </button>
          ))}
        </div>
      )}
      {step === 1 && (
        <div className="schedule-options">
          <label>Available dates</label>
          <div>
            {dates.map((d) => (
              <button
                type="button"
                className={d === date ? 'selected' : ''}
                key={d}
                onClick={() => setDate(d)}
              >
                {d}
              </button>
            ))}
          </div>
          <label>Time slots</label>
          <div>
            {['9:00 AM', '10:00 AM', '11:30 AM', '2:00 PM'].map((t) => (
              <button
                type="button"
                className={t === time ? 'selected' : ''}
                key={t}
                onClick={() => setTime(t)}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      )}
      {step === 2 && (
        <div className="clinic-form-fields">
          <label>
            Full name
            <input
              required
              autoComplete="name"
              placeholder="Your full name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Email address
            <input
              required
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
        </div>
      )}
      {step === 3 && (
        <div className="review-details">
          {[
            ['Service', services[service].name],
            ['Appointment', `${date}, ${time}`],
            ['Patient', name],
            ['Email', email],
          ].map(([k, v]) => (
            <div key={k}>
              <span>{k}</span>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
      )}
      <div className="booking-actions">
        {step > 0 && (
          <button
            type="button"
            className="text-btn"
            onClick={() => setStep(step - 1)}
          >
            <ChevronLeft size={13} /> Back
          </button>
        )}
        <button className="clinic-action" type="submit">
          {step === 3 ? 'Confirm appointment' : 'Continue'}
          <ArrowRight size={13} />
        </button>
      </div>
    </form>
  )
}

function LoginScreen({
  project,
  onLogin,
}: {
  project: string
  onLogin: () => void
}) {
  const [register, setRegister] = useState(false)
  return (
    <div className="clinic-inner login-screen">
      <span className="soft-icon">
        <Tooth size={23} />
      </span>
      <h2>{register ? 'Create your account' : 'Welcome back'}</h2>
      <p>Your {project} patient portal.</p>
      <form
        className="clinic-form-fields"
        onSubmit={(e) => {
          e.preventDefault()
          onLogin()
        }}
      >
        {register && (
          <label>
            Full name
            <input placeholder="Your name" required />
          </label>
        )}
        <label>
          Email address
          <input type="email" placeholder="you@example.com" required />
        </label>
        <label>
          Password
          <input
            type="password"
            minLength={6}
            placeholder="At least 6 characters"
            required
          />
        </label>
        <button type="submit" className="clinic-action">
          {register ? 'Create preview account' : 'Sign in to preview'}
          <ArrowRight size={13} />
        </button>
      </form>
      <button
        className="clinic-inline-link"
        onClick={() => setRegister(!register)}
      >
        {register
          ? 'Already have an account? Sign in'
          : 'New patient? Create an account'}
      </button>
    </div>
  )
}
function Dashboard({
  admin,
  bookings,
  navigate,
}: {
  admin: boolean
  bookings: Booking[]
  navigate: (kind: ScreenKind) => void
}) {
  const rows = [
    ...bookings.map((b) => [b.name, b.service, b.time]),
    ['Amelia Lewis', 'General care', '10:00 AM'],
    ['Noah Bennett', 'Dental treatments', '11:30 AM'],
    ['Isla Martin', 'Cosmetic dentistry', '2:00 PM'],
  ]
  return (
    <div className="clinic-inner dashboard-preview">
      <div className="clinic-small-label">
        {admin ? 'CLINIC MANAGEMENT' : 'PATIENT PORTAL'}
      </div>
      <div className="preview-title-row">
        <h2>
          {admin
            ? 'Clinic overview'
            : `Hello, ${bookings[0]?.name.split(' ')[0] || 'Amelia'}`}
        </h2>
        <span className="small-tag purple">
          {admin ? 'Administrator' : 'Patient'}
        </span>
      </div>
      <p>
        {admin
          ? 'A clear view of your clinic, all in one place.'
          : 'Your care, appointments, and records in one place.'}
      </p>
      <div className="preview-stats">
        {(admin
          ? [
              ['Appointments', `${12 + bookings.length}`],
              ['Patients', '128'],
              ['Practitioners', '3'],
            ]
          : [
              ['Upcoming visits', `${1 + bookings.length}`],
              ['Completed visits', '6'],
              ['Care plans', '1'],
            ]
        ).map(([label, n]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{n}</strong>
          </div>
        ))}
      </div>
      <div className="preview-title-row">
        <h3>{admin ? "Today's appointments" : 'Your appointments'}</h3>
        <button
          className="clinic-inline-link"
          onClick={() => navigate('booking')}
        >
          <Plus size={11} /> Book a visit
        </button>
      </div>
      <table className="preview-table">
        <thead>
          <tr>
            <th>{admin ? 'Patient' : 'Service'}</th>
            <th>{admin ? 'Treatment' : 'Date'}</th>
            <th>Time</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {(admin
            ? rows
            : [
                [
                  bookings[0]?.service || 'General care',
                  bookings[0]?.date || 'Jun 22',
                  bookings[0]?.time || '10:00 AM',
                ],
              ]
          )
            .slice(0, 5)
            .map((r, i) => (
              <tr key={i}>
                <td>
                  <button
                    onClick={() => navigate(admin ? 'detail' : 'treatment')}
                  >
                    {r[0]}
                  </button>
                </td>
                <td>{r[1]}</td>
                <td>{r[2]}</td>
                <td>
                  <span className="small-tag green">Confirmed</span>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      {!admin && (
        <button className="record-link" onClick={() => navigate('treatment')}>
          <FileText size={16} />
          <span>My treatment records</span>
          <ChevronRight size={14} />
        </button>
      )}
    </div>
  )
}
function TreatmentScreen() {
  const [notes, setNotes] = useStored('treatment-notes', [
    {
      id: 'initial',
      title: 'Routine dental check-up',
      note: 'General examination completed. No new concerns. Continue regular preventive care.',
      date: 'May 18, 2026',
    },
  ])
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState('')
  return (
    <div className="clinic-inner">
      <div className="clinic-small-label">CLINICAL RECORDS</div>
      <div className="preview-title-row">
        <h2>Treatment record</h2>
        <button
          className="clinic-inline-link"
          onClick={() => setAdding(!adding)}
        >
          <Plus size={12} />
          Add note
        </button>
      </div>
      <p>
        Amelia Lewis <span className="middot">·</span> Patient KG-00128
      </p>
      {adding && (
        <form
          className="clinic-form-fields note-form"
          onSubmit={(e) => {
            e.preventDefault()
            setNotes((n) => [
              {
                id: makeId(),
                title: 'Care note',
                note,
                date: new Date().toLocaleDateString(),
              },
              ...n,
            ])
            setAdding(false)
            setNote('')
          }}
        >
          <label>
            New care note
            <textarea
              required
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a note to this sample record"
            />
          </label>
          <button className="clinic-action">Save note</button>
        </form>
      )}
      <div className="treatment-timeline">
        {notes.map((n) => (
          <div key={n.id}>
            <span className="timeline-icon">
              <CheckCheck size={13} />
            </span>
            <small>{n.date}</small>
            <h3>{n.title}</h3>
            <p>{n.note}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

export function MiniPreview({
  kind: screenKind,
  template = 'clinic',
  accent = '#7250d5',
  project = 'Klinik Gigi',
  headline = 'Expert care.',
  name = 'Content page',
  screen,
}: {
  kind: ScreenKind
  template?: ProjectTemplate
  accent?: string
  project?: string
  headline?: string
  name?: string
  /** When given and starter-copied, renders the starter thumbnail. */
  screen?: Screen
}) {
  if (screen && isStarterScreenRef(screen.starter, screen.variant))
    return (
      <StarterMiniPreview
        starterId={screen.starter as StarterId}
        variant={screen.variant as string}
        accent={accent}
        project={project}
        name={name}
      />
    )
  const kind = template === 'blank' ? 'custom' : screenKind
  return (
    <div
      className={`mini-preview mini-${kind}`}
      aria-hidden="true"
      style={{ '--mini-accent': accent } as CSSProperties}
    >
      <div className="mini-nav">
        <span>
          {template === 'clinic' ? <Tooth size={5} /> : <FileText size={5} />} {project}
        </span>
        <i />
        <i />
        <b />
      </div>
      {kind === 'home' ? (
        <>
          <div className="mini-hero">
            <div>
              <small>DENTAL STUDIO</small>
              <strong>
                {headline}
                <br />
                <em>Brighter smiles.</em>
              </strong>
              <i />
              <b />
            </div>
            <SafeImage src="/images/clinic-studio.jpg" alt="" />
          </div>
          <div className="mini-features">
            {[0, 1, 2, 3].map((n) => (
              <span key={n}>
                <Tooth size={5} />
                <i />
              </span>
            ))}
          </div>
        </>
      ) : kind === 'booking' ? (
        <div className="mini-form">
          <strong>Book an appointment</strong>
          <div className="mini-steps">
            <i />
            <i />
            <i />
            <i />
          </div>
          {[0, 1, 2].map((n) => (
            <div className="mini-field" key={n}>
              <Tooth size={4} />
              <i />
              <b />
            </div>
          ))}
          <div className="mini-submit" />
        </div>
      ) : kind === 'admin' || kind === 'patient' ? (
        <div className="mini-dash">
          <aside>
            <i />
            <i />
            <i />
            <i />
          </aside>
          <div>
            <strong>
              {kind === 'admin' ? 'Clinic overview' : 'Patient dashboard'}
            </strong>
            <div className="mini-stats">
              <i />
              <i />
              <i />
            </div>
            {kind === 'admin' ? (
              <div className="mini-chart">
                {[35, 60, 45, 80, 62, 100, 73, 91, 66, 84].map((v, i) => (
                  <i key={i} style={{ height: `${v}%` }} />
                ))}
              </div>
            ) : (
              [0, 1, 2].map((n) => (
                <div className="mini-table-row" key={n}>
                  <i />
                  <i />
                  <b />
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className={`mini-screen-body mini-body-${kind}`}>
          {kind === 'success' ? (
            <CircleCheck />
          ) : kind === 'login' ? (
            <Tooth />
          ) : kind === 'detail' ? (
            <span className="mini-person">AL</span>
          ) : (
            <FileText />
          )}
          <strong>
            {kind === 'success'
              ? "You're all booked in."
              : kind === 'login'
                ? 'Welcome back'
                : kind === 'detail'
                  ? 'Amelia Lewis'
                  : name}
          </strong>
          <i />
          <i />
          {kind === 'login' ? (
            <>
              <span className="mini-input" />
              <span className="mini-input" />
            </>
          ) : (
            <span className="mini-record" />
          )}
          <b />
        </div>
      )}
    </div>
  )
}
