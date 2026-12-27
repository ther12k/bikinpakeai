import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Frame,
  Layers2,
  Maximize2,
  Monitor,
  MousePointer2,
  Palette,
  PanelLeft,
  Plus,
  Smartphone,
  Sparkles,
  Tablet,
  X,
} from 'lucide-react'
import {
  screenIcons,
  type DesignSettings,
  type Device,
  type ProjectTemplate,
  type Screen,
  type ScreenKind,
} from '../model'
import { BrowserChrome, Dropdown, IconButton, MenuItem, Modal } from './UI'
import { MiniPreview, ScreenPreview } from './ClinicPreview'
import { AgentPanel } from './AgentPanel'
import { StarterPreviewSession } from './StarterPreview'
import {
  designStarters,
  starterCopyFor,
  type StarterApplyMode,
  type StarterId,
} from '../design-starters'

type Props = {
  project: string
  starterSessionKey?: string
  template?: ProjectTemplate
  screens: Screen[]
  current: string
  onSelect: (id: string) => void
  settings: DesignSettings
  onAdd: () => void
  onStyles: () => void
  onRequest: (text: string) => string
  onApplyStarter: (starterId: StarterId, mode: StarterApplyMode) => void
}
export function DesignWorkspace({
  project,
  starterSessionKey = project,
  template = 'clinic',
  screens,
  current,
  onSelect,
  settings,
  onAdd,
  onStyles,
  onRequest,
  onApplyStarter,
}: Props) {
  const [device, setDevice] = useState<Device>('Desktop')
  const [zoom, setZoom] = useState('Fit')
  const [fullscreen, setFullscreen] = useState(false)
  const [filmPage, setFilmPage] = useState(0)
  const [mobileTab, setMobileTab] = useState('Canvas')
  const [inspect, setInspect] = useState(false)
  const [startersOpen, setStartersOpen] = useState(false)
  const screen =
    screens.find((s) => s.id === current) || screens[0]
  const hasScreen = Boolean(screen)
  const hadScreen = useRef(hasScreen)
  const canvasCaption = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const addedFirstScreen = hasScreen && !hadScreen.current
    hadScreen.current = hasScreen
    if (!addedFirstScreen || template !== 'blank') return
    setMobileTab('Canvas')
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) canvasCaption.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [hasScreen, template])
  const previewName = project.toLowerCase().replace(/[^a-z0-9]/g, '') || 'preview'
  const order = [
    'home',
    'booking',
    'patient',
    'admin',
    'success',
    'login',
    'detail',
    'treatment',
  ]
  const ordered = [...screens].sort(
    (a, b) =>
      (order.indexOf(a.id) < 0 ? 100 : order.indexOf(a.id)) -
      (order.indexOf(b.id) < 0 ? 100 : order.indexOf(b.id)),
  )
  const currentFilmPage = Math.floor(
    Math.max(
      0,
      ordered.findIndex((s) => s.id === screen?.id),
    ) / 4,
  )
  useEffect(() => {
    setFilmPage(currentFilmPage)
  }, [currentFilmPage])
  const select = (id: string) => {
    onSelect(id)
    setFilmPage(
      Math.floor(
        Math.max(
          0,
          ordered.findIndex((s) => s.id === id),
        ) / 4,
      ),
    )
    setMobileTab('Canvas')
  }
  const navigate = (kind: ScreenKind) => {
    const s = screens.find((s) => s.kind === kind)
    if (s) select(s.id)
  }
  const starterCopy = screen ? starterCopyFor(screens, screen) : undefined
  const starterScreenVisit = useMemo(() => ({}), [screen?.id, screen?.variant, starterSessionKey])
  const navigateVariant = (variant: string) => {
    const sibling = starterCopy?.find((candidate) => candidate.variant === variant)
    if (sibling) select(sibling.id)
  }
  const devices = [
    ['Desktop', Monitor],
    ['Tablet', Tablet],
    ['Mobile', Smartphone],
  ] as const
  const deviceControl = (name: string) => (
    <div className="device-control" role="group" aria-label={name}>
      {devices.map(([d, Icon]) => (
        <button
          key={d}
          title={`${d} preview`}
          aria-pressed={device === d}
          className={device === d ? 'selected' : ''}
          onClick={() => setDevice(d)}
        >
          <Icon size={14} />
          <span>{d}</span>
        </button>
      ))}
    </div>
  )
  const browser = (screen: Screen, expanded: boolean) => (
    <div
      className={`preview-browser preview-${device.toLowerCase()} ${expanded ? 'expanded' : ''} ${inspect ? 'inspecting' : ''}`}
      style={{
        width:
          device === 'Mobile'
            ? '310px'
            : device === 'Tablet'
              ? '78%'
              : zoom === '75%'
                ? '75%'
                : zoom === '90%'
                  ? '90%'
                  : '100%',
      }}
    >
      <BrowserChrome
        address={`${previewName}.app${screen.kind === 'home' ? '' : '/' + screen.id}`}
        trailing={
          <button
            aria-label={
              expanded ? 'Close expanded preview' : 'Open expanded preview'
            }
            onClick={() => setFullscreen(!expanded)}
          >
            {expanded ? <X size={10} /> : <ArrowUpRight size={11} />}
          </button>
        }
      />
      <div className="preview-scroll" key={screen.id}>
        <ScreenPreview
          template={template}
          key={screen.id}
          project={project}
          settings={settings}
          screen={screen}
          device={device}
          navigate={navigate}
          navigateVariant={navigateVariant}
          starterCopyId={starterCopy?.[0].id}
          starterScreenVisit={starterScreenVisit}
        />
      </div>
    </div>
  )
  return (
    <StarterPreviewSession sessionKey={starterSessionKey}>
      <div className="workspace-switcher">
        {(
          [
            ['Screens', PanelLeft],
            ['Canvas', Monitor],
            ['Agent', Sparkles],
          ] as const
        ).map(([tab, Icon]) => (
          <button
            key={tab}
            className={mobileTab === tab ? 'selected' : ''}
            onClick={() => setMobileTab(tab)}
          >
            <Icon size={14} />
            {tab}
          </button>
        ))}
      </div>
      <div
        className={`design-grid workspace-grid mobile-${mobileTab.toLowerCase()}`}
      >
        <aside className="panel screens-panel">
          <div className="panel-heading">
            <h2>Screens</h2>
            <span className="count-tag">{screens.length}</span>
            <IconButton
              icon={Plus}
              size={15}
              label="Add a screen"
              className="push-right bordered-icon"
              onClick={onAdd}
            />
          </div>
          <div className="screen-list">
            <div className="section-eyebrow">APPLICATION</div>
            {!screen && <p className="dp-empty">No screens yet.</p>}
            {screens.map((s) => {
              const Icon = screenIcons[s.kind]
              return (
                <button
                  key={s.id}
                  className={`screen-item ${s.id === screen?.id ? 'selected' : ''}`}
                  onClick={() => select(s.id)}
                >
                  <Icon size={16} strokeWidth={1.65} />
                  <span>{s.name}</span>
                  {s.id === screen?.id && (
                    <span className="selected-screen-dot" />
                  )}
                </button>
              )
            })}
          </div>
          <div className="screen-panel-bottom">
            <div className="section-eyebrow">DESIGN LIBRARY</div>
            <button className="style-shortcut" onClick={() => setStartersOpen(true)}>
              <span className="style-icon">
                <Layers2 size={17} />
              </span>
              <span>
                <strong>Design starters</strong>
                <small>UMKM, booking, dashboard</small>
              </span>
              <ChevronRight size={14} />
            </button>
            <button className="style-shortcut" onClick={onStyles}>
              <span className="style-icon">
                <Palette size={17} />
              </span>
              <span>
                <strong>Project styles</strong>
                <small>Colors & typography</small>
              </span>
              <ChevronRight size={14} />
            </button>
            <div className="palette-strip">
              <i style={{ background: settings.accent }} />
              <i style={{ background: '#a99ad9' }} />
              <i style={{ background: '#24334b' }} />
              <i style={{ background: '#bdd2e1' }} />
              <i style={{ background: '#e7e3de' }} />
            </div>
          </div>
        </aside>
        <section className="panel canvas-panel">
          {screen ? (
            <>
              <div className="canvas-toolbar">
                {deviceControl('Preview device')}
                <div className="canvas-zoom-tools">
                  <Dropdown
                    align="right"
                    label="Preview zoom"
                    className="zoom-button"
                    trigger={
                      <>
                        {zoom === 'Fit' ? 'Fit' : zoom}
                        <ChevronDown size={11} />
                      </>
                    }
                  >
                    {(close) => (
                      <>
                        <div className="menu-label">CANVAS ZOOM</div>
                        {['Fit', '90%', '75%'].map((z) => (
                          <MenuItem
                            key={z}
                            selected={z === zoom}
                            onClick={() => {
                              setZoom(z)
                              close()
                            }}
                          >
                            {z === 'Fit' ? 'Fit to canvas' : z}
                          </MenuItem>
                        ))}
                      </>
                    )}
                  </Dropdown>
                  <i />
                  <IconButton
                    icon={Maximize2}
                    label="Expand preview"
                    size={15}
                    onClick={() => setFullscreen(true)}
                  />
                </div>
              </div>
              <div className="canvas-surface">
                <div className="canvas-caption">
                  <span ref={canvasCaption} tabIndex={-1}>
                    <Frame size={11} aria-hidden="true" />
                    {screen.name}
                  </span>
                  <span className="preview-live">
                    <i />
                    Simulated preview
                  </span>
                </div>
                <div className="browser-position">{browser(screen, false)}</div>
                <div className="canvas-dimensions">
                  <span>
                    {device === 'Desktop'
                      ? '1440'
                      : device === 'Tablet'
                        ? '768'
                        : '390'}{' '}
                    <span>×</span>{' '}
                    {device === 'Desktop'
                      ? '900'
                      : device === 'Tablet'
                        ? '1024'
                        : '844'}
                  </span>
                  {template === 'clinic' && (
                    <button
                      className={inspect ? 'active' : ''}
                      title="Toggle layout outlines"
                      aria-label="Toggle layout outlines"
                      aria-pressed={inspect}
                      onClick={() => setInspect(!inspect)}
                    >
                      <MousePointer2 size={11} />
                      {inspect ? 'Outlines on' : 'Inspect'}
                    </button>
                  )}
                </div>
              </div>
              <div className="filmstrip">
                <div className="filmstrip-heading">
                  <span>Screen overview</span>
                  <div>
                    <span>
                      {filmPage + 1} / {Math.ceil(screens.length / 4)}
                    </span>
                    <IconButton
                      icon={ChevronLeft}
                      size={12}
                      label="Previous screen previews"
                      disabled={filmPage === 0}
                      onClick={() => setFilmPage((p) => p - 1)}
                    />
                    <IconButton
                      icon={ChevronRight}
                      size={12}
                      label="Next screen previews"
                      disabled={filmPage >= Math.ceil(screens.length / 4) - 1}
                      onClick={() => setFilmPage((p) => p + 1)}
                    />
                  </div>
                </div>
                <div className="thumbnail-row">
                  {ordered.slice(filmPage * 4, (filmPage + 1) * 4).map((s) => (
                    <button
                      className={`thumbnail ${s.id === screen?.id ? 'selected' : ''}`}
                      key={s.id}
                      onClick={() => select(s.id)}
                    >
                      <div className="thumb-frame">
                        <MiniPreview
                          template={template}
                          kind={s.kind}
                          accent={settings.accent}
                          project={project}
                          headline={settings.headline}
                          name={s.name}
                          screen={s}
                        />
                        {s.id === screen?.id && (
                          <span className="thumb-check">
                            <Check size={8} strokeWidth={3} />
                          </span>
                        )}
                      </div>
                      <span className="thumb-label">
                        {s.kind === 'home' ? 'Home' : s.name}
                      </span>
                    </button>
                  ))}
                  <button className="thumbnail add-thumbnail" onClick={onAdd}>
                    <div className="thumb-frame">
                      <Plus size={18} strokeWidth={1.3} />
                    </div>
                    <span className="thumb-label">Add screen</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="canvas-surface">
              <div className="browser-position">
                <div className="empty-state">
                  <Frame size={28} aria-hidden="true" />
                  <h3>No screens yet</h3>
                  <p>
                    Start from a design starter — five ready screens with
                    working simulated interactions — or add a blank screen.
                  </p>
                  <div className="modal-actions">
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => setStartersOpen(true)}
                    >
                      <Layers2 size={14} aria-hidden="true" />
                      Browse design starters
                    </button>
                    <button type="button" className="secondary-btn" onClick={onAdd}>
                      <Plus size={14} aria-hidden="true" />
                      Add blank screen
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
        <AgentPanel
          mode="Design"
          template={template}
          project={project}
          screens={screens}
          onRequest={onRequest}
        />
      </div>
      {fullscreen && screen && (
        <Modal
          title={screen.name}
          subtitle={`${project} / Interactive preview`}
          wide
          onClose={() => setFullscreen(false)}
        >
          <div className="expanded-toolbar">
            {deviceControl('Expanded preview device')}
            <span>
              <Layers2 size={13} /> {screens.length} screens
            </span>
          </div>
          <div className="expanded-canvas">{browser(screen, true)}</div>
        </Modal>
      )}
      {startersOpen && (
        <StarterGallery
          project={project}
          existingCount={screens.length}
          onClose={() => setStartersOpen(false)}
          onApply={(starterId, mode) => {
            onApplyStarter(starterId, mode)
            setStartersOpen(false)
            setMobileTab('Canvas')
          }}
        />
      )}
    </StarterPreviewSession>
  )
}

function StarterGallery({
  project,
  existingCount,
  onClose,
  onApply,
}: {
  project: string
  existingCount: number
  onClose: () => void
  onApply: (starterId: StarterId, mode: StarterApplyMode) => void
}) {
  const [confirmReplace, setConfirmReplace] = useState<StarterId | null>(null)
  return (
    <Modal
      title="Design starters"
      subtitle={`${project} / Simulated previews with sample data`}
      wide
      onClose={onClose}
    >
      <div className="modal-body starter-gallery">
        <p className="starter-gallery-note">
          Each starter copies five screens into this project — the starter
          itself stays unchanged, and your copies are yours to edit.
          {existingCount > 0
            ? ` This project already has ${existingCount} screen${existingCount === 1 ? '' : 's'}: adding keeps them and your project styles; replacing changes both after you confirm.`
            : ' Applying also sets the starter accent color, typography, and headline; change them anytime in Project styles.'}
        </p>
        <div className="starter-gallery-grid">
          {designStarters.map((starter) => (
            <article
              key={starter.id}
              className="starter-card"
              style={
                { '--starter-card-accent': starter.settings.accent } as CSSProperties
              }
            >
              <h3>{starter.name}</h3>
              <span className="starter-tagline">{starter.tagline}</span>
              <p>{starter.description}</p>
              <ul>
                {starter.screens.map((screen) => (
                  <li key={screen.variant}>
                    <Check size={13} aria-hidden="true" />
                    <span>
                      {screen.name}
                      <small>{screen.summary}</small>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="starter-card-actions">
                {confirmReplace === starter.id ? (
                  <div className="starter-confirm" role="alert">
                    <span>
                      Replace all {existingCount} existing screen
                      {existingCount === 1 ? '' : 's'} with this starter?
                      This also replaces the project’s accent color, typography, and headline.
                      This cannot be undone from here.
                    </span>
                    <span className="starter-confirm-actions">
                      <button
                        type="button"
                        className="starter-confirm-danger"
                        onClick={() => onApply(starter.id, 'replace')}
                      >
                        Yes, replace screens
                      </button>
                      <button
                        type="button"
                        className="starter-replace-btn"
                        onClick={() => setConfirmReplace(null)}
                      >
                        Keep my screens
                      </button>
                    </span>
                  </div>
                ) : existingCount === 0 ? (
                  <button
                    type="button"
                    className="starter-apply-btn"
                    onClick={() => onApply(starter.id, 'append')}
                  >
                    <Plus size={14} aria-hidden="true" />
                    Use this starter
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="starter-apply-btn"
                      onClick={() => onApply(starter.id, 'append')}
                    >
                      <Plus size={14} aria-hidden="true" />
                      Add {starter.screens.length} screens
                    </button>
                    <button
                      type="button"
                      className="starter-replace-btn"
                      onClick={() => setConfirmReplace(starter.id)}
                    >
                      Replace existing screens…
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      </div>
    </Modal>
  )
}
