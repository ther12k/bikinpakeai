import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  GitFork,
  Monitor,
  Pencil,
  Plus,
  Smartphone,
  Tablet,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import { makeId, useStored, type ProjectTemplate, type Screen } from '../../model'
import { projectKey } from '../../storage-keys'
import {
  planBranchesFor,
  scopeNames,
  type PlanRequirement,
  type ProjectPlan,
} from '../../planning'
import { IconButton, Tooth } from '../UI'

/* ---------- Inline editing primitives ---------- */

function InlineText({
  value,
  onSave,
  multiline = false,
  className = '',
  placeholder = 'Click to edit…',
  label,
}: {
  value: string
  onSave: (v: string) => void
  multiline?: boolean
  className?: string
  placeholder?: string
  label?: string
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])
  const commit = () => {
    const v = draft.trim()
    if (v && v !== value) onSave(v)
    setEditing(false)
  }
  if (editing) {
    const shared = {
      ref: inputRef,
      value: draft,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => setDraft(e.target.value),
      onBlur: commit,
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !multiline) commit()
        if (e.key === 'Escape') {
          setDraft(value)
          setEditing(false)
        }
      },
      'aria-label': label || 'Edit text',
      className: 'inline-editor-input',
    }
    return multiline ? <textarea {...shared} rows={4} /> : <input {...shared} />
  }
  return (
    <button
      type="button"
      className={`inline-edit ${className}`}
      title="Click to edit"
      aria-label={label || `Edit: ${value}`}
      onClick={() => {
        setDraft(value)
        setEditing(true)
      }}
    >
      <span>{value || placeholder}</span>
      <Pencil size={11} className="inline-edit-pencil" />
    </button>
  )
}

/* ---------- Section wrapper ---------- */

function PlanSection({
  id,
  num,
  title,
  hint,
  action,
  children,
}: {
  id: string
  num: string
  title: string
  hint?: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section id={id} className="dp-section" aria-label={title}>
      <header className="dp-section-head">
        <span className="dp-num">{num}</span>
        <div>
          <h3>{title}</h3>
          {hint && <p>{hint}</p>}
        </div>
        {action && <div className="dp-section-action">{action}</div>}
      </header>
      {children}
    </section>
  )
}

/* ---------- Block diagram ---------- */

type Block = { id: string; label: string; note: string }
function BlockDiagram({
  project,
  screens,
}: {
  project: string
  screens: Screen[]
}) {
  const [actors, setActors] = useStored<Block[]>(projectKey('diagram-actors', project), [
    { id: 'patients', label: 'Patients', note: 'Book & manage visits' },
    { id: 'staff', label: 'Clinic staff', note: 'Manage the schedule' },
    { id: 'dentists', label: 'Dentists', note: 'Record treatments' },
  ])
  const [appBlocks, setAppBlocks] = useStored<Block[]>(
    projectKey('diagram-app', project),
    [
      {
        id: 'ui',
        label: 'Clinic UI',
        note: `${screens.length} connected screens`,
      },
      {
        id: 'logic',
        label: 'App logic & state',
        note: 'Booking, records, flows',
      },
      {
        id: 'system',
        label: 'Design system',
        note: 'Shared styles & components',
      },
    ],
  )
  const [infra, setInfra] = useStored<Block[]>(projectKey('diagram-infra', project), [
    { id: 'storage', label: 'Browser storage', note: 'Local workspace data' },
    { id: 'api', label: 'Clinic API', note: 'Future integration' },
    { id: 'notify', label: 'Notifications', note: 'Future integration' },
  ])
  const update = (
    list: Block[],
    set: (b: Block[]) => void,
    id: string,
    label: string,
  ) => set(list.map((b) => (b.id === id ? { ...b, label } : b)))
  const Node = ({
    block,
    list,
    set,
    tone = '',
  }: {
    block: Block
    list: Block[]
    set: (b: Block[]) => void
    tone?: string
  }) => (
    <div className={`bd-node ${tone}`}>
      <InlineText
        value={block.label}
        label={`Rename ${block.label}`}
        onSave={(v) => update(list, set, block.id, v)}
      />
      <span>{block.note}</span>
    </div>
  )
  return (
    <div
      className="block-diagram"
      role="img"
      aria-label={`System block diagram for ${project}`}
    >
      <div className="bd-row bd-actors">
        {actors.map((a) => (
          <Node
            key={a.id}
            block={a}
            list={actors}
            set={setActors}
            tone="actor"
          />
        ))}
      </div>
      <div className="bd-arrow" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="bd-app">
        <div className="bd-app-head">
          <Tooth size={15} />
          <InlineText
            value={`${project} web app`}
            label="Rename the application block"
            onSave={() => {}}
          />
          <span className="small-tag purple">Single-page application</span>
        </div>
        <div className="bd-app-grid">
          {appBlocks.map((b) => (
            <Node key={b.id} block={b} list={appBlocks} set={setAppBlocks} />
          ))}
        </div>
      </div>
      <div className="bd-arrow" aria-hidden="true">
        <i />
        <i className="dashed" />
        <i className="dashed" />
      </div>
      <div className="bd-row bd-infra">
        {infra.map((b, i) => (
          <Node
            key={b.id}
            block={b}
            list={infra}
            set={setInfra}
            tone={i === 0 ? 'storage' : 'future'}
          />
        ))}
      </div>
      <p className="bd-caption">
        Solid lines are in scope for this workspace; dashed blocks mark future
        integrations. Click any block to rename it.
      </p>
    </div>
  )
}

/* ---------- Sequence diagram ---------- */

function SequenceDiagram({
  project,
  template,
  plan,
  onChange,
}: {
  project: string
  template: ProjectTemplate
  plan: ProjectPlan
  onChange: (p: ProjectPlan) => void
}) {
  const [flowId, setFlowId] = useState(plan.flows[0]?.id || '')
  const flow = plan.flows.find((f) => f.id === flowId) || plan.flows[0]
  const steps = flow
    ? flow.steps
        .split('>')
        .map((s) => s.trim())
        .filter(Boolean)
    : []
  if (!flow)
    return <p className="dp-empty">Add a user flow to see its sequence.</p>
  const lifelines =
    template === 'clinic'
      ? ['Patient', `${project} app`, 'Workspace data']
      : ['User', `${project} app`]
  const messages: {
    from: number
    to: number
    text: string
    dashed?: boolean
    stepIndex?: number
  }[] = [
    ...steps.map((s, i) => ({ from: 0, to: 1, text: s, stepIndex: i })),
    ...(template === 'clinic'
      ? [
          {
            from: 1,
            to: 2,
            text: `Save ${flow?.name.toLowerCase() || 'entry'}`,
          },
          { from: 2, to: 1, text: 'Saved', dashed: true },
          { from: 1, to: 0, text: 'Confirmation shown', dashed: true },
        ]
      : []),
  ]
  const setStep = (index: number, text: string) => {
    if (!flow) return
    const next = steps.map((s, i) => (i === index ? text : s)).join(' > ')
    onChange({
      ...plan,
      flows: plan.flows.map((f) =>
        f.id === flow.id ? { ...f, steps: next } : f,
      ),
    })
  }
  const grid = { gridTemplateColumns: `repeat(${lifelines.length}, 1fr)` }
  return (
    <div className="sequence-block">
      <div className="seq-toolbar">
        <div
          className="seq-flow-tabs"
          role="tablist"
          aria-label="Choose a user flow"
        >
          {plan.flows.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={flow?.id === f.id}
              className={flow?.id === f.id ? 'selected' : ''}
              onClick={() => setFlowId(f.id)}
            >
              <Workflow size={12} />
              {f.name}
            </button>
          ))}
        </div>
        {steps.length > 0 && (
          <span className="seq-hint">Click any message to edit the step</span>
        )}
      </div>
      {template === 'blank' && !steps.length ? (
        <p className="dp-empty">
          Add a step to this user flow to see its sequence.
        </p>
      ) : (
        <div
          className="seq-diagram"
          role="region"
          aria-label={`Sequence diagram for ${flow.name}`}
        >
          <div className="seq-lifelines" aria-hidden="true" style={grid}>
            {lifelines.map((l) => (
              <div className="seq-lifeline" key={l}>
                <span className="seq-actor">{l}</span>
                <i className="seq-line" />
              </div>
            ))}
          </div>
          <div className="seq-messages" style={grid}>
            {messages.map((m, i) => {
              const left = Math.min(m.from, m.to)
              const width = Math.abs(m.from - m.to)
              return (
                <div
                  className={`seq-msg ${m.dashed ? 'dashed' : ''}`}
                  key={i}
                  style={{
                    gridColumn: `${left + 1} / span ${width || 1}`,
                  }}
                >
                  {m.stepIndex !== undefined ? (
                    <InlineText
                      value={steps[m.stepIndex]}
                      label={`Edit step ${m.stepIndex + 1}`}
                      onSave={(v) => setStep(m.stepIndex!, v)}
                    />
                  ) : (
                    <span className="seq-label">{m.text}</span>
                  )}
                  <span className={`seq-arrow ${m.to < m.from ? 'left' : ''}`}>
                    <i />
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

/* ---------- Detailed plan page ---------- */

const TOC = [
  { id: 'dp-overview', num: '01', label: 'Product overview' },
  { id: 'dp-architecture', num: '02', label: 'System architecture' },
  { id: 'dp-requirements', num: '03', label: 'Requirements' },
  { id: 'dp-flows', num: '04', label: 'User flows' },
  { id: 'dp-sequence', num: '05', label: 'Sequence diagram' },
  { id: 'dp-criteria', num: '06', label: 'Acceptance criteria' },
  { id: 'dp-scope', num: '07', label: 'MVP scope' },
  { id: 'dp-handoff', num: '08', label: 'Next steps' },
]

export function DetailedPlan({
  project,
  template,
  plan,
  onChange,
  screens,
  notify,
  onTasks,
  taskCount,
  onAddRequirement,
  onEditRequirement,
}: {
  project: string
  template: ProjectTemplate
  plan: ProjectPlan
  onChange: (p: ProjectPlan) => void
  screens: Screen[]
  notify: (m: string) => void
  onTasks: () => void
  taskCount: number
  onAddRequirement: (trigger: HTMLButtonElement) => void
  onEditRequirement: (requirement: PlanRequirement, trigger: HTMLButtonElement) => void
}) {
  const planBranches = planBranchesFor(template)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState('dp-overview')
  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    const onScroll = () => {
      let current = TOC[0].id
      for (const s of TOC) {
        const el = root.querySelector<HTMLElement>(`#${s.id}`)
        if (
          el &&
          el.getBoundingClientRect().top <=
            root.getBoundingClientRect().top + 120
        )
          current = s.id
      }
      setActive(current)
    }
    onScroll()
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => root.removeEventListener('scroll', onScroll)
  }, [])
  const jump = (id: string) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`#${id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const updateFlow = (id: string, patch: Partial<(typeof plan.flows)[0]>) =>
    onChange({
      ...plan,
      flows: plan.flows.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    })
  const [deleting, setDeleting] = useState<string | null>(null)

  return (
    <div className="detailed-plan">
      <nav className="dp-toc" aria-label="Detailed plan table of contents">
        <span className="dp-toc-title">Detailed plan</span>
        <span className="dp-toc-sub">One page. Every detail.</span>
        {TOC.map((s) => (
          <button
            key={s.id}
            className={`dp-toc-item ${active === s.id ? 'active' : ''}`}
            aria-current={active === s.id ? 'location' : undefined}
            onClick={() => jump(s.id)}
          >
            <span className="dp-toc-num">{s.num}</span>
            {s.label}
            {s.id === 'dp-requirements' && <em>{plan.requirements.length}</em>}
            {s.id === 'dp-flows' && <em>{plan.flows.length}</em>}
          </button>
        ))}
        <button className="dp-toc-top" onClick={() => jump('dp-overview')}>
          <ArrowUp size={11} /> Back to top
        </button>
      </nav>
      <div className="dp-scroll" ref={scrollRef}>
        <div className="dp-content">
          <div className="dp-hero">
            <span className="section-eyebrow">DETAILED PRODUCT PLAN</span>
            <h2>{project}</h2>
            <p>
              Review the big picture and the details in one place. Select a
              requirement to edit it in the planning panel.
            </p>
            <div className="dp-hero-meta">
              <span>
                <FileText size={11} /> {plan.requirements.length} requirements
              </span>
              <span>
                <Workflow size={11} /> {plan.flows.length} user flows
              </span>
              <span>
                <Monitor size={11} /> {screens.length} screens
              </span>
            </div>
          </div>

          <PlanSection
            id="dp-overview"
            num="01"
            title="Product overview"
            hint="The shared vision in one paragraph."
          >
            <div className="dp-card">
              <InlineText
                multiline
                value={plan.overview}
                label="Edit product overview"
                placeholder="Add a product overview"
                onSave={(v) => {
                  onChange({ ...plan, overview: v })
                  notify('Product overview updated')
                }}
              />
            </div>
          </PlanSection>

          <PlanSection
            id="dp-architecture"
            num="02"
            title="System architecture"
            hint="How the pieces fit together — a block diagram of the application."
          >
            <div className="dp-card">
              {template === 'clinic' ? (
                <BlockDiagram project={project} screens={screens} />
              ) : (
                <p className="dp-empty">Blank projects do not include a prebuilt architecture diagram.</p>
              )}
            </div>
          </PlanSection>

          <PlanSection
            id="dp-requirements"
            num="03"
            title="Requirements"
            hint="Select a requirement to edit its text, area, priority, and context."
            action={
              <button
                className="secondary-btn small-btn"
                data-planning-add
                onClick={(event) => onAddRequirement(event.currentTarget)}
              >
                <Plus size={12} /> Add requirement
              </button>
            }
          >
            <div className="dp-card dp-table-card">
              <table className="dp-req-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Requirement</th>
                    <th>Area</th>
                    <th>Priority</th>
                  </tr>
                </thead>
                <tbody>
                  {!plan.requirements.length && (
                    <tr><td colSpan={4}>No requirements yet.</td></tr>
                  )}
                  {plan.requirements.map((r, i) => (
                    <tr key={r.id}>
                      <td className="mono muted">
                        R-{String(i + 1).padStart(2, '0')}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="document-req-link"
                          aria-label={`${r.text} — Edit requirement`}
                          onClick={(event) => onEditRequirement(r, event.currentTarget)}
                        >
                          <span>{r.text}</span>
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                      </td>
                      <td>{planBranches.find((branch) => branch.id === r.branch)?.name ?? r.branch}</td>
                      <td>
                        <span className={`small-tag ${r.priority === 'High' ? 'purple' : r.priority === 'Medium' ? 'amber' : 'gray'}`}>
                          {r.priority}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PlanSection>

          <PlanSection
            id="dp-flows"
            num="04"
            title="User flows"
            hint="Each journey as a series of steps — edit names and steps inline."
            action={
              <button
                className="secondary-btn small-btn"
                onClick={() =>
                  onChange({
                    ...plan,
                    flows: [
                      ...plan.flows,
                      {
                        id: makeId(),
                        name: 'New user flow',
                        steps: 'Start here',
                        branch: template === 'clinic' ? 'appointments' : 'features',
                      },
                    ],
                  })
                }
              >
                <Plus size={12} /> Add flow
              </button>
            }
          >
            {!plan.flows.length && <p className="dp-empty">No user flows yet.</p>}
            <div className="dp-flow-grid">
              {plan.flows.map((f) => {
                const steps = f.steps
                  .split('>')
                  .map((s) => s.trim())
                  .filter(Boolean)
                const branch = planBranches.find((b) => b.id === f.branch)
                return (
                  <div className="dp-card dp-flow-card" key={f.id}>
                    <header>
                      <span
                        className="dp-flow-branch"
                        style={{
                          color: branch?.color,
                          background: branch?.soft,
                        }}
                      >
                        {branch?.name}
                      </span>
                      <InlineText
                        value={f.name}
                        label={`Rename flow ${f.name}`}
                        onSave={(v) => updateFlow(f.id, { name: v })}
                      />
                      <IconButton
                        icon={Trash2}
                        size={13}
                        label={`Delete flow ${f.name}`}
                        onClick={() =>
                          setDeleting(deleting === f.id ? null : f.id)
                        }
                      />
                    </header>
                    {deleting === f.id && (
                      <p className="form-error">
                        Remove this flow and its sequence?{' '}
                        <button
                          type="button"
                          onClick={() => {
                            onChange({
                              ...plan,
                              flows: plan.flows.filter((x) => x.id !== f.id),
                            })
                            setDeleting(null)
                          }}
                        >
                          Remove flow
                        </button>
                        <button type="button" onClick={() => setDeleting(null)}>
                          Keep
                        </button>
                      </p>
                    )}
                    <ol className="dp-steps">
                      {steps.map((s, i) => (
                        <li key={i}>
                          <span className="dp-step-num">{i + 1}</span>
                          <InlineText
                            value={s}
                            label={`Edit step ${i + 1} of ${f.name}`}
                            onSave={(v) =>
                              updateFlow(f.id, {
                                steps: steps
                                  .map((x, n) => (n === i ? v : x))
                                  .join(' > '),
                              })
                            }
                          />
                          <IconButton
                            icon={X}
                            size={11}
                            label={`Remove step ${i + 1}`}
                            onClick={() =>
                              updateFlow(f.id, {
                                steps: steps
                                  .filter((_, n) => n !== i)
                                  .join(' > '),
                              })
                            }
                          />
                        </li>
                      ))}
                      <li className="dp-step-add">
                        <button
                          type="button"
                          onClick={() =>
                            updateFlow(f.id, {
                              steps: [...steps, 'New step'].join(' > '),
                            })
                          }
                        >
                          <Plus size={11} /> Add step
                        </button>
                      </li>
                    </ol>
                  </div>
                )
              })}
            </div>
          </PlanSection>

          <PlanSection
            id="dp-sequence"
            num="05"
            title="Sequence diagram"
            hint="See how each user flow moves between the user and the application."
          >
            <div className="dp-card">
              <SequenceDiagram
                project={project}
                template={template}
                plan={plan}
                onChange={onChange}
              />
            </div>
          </PlanSection>

          <PlanSection
            id="dp-criteria"
            num="06"
            title="Acceptance criteria"
            hint="What “done” means — edit each line in place."
            action={
              <button
                className="secondary-btn small-btn"
                onClick={() =>
                  onChange({
                    ...plan,
                    criteria: [...plan.criteria, 'New acceptance criterion.'],
                  })
                }
              >
                <Plus size={12} /> Add criterion
              </button>
            }
          >
            <div className="dp-card">
              {!plan.criteria.length && <p className="dp-empty">No acceptance criteria yet.</p>}
              <ul className="dp-criteria-list">
                {plan.criteria.map((c, i) => (
                  <li key={i}>
                    <Check size={13} />
                    <InlineText
                      value={c}
                      label={`Edit acceptance criterion ${i + 1}`}
                      onSave={(v) =>
                        onChange({
                          ...plan,
                          criteria: plan.criteria.map((x, n) =>
                            n === i ? v : x,
                          ),
                        })
                      }
                    />
                    <IconButton
                      icon={X}
                      size={11}
                      label={`Remove criterion ${i + 1}`}
                      onClick={() =>
                        onChange({
                          ...plan,
                          criteria: plan.criteria.filter((_, n) => n !== i),
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            </div>
          </PlanSection>

          <PlanSection
            id="dp-scope"
            num="07"
            title="MVP scope"
            hint="What’s in — and what waits for later."
          >
            {template === 'blank' && <p className="dp-empty">Use requirement priorities to define the first version.</p>}
            <div className="dp-card dp-scope-grid">
              {(template === 'clinic' ? scopeNames : []).map((s, i) => (
                <label key={s} className={plan.scope[i] ? 'in-scope' : ''}>
                  <input
                    type="checkbox"
                    checked={plan.scope[i]}
                    onChange={() =>
                      onChange({
                        ...plan,
                        scope: plan.scope.map((v, n) => (i === n ? !v : v)),
                      })
                    }
                  />
                  <span>
                    <strong>{s}</strong>
                    <small>{plan.scope[i] ? 'In scope' : 'Later'}</small>
                  </span>
                  {plan.scope[i] ? (
                    <Check size={13} />
                  ) : (
                    <span className="dp-later-dot" />
                  )}
                </label>
              ))}
            </div>
          </PlanSection>

          <PlanSection
            id="dp-handoff"
            num="08"
            title="Next steps"
            hint="From a detailed plan to a working board."
          >
            <div className="dp-handoff">
              <div>
                <GitFork size={22} />
                <h4>Ready when the plan feels right.</h4>
                <p>
                  Turn these requirements and flows into a task board, review
                  the priorities, and approve the handoff to Design.
                </p>
              </div>
              <button className="primary-btn" onClick={onTasks}>
                {taskCount
                  ? `Open task board (${taskCount})`
                  : 'Generate tasks from plan'}
                <ArrowRight size={14} />
              </button>
            </div>
            <div className="dp-screen-strip" aria-label="Connected screens">
              {screens.slice(0, 6).map((s) => (
                <div key={s.id} className="dp-screen-chip">
                  {s.kind === 'home' ? (
                    <Monitor size={11} />
                  ) : s.kind === 'booking' ? (
                    <Tablet size={11} />
                  ) : (
                    <Smartphone size={11} />
                  )}
                  {s.name}
                </div>
              ))}
              {screens.length > 6 && (
                <span className="dp-screen-more">+{screens.length - 6} more</span>
              )}
              {!screens.length && <span className="dp-screen-more">No design screens yet</span>}
            </div>
          </PlanSection>

          <div className="dp-footer-note">
            <ChevronDown size={11} className="rotated" />
            This page is the single source of truth — every edit updates the
            mind map, document, and task board.
          </div>
        </div>
      </div>
    </div>
  )
}
