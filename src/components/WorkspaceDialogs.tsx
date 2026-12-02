import { useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronRight,
  Copy,
  Eye,
  Globe2,
  Grid2X2,
  Link2,
  Paintbrush,
  PanelTop,
  Plus,
  Sparkles,
  Type,
} from 'lucide-react'
import {
  createInitialDesignSettings,
  initialScreens,
  themes,
  type DesignSettings,
  type ProjectTemplate,
  type Screen,
  type ScreenKind,
} from '../model'
import { Modal, SelectField } from './UI'

export type Preferences = { name: string; grid: boolean; reduceMotion: boolean }
export const defaultSettings = createInitialDesignSettings('clinic')
export type SharedPreview = {
  project: string
  template?: ProjectTemplate
  screens: Screen[]
  current: string
  settings: DesignSettings
}
export function createPreviewUrl(data: SharedPreview) {
  const url = new URL(window.location.href)
  url.search = '?view=preview'
  url.hash = encodeURIComponent(
    btoa(
      Array.from(new TextEncoder().encode(JSON.stringify(data)), (c) =>
        String.fromCharCode(c),
      ).join(''),
    ),
  )
  return url.toString()
}
export function readSharedPreview(): SharedPreview | null {
  if (new URLSearchParams(window.location.search).get('view') !== 'preview')
    return null
  try {
    const encoded = decodeURIComponent(window.location.hash.slice(1))
    const value = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
      ),
    ) as SharedPreview
    if (
      !value ||
      typeof value.project !== 'string' ||
      !Array.isArray(value.screens) ||
      !value.screens.length ||
      !value.settings ||
      typeof value.settings.headline !== 'string' ||
      typeof value.settings.accent !== 'string'
    )
      return null
    const template = value.template === 'blank' ? 'blank' : 'clinic'
    const defaults = createInitialDesignSettings(template)
    const allowed = new Set([...initialScreens.map((s) => s.kind), 'custom'])
    return {
      project: value.project.slice(0, 50),
      template,
      current: String(value.current),
      settings: {
        ...defaults,
        ...value.settings,
        accent: /^#[a-f0-9]{6}$/i.test(value.settings.accent)
          ? value.settings.accent
          : defaults.accent,
      },
      screens: value.screens
        .filter(
          (s) =>
            typeof s.name === 'string' &&
            typeof s.id === 'string' &&
            allowed.has(s.kind),
        )
        .slice(0, 50),
    }
  } catch {
    return null
  }
}
export function ShareDialog({
  data,
  name,
  onClose,
  notify,
  template = data.template ?? 'clinic',
}: {
  data: SharedPreview
  template?: ProjectTemplate
  name: string
  onClose: () => void
  notify: (s: string) => void
}) {
  const [copied, setCopied] = useState(false)
  if (!data.screens.length) {
    return (
      <Modal title={`Share ${data.project}`} onClose={onClose}>
        <div className="modal-body">
          <div className="empty-state">
            <PanelTop size={28} aria-hidden="true" />
            <h3>No screens to share yet</h3>
            <p>Add a screen in the Design workspace to create a preview link.</p>
          </div>
          <div className="modal-actions">
            <button type="button" className="primary-btn" onClick={onClose}>Done</button>
          </div>
        </div>
      </Modal>
    )
  }
  const url = createPreviewUrl({ ...data, template })
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      notify('Preview link copied to clipboard')
    } catch {
      const field = document.querySelector<HTMLInputElement>('#share-url')
      field?.select()
      notify('Select and copy the preview link')
    }
  }
  return (
    <Modal
      title={`Share ${data.project}`}
      subtitle="Invite someone to explore your interactive design."
      onClose={onClose}
    >
      <div className="modal-body">
        <div className="share-hero-icon">
          <Link2 size={23} />
        </div>
        <h3 className="share-title">A preview, ready to share.</h3>
        <p className="modal-copy">
          Anyone with this link can explore a snapshot of your screens. Your
          conversations and {template === 'clinic' ? 'patient data' : 'project notes'} are not included.
        </p>
        <div className="sharing-access">
          <Globe2 size={18} />
          <span>
            <strong>Anyone with the link</strong>
            <small>Can view the prototype</small>
          </span>
          <Eye size={15} />
        </div>
        <label className="field">
          <span>Preview link</span>
          <div className="copy-field">
            <input
              id="share-url"
              aria-label="Shareable preview link"
              readOnly
              value={url}
              onFocus={(e) => e.target.select()}
            />
            <button onClick={copy}>
              {copied ? <CheckCheck size={15} /> : <Copy size={15} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </label>
        <div className="share-owner">
          <img src="/images/avatar.jpg" alt="Workspace owner" />
          <span>
            <strong>{name}</strong>
            <small>Workspace owner</small>
          </span>
          <span className="small-tag gray">You</span>
        </div>
        <div className="modal-actions">
          <a
            className="secondary-btn"
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            Open preview <ArrowUpRight size={14} />
          </a>
          <button className="primary-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  )
}
export function StylesDialog({
  settings,
  template = 'clinic',
  onSave,
  onClose,
}: {
  settings: DesignSettings
  template?: ProjectTemplate
  onSave: (s: DesignSettings) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(settings)
  return (
    <Modal
      title="Project styles"
      subtitle={template === 'clinic'
        ? 'A shared visual language for all your clinic screens.'
        : 'Set colors and typography for your project screens.'}
      onClose={onClose}
    >
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          onSave(draft)
          onClose()
        }}
      >
        <div className="form-section-label">
          <Paintbrush size={14} />
          Accent color
        </div>
        <div className="color-choices">
          {themes.map((t) => (
            <button
              type="button"
              key={t.name}
              className={t.value === draft.accent ? 'selected' : ''}
              onClick={() => setDraft({ ...draft, accent: t.value })}
            >
              <span style={{ background: t.value }}>
                {t.value === draft.accent && <Check size={15} />}
              </span>
              {t.name}
            </button>
          ))}
        </div>
        <div className="form-section-label">
          <Type size={15} />
          Headline typography
        </div>
        <div className="type-choices">
          {(['Editorial', 'Modern'] as const).map((t) => (
            <button
              type="button"
              key={t}
              className={draft.typography === t ? 'selected' : ''}
              onClick={() => setDraft({ ...draft, typography: t })}
            >
              <strong className={t.toLowerCase()}>Aa</strong>
              <span>{t}</span>
              {draft.typography === t && <Check size={13} />}
            </button>
          ))}
        </div>
        <label className="field">
          <span>{template === 'clinic' ? 'Homepage headline' : 'Preview headline (optional)'}</span>
          <input
            required={template === 'clinic'}
            maxLength={35}
            value={draft.headline}
            onChange={(e) => setDraft({ ...draft, headline: e.target.value })}
          />
        </label>
        <div className="type-sample">
          <small>STYLE PREVIEW</small>
          <h3>
            {draft.headline || (template === 'blank' ? 'Your headline' : '')}
            <br />
            <em
              style={{
                color: draft.accent,
                fontFamily:
                  draft.typography === 'Editorial'
                    ? "'Studio Serif', Georgia, serif"
                    : 'inherit',
                fontStyle:
                  draft.typography === 'Editorial' ? 'italic' : 'normal',
              }}
            >
              {template === 'clinic' ? 'Brighter smiles.' : 'Your accent color.'}
            </em>
          </h3>
        </div>
        <div className="modal-actions">
          <button className="secondary-btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn" type="submit">
            Apply styles <Check size={14} />
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function AddScreenDialog({
  onClose,
  onAdd,
  existing,
  template = 'clinic',
}: {
  onClose: () => void
  onAdd: (name: string, kind: ScreenKind) => void
  existing: Screen[]
  template?: ProjectTemplate
}) {
  const [name, setName] = useState('')
  const [screenTemplate, setScreenTemplate] = useState('Content page')
  const nameField = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const templates: Record<string, ScreenKind> = {
    'Content page': 'custom',
    'Landing page': 'home',
    'Booking form': 'booking',
    'Patient dashboard': 'patient',
    'Admin dashboard': 'admin',
  }
  return (
    <Modal
      title="Add a screen"
      subtitle="Extend your application with a new connected screen."
      onClose={onClose}
    >
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) {
            setError('Enter a screen name.')
            nameField.current?.focus()
            return
          }
          if (
            existing.some(
              (s) => s.name.toLowerCase() === name.trim().toLowerCase(),
            )
          ) {
            setError('A screen with this name already exists.')
            nameField.current?.focus()
            return
          }
          onAdd(name.trim(), template === 'blank' ? 'custom' : templates[screenTemplate])
          onClose()
        }}
      >
        <div className="new-screen-illustration">
          <PanelTop size={34} />
          <span>
            <Plus size={13} />
          </span>
        </div>
        <label className="field">
          <span>Screen name</span>
          <input
            required
            maxLength={36}
            placeholder={template === 'clinic' ? 'e.g. Our specialists' : 'e.g. Home'}
            ref={nameField}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'screen-name-error' : undefined}
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
          />
        </label>
        {template === 'clinic' && (
          <SelectField
            label="Screen template"
            value={screenTemplate}
            options={Object.keys(templates)}
            onChange={setScreenTemplate}
          />
        )}
        {error && <p className="form-error" id="screen-name-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn">
            <Plus size={14} />
            Create screen
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function PreferencesDialog({
  preferences,
  onSave,
  onClose,
}: {
  preferences: Preferences
  onSave: (p: Preferences) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(preferences)
  return (
    <Modal
      title="Workspace preferences"
      subtitle="Make this workspace feel like your own."
      onClose={onClose}
    >
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          onSave(draft)
          onClose()
        }}
      >
        <div className="profile-edit">
          <img src="/images/avatar.jpg" alt="Your profile" />
          <div>
            <strong>Workspace profile</strong>
            <p>Local workspace owner</p>
          </div>
        </div>
        <label className="field">
          <span>Display name</span>
          <input
            required
            value={draft.name}
            maxLength={40}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        {(
          [
            [
              'grid',
              'Canvas grid',
              'Show the dot grid behind your preview.',
              Grid2X2,
            ],
            [
              'reduceMotion',
              'Reduce motion',
              'Keep transitions and animations minimal.',
              Sparkles,
            ],
          ] as const
        ).map(([key, label, desc, Icon]) => (
          <label className="toggle-field" key={key}>
            <Icon size={17} />
            <span>
              <strong>{label}</strong>
              <small>{desc}</small>
            </span>
            <input
              type="checkbox"
              checked={draft[key]}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })}
            />
            <i />
          </label>
        ))}
        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn">Save preferences</button>
        </div>
      </form>
    </Modal>
  )
}
export function NameDialog({
  type,
  onClose,
  onSave,
  existing,
}: {
  type: 'project' | 'branch'
  onClose: () => void
  onSave: (name: string) => void
  existing: string[]
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  return (
    <Modal
      title={`Create a ${type}`}
      subtitle={
        type === 'project'
          ? 'Start a fresh workspace.'
          : 'Explore a variation without changing your current design.'
      }
      onClose={onClose}
    >
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          const value = name.trim()
          if (!value) return
          if (existing.includes(value)) {
            setError(`This ${type} already exists.`)
            return
          }
          onSave(value)
          onClose()
        }}
      >
        <label className="field">
          <span>{type === 'project' ? 'Project' : 'Branch'} name</span>
          <input
            required
            maxLength={40}
            placeholder={
              type === 'project'
                ? 'e.g. My project'
                : 'e.g. design-exploration'
            }
            pattern={type === 'branch' ? '[a-zA-Z0-9_\\x2d\\x2f]+' : undefined}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
          />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="modal-actions">
          <button className="secondary-btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn">
            Create {type}
            <ArrowRight size={14} />
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function PreviewBanner({ project }: { project: string }) {
  return (
    <div className="shared-banner">
      <div>
        <span className="soft-icon">
          <Eye size={15} />
        </span>
        <strong>{project}</strong>
        <ChevronRight size={13} />
        Shared design preview
      </div>
      <a className="secondary-btn small-btn" href={window.location.pathname}>
        Open workspace <ArrowUpRight size={12} />
      </a>
    </div>
  )
}
