import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  Database,
  Focus,
  GitFork,
  Hand,
  HeartPulse,
  Lightbulb,
  Minus,
  Plus,
  Settings,
  ShieldCheck,
  UsersRound,
  Workflow,
} from 'lucide-react'
import type { ProjectTemplate } from '../../model'
import {
  planBranchesFor,
  type BranchId,
  type PlanFlow,
  type PlanRequirement,
  type ProjectPlan,
} from '../../planning'
import { IconButton, Tooth } from '../UI'

const WORLD_WIDTH = 1250
type MapTransform = { x: number; y: number; scale: number }
const basePositions = [
  { x: 305, y: 150, side: 'left' },
  { x: 765, y: 150, side: 'right' },
  { x: 305, y: 435, side: 'left' },
  { x: 765, y: 435, side: 'right' },
] as const
const branchIcons = {
  patients: UsersRound,
  appointments: CalendarDays,
  records: HeartPulse,
  clinic: ShieldCheck,
  experience: UsersRound,
  features: Workflow,
  data: Database,
  operations: Settings,
}
type Props = {
  project: string
  template: ProjectTemplate
  plan: ProjectPlan
  onAdd: (branch: BranchId, trigger: HTMLButtonElement) => void
  onEditRequirement: (r: PlanRequirement, trigger: HTMLButtonElement) => void
  onEditFlow: (f: PlanFlow, trigger: HTMLButtonElement) => void
  onEditOverview: (trigger: HTMLButtonElement) => void
}
export function MindMap({
  project,
  template,
  plan,
  onAdd,
  onEditRequirement,
  onEditFlow,
  onEditOverview,
}: Props) {
  const planBranches = planBranchesFor(template)
  const branchCount = (id: BranchId) =>
    plan.requirements.filter((r) => r.branch === id).length +
    plan.flows.filter((f) => f.branch === id).length
  const extraHeight = (start: number) =>
    Math.max(0, Math.max(...planBranches.slice(start, start + 2).map((b) => branchCount(b.id))) - 4) * 64
  const topExtra = extraHeight(0)
  const bottomExtra = extraHeight(2)
  const worldHeight = 620 + topExtra + bottomExtra
  const rootY = 310 + topExtra / 2 + bottomExtra / 2
  const positionFor = (index: number) => ({
    ...basePositions[index],
    y: basePositions[index].y + (index < 2 ? topExtra / 2 : topExtra + bottomExtra / 2),
  })
  const viewport = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const [transform, setTransform] = useState<MapTransform>({ x: 0, y: 0, scale: 0.7 })
  const [ready, setReady] = useState(false)
  const [collapsed, setCollapsed] = useState<BranchId[]>([])
  const [panning, setPanning] = useState(false)
  const drag = useRef<{
    x: number
    y: number
    startX: number
    startY: number
  } | null>(null)
  const revealNode = useCallback((next: MapTransform, node: Element | null) => {
    const canvas = viewport.current
    if (!canvas || !(node instanceof HTMLButtonElement) || !world.current?.contains(node)) return next
    const worldRect = world.current.getBoundingClientRect()
    const nodeRect = node.getBoundingClientRect()
    const { width, height } = canvas.getBoundingClientRect()
    const ratio = next.scale / (worldRect.width / WORLD_WIDTH)
    const left = next.x + (nodeRect.left - worldRect.left) * ratio
    const top = next.y + (nodeRect.top - worldRect.top) * ratio
    const inset = 12
    const dx = Math.max(0, inset - left) - Math.max(0, left + nodeRect.width * ratio + inset - width)
    const dy = Math.max(0, inset - top) - Math.max(0, top + nodeRect.height * ratio + inset - height)
    return dx || dy ? { ...next, x: next.x + dx, y: next.y + dy } : next
  }, [])
  const fit = useCallback(
    (mobileDetail = false) => {
      if (!viewport.current) return
      const { width, height } = viewport.current.getBoundingClientRect()
      const fitted = Math.min(
        (width - 40) / WORLD_WIDTH,
        (height - 70) / worldHeight,
        1.15,
      )
      const scale = Math.max(
        0.2,
        mobileDetail && width < 620 ? Math.max(0.45, fitted) : fitted,
      )
      const next = {
        scale,
        x: (width - WORLD_WIDTH * scale) / 2,
        y: (height - worldHeight * scale) / 2,
      }
      setTransform(revealNode(next, document.activeElement))
      setReady(true)
    },
    [revealNode, worldHeight],
  )
  useEffect(() => {
    const observer = new ResizeObserver(() =>
      fit(window.matchMedia('(max-width: 860px)').matches),
    )
    if (viewport.current) observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [fit])
  const zoom = (delta: number) => {
    if (!viewport.current) return
    const { width, height } = viewport.current.getBoundingClientRect()
    setTransform((t) => {
      const scale = Math.min(1.5, Math.max(0.25, t.scale + delta))
      const ratio = scale / t.scale
      return {
        scale,
        x: width / 2 - (width / 2 - t.x) * ratio,
        y: height / 2 - (height / 2 - t.y) * ratio,
      }
    })
  }
  const startPan = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button') || event.button !== 0)
      return
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      startX: transform.x,
      startY: transform.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setPanning(true)
  }
  const endPan = () => {
    drag.current = null
    setPanning(false)
  }
  const movePan = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    const d = drag.current
    setTransform((t) => ({
      ...t,
      x: d.startX + event.clientX - d.x,
      y: d.startY + event.clientY - d.y,
    }))
  }
  return (
    <>
    <div
      className={`mindmap-viewport ${panning ? 'is-panning' : ''}`}
      ref={viewport}
      onPointerDown={startPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onFocusCapture={(event) => setTransform(revealNode(transform, event.target))}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        const delta = e.shiftKey ? 80 : 30
        if (
          ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
        ) {
          e.preventDefault()
          setTransform((t) => ({
            ...t,
            x:
              t.x +
              (e.key === 'ArrowLeft'
                ? delta
                : e.key === 'ArrowRight'
                  ? -delta
                  : 0),
            y:
              t.y +
              (e.key === 'ArrowUp'
                ? delta
                : e.key === 'ArrowDown'
                  ? -delta
                  : 0),
          }))
        }
        if (e.key === '+' || e.key === '=') zoom(0.1)
        if (e.key === '-') zoom(-0.1)
        if (e.key === '0') fit()
      }}
      tabIndex={0}
      role="region"
      aria-label="Interactive product mind map. Drag to pan, use the zoom controls, or select an idea to edit it."
    >
      <div className="mindmap-caption">
        <span>
          <Lightbulb size={12} />A little clarity, before you create.
        </span>
        <span>PRODUCT MIND MAP</span>
      </div>
      <div
        ref={world}
        className={`mindmap-world ${ready ? 'ready' : ''}`}
        style={{
          width: WORLD_WIDTH,
          height: worldHeight,
          transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
        }}
      >
        <svg
          className="mindmap-connections"
          width={WORLD_WIDTH}
          height={worldHeight}
          aria-hidden="true"
        >
          {planBranches.map((b, index) => {
            const p = positionFor(index)
            const right = p.side === 'right'
            const rootX = right ? 720 : 530
            const branchX = right ? p.x : p.x + 180
            const middleX = (rootX + branchX) / 2
            const items = [
              ...plan.requirements
                .filter((r) => r.branch === b.id)
                .map((r) => ({ id: r.id })),
              ...plan.flows
                .filter((f) => f.branch === b.id)
                .map((f) => ({ id: f.id })),
            ]
            return (
              <g key={b.id} stroke={b.color} fill="none">
                <path
                  className="mindmap-main-path"
                  d={`M ${rootX} ${rootY} C ${middleX} ${rootY}, ${middleX} ${p.y + 28}, ${branchX} ${p.y + 28}`}
                />
                {!collapsed.includes(b.id) &&
                  items.map((item, i) => {
                    const leafY = p.y + 28 + (i - (items.length - 1) / 2) * 64
                    const sx = right ? p.x + 180 : p.x
                    const ex = right ? 1010 : 240
                    return (
                      <path
                        key={item.id}
                        className="mindmap-leaf-path"
                        d={`M ${sx} ${p.y + 28} C ${(sx + ex) / 2} ${p.y + 28}, ${(sx + ex) / 2} ${leafY}, ${ex} ${leafY}`}
                      />
                    )
                  })}
              </g>
            )
          })}
        </svg>
        <button
          className="mindmap-root"
          style={{ left: 530, top: rootY - 45 }}
          data-planning-trigger="map-overview"
          onClick={(event) => onEditOverview(event.currentTarget)}
        >
          <span className="mindmap-root-icon">
            {template === 'clinic' ? <Tooth size={23} /> : <GitFork size={21} />}
          </span>
          <small>THE BIG PICTURE</small>
          <strong>{project}</strong>
          <span>{template === 'clinic' ? 'Your digital clinic, connected.' : 'Edit the product overview'}</span>
          <i className="root-port left" />
          <i className="root-port right" />
        </button>
        {planBranches.map((branch, branchIndex) => {
          const p = positionFor(branchIndex)
          const Icon = branchIcons[branch.id]
          const closed = collapsed.includes(branch.id)
          const requirements = plan.requirements.filter(
            (r) => r.branch === branch.id,
          )
          const flows = plan.flows.filter((f) => f.branch === branch.id)
          const items = [
            ...requirements.map((r) => ({
              id: r.id,
              text: r.text,
              type: 'requirement' as const,
              value: r,
            })),
            ...flows.map((f) => ({
              id: f.id,
              text: f.name,
              type: 'flow' as const,
              value: f,
            })),
          ]
          const theme = {
            '--branch-color': branch.color,
            '--branch-soft': branch.soft,
            '--branch-delay': `${branchIndex * 65}ms`,
          } as CSSProperties
          return (
            <div
              key={branch.id}
              style={theme}
              className={`mindmap-branch-group ${closed ? 'collapsed' : ''}`}
            >
              <div
                className={`mindmap-branch-node branch-${p.side}`}
                style={{ left: p.x, top: p.y }}
              >
                <button
                  className="branch-main-button"
                  aria-expanded={!closed}
                  aria-label={`${closed ? 'Expand' : 'Collapse'} ${branch.name}`}
                  onClick={() =>
                    setCollapsed((old) =>
                      closed
                        ? old.filter((id) => id !== branch.id)
                        : [...old, branch.id],
                    )
                  }
                >
                  <span className="branch-node-icon">
                    <Icon size={18} strokeWidth={1.65} />
                  </span>
                  <span>
                    <strong>{branch.name}</strong>
                    <small>{items.length} connected ideas</small>
                  </span>
                  <ChevronDown size={12} className={closed ? 'closed' : ''} />
                </button>
                <button
                  className="branch-add-button"
                  aria-label={`Add idea to ${branch.name}`}
                  title="Add a connected idea"
                  data-planning-trigger={`map-branch-${branch.id}`}
                  onClick={(event) => {
                    setCollapsed((old) => old.filter((id) => id !== branch.id))
                    onAdd(branch.id, event.currentTarget)
                  }}
                >
                  <Plus size={11} />
                </button>
              </div>
              {!closed &&
                items.map((item, i) => (
                  <button
                    className={`mindmap-leaf leaf-${item.type}`}
                    style={{
                      left: p.side === 'right' ? 1010 : 30,
                      top: p.y + 28 + (i - (items.length - 1) / 2) * 64 - 27,
                    }}
                    key={item.id}
                    data-planning-trigger={`map-${item.type}-${item.id}`}
                    onClick={(event) =>
                      item.type === 'requirement'
                        ? onEditRequirement(item.value as PlanRequirement, event.currentTarget)
                        : onEditFlow(item.value as PlanFlow, event.currentTarget)
                    }
                  >
                    <span className="leaf-type-icon">
                      {item.type === 'flow' ? <Workflow size={13} /> : <i />}
                    </span>
                    <span>{item.text}</span>
                    {item.type === 'requirement' &&
                      (item.value as PlanRequirement).priority === 'High' && (
                        <span className="leaf-priority" title="High priority" />
                      )}
                  </button>
                ))}
            </div>
          )
        })}
      </div>
      <div className="mindmap-bottom-tools">
        <span className="mindmap-pan-hint">
          <Hand size={12} />
          Drag to explore <i />
          Click an idea to edit
        </span>
        <div className="mindmap-zoom">
          <IconButton
            icon={Minus}
            label="Zoom out mind map"
            size={14}
            disabled={transform.scale <= 0.25}
            onClick={() => zoom(-0.1)}
          />
          <button
            className="mindmap-zoom-value"
            title="Reset zoom to 100%"
            onClick={() => {
              if (viewport.current) {
                const { width, height } =
                  viewport.current.getBoundingClientRect()
                setTransform({
                  scale: 1,
                  x: (width - WORLD_WIDTH) / 2,
                  y: (height - worldHeight) / 2,
                })
              }
            }}
          >
            {Math.round(transform.scale * 100)}%
          </button>
          <IconButton
            icon={Plus}
            label="Zoom in mind map"
            size={14}
            disabled={transform.scale >= 1.5}
            onClick={() => zoom(0.1)}
          />
          <span />
          <IconButton
            icon={Focus}
            label="Fit mind map to canvas"
            size={16}
            onClick={() => fit()}
          />
        </div>
      </div>
      <span className="mindmap-mobile-hint">
        <ArrowRight size={10} />
        Pan to follow your ideas
      </span>
    </div>
    {/* Unscaled phone list: the canvas transform shrinks map targets below
        touch size, so phones get full-size rows for the same actions. */}
    <nav className="mindmap-mobile-list" aria-label="Product ideas list">
      {planBranches.map((branch) => {
        const requirements = plan.requirements.filter(
          (r) => r.branch === branch.id,
        )
        const flows = plan.flows.filter((f) => f.branch === branch.id)
        return (
          <section key={branch.id} className="mindmap-mobile-branch">
            <div className="mindmap-mobile-branch-head">
              <strong>{branch.name}</strong>
              <button
                className="secondary-btn"
                aria-label={`Add idea to ${branch.name}`}
                data-planning-trigger={`list-branch-${branch.id}`}
                onClick={(event) => onAdd(branch.id, event.currentTarget)}
              >
                <Plus size={14} /> Add
              </button>
            </div>
            {requirements.map((r) => (
              <button
                key={r.id}
                className="mindmap-mobile-item"
                data-planning-trigger={`list-requirement-${r.id}`}
                onClick={(event) => onEditRequirement(r, event.currentTarget)}
              >
                {r.text}
              </button>
            ))}
            {flows.map((f) => (
              <button
                key={f.id}
                className="mindmap-mobile-item"
                data-planning-trigger={`list-flow-${f.id}`}
                onClick={(event) => onEditFlow(f, event.currentTarget)}
              >
                {f.name}
              </button>
            ))}
          </section>
        )
      })}
    </nav>
    </>
  )
}
