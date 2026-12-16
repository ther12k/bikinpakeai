import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  FileText,
  GitFork,
  Layers3,
  Maximize2,
  Pencil,
  Plus,
  ScrollText,
  Workflow,
} from 'lucide-react'
import { makeId, useStored, type ProjectTemplate, type Screen } from '../model'
import { projectKey } from '../storage-keys'
import { scopeNames, type BranchId, type ProjectPlan } from '../planning'
import { MindMap } from './planning/MindMap'
import { DetailedPlan } from './planning/DetailedPlan'
import { PlanningEditor, type PlanningDraft } from './planning/PlanningEditor'
import { SpecAssistant } from './planning/SpecAssistant'
import type { BridgeConnection } from './BridgePanel'
import { CheckLine, IconButton, Modal } from './UI'

type Props = {
  project: string
  template?: ProjectTemplate
  plan: ProjectPlan
  onChange: (plan: ProjectPlan) => void
  screens: Screen[]
  notify: (message: string) => void
  onTasks: () => void
  taskCount: number
  bridge: BridgeConnection
}
const planningViews = [
  ['map', 'Mind map', GitFork],
  ['document', 'Document', FileText],
  ['detailed', 'Detailed plan', ScrollText],
] as const
type PlanningView = (typeof planningViews)[number][0]
type Editor = { key: number; draft: PlanningDraft; view: PlanningView; trigger: HTMLButtonElement }
export function PlanningWorkspace({
  project,
  template = 'clinic',
  plan,
  onChange,
  screens,
  notify,
  onTasks,
  taskCount,
  bridge,
}: Props) {
  const [view, setView] = useStored<PlanningView>(projectKey('planning-view', project), 'map')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [openFlow, setOpenFlow] = useState<string | null>(null)
  const editorKey = useRef(0)
  const canvas = useRef<HTMLElement>(null)
  const addIdeaButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<Editor | null>(null)

  useLayoutEffect(() => {
    if (editor || !restoreFocus.current) return
    const { trigger, view: origin } = restoreFocus.current
    restoreFocus.current = null
    const triggerId = trigger.dataset.planningTrigger
    const replacement = triggerId && origin === view
      ? Array.from(canvas.current?.querySelectorAll<HTMLButtonElement>('[data-planning-trigger]') ?? [])
          .find((button) => button.dataset.planningTrigger === triggerId)
      : null
    const target = trigger.isConnected
      ? trigger
      : replacement ?? canvas.current?.querySelector<HTMLButtonElement>('[data-planning-add]') ?? addIdeaButton.current
    target?.focus()
  }, [editor, view])

  const edit = (draft: PlanningDraft, trigger: HTMLButtonElement) => {
    if (fullscreen) {
      setFullscreen(false)
      setView('map')
    }
    setEditor({ key: ++editorKey.current, draft, view: fullscreen ? 'map' : view, trigger })
  }
  const close = () => {
    restoreFocus.current = editor
    setEditor(null)
  }
  const defaultBranch = template === 'clinic' ? 'appointments' : 'features'
  const add = (trigger: HTMLButtonElement, branch: BranchId = defaultBranch, chooseType = false) =>
    edit({
      type: 'requirement',
      isNew: true,
      chooseType,
      value: { id: makeId(), text: '', note: '', branch, priority: 'High' },
    }, trigger)
  const addFlow = (trigger: HTMLButtonElement) =>
    edit({
      type: 'flow',
      isNew: true,
      value: { id: makeId(), name: '', steps: '', branch: defaultBranch },
    }, trigger)
  const save = (draft: PlanningDraft) => {
    if (draft.type === 'overview') onChange({ ...plan, overview: draft.value })
    else if (draft.type === 'requirement')
      onChange({
        ...plan,
        requirements: draft.isNew
          ? [...plan.requirements, draft.value]
          : plan.requirements.map((r) => r.id === draft.value.id ? draft.value : r),
      })
    else
      onChange({
        ...plan,
        flows: draft.isNew
          ? [...plan.flows, draft.value]
          : plan.flows.map((f) => f.id === draft.value.id ? draft.value : f),
      })
    close()
    notify('Your product plan is up to date')
  }
  const remove = (draft: PlanningDraft) => {
    if (draft.type === 'overview' || draft.isNew) return
    onChange(draft.type === 'requirement'
      ? { ...plan, requirements: plan.requirements.filter((r) => r.id !== draft.value.id) }
      : { ...plan, flows: plan.flows.filter((f) => f.id !== draft.value.id) })
    close()
    notify('Idea removed from your plan')
  }
  const map = (expanded = false) => (
    <MindMap
      key={expanded ? 'expanded-map' : 'map'}
      project={project}
      template={template}
      plan={plan}
      onAdd={(branch, trigger) => add(trigger, branch, true)}
      onEditRequirement={(r, trigger) =>
        edit({ type: 'requirement', value: r, isNew: false }, trigger)
      }
      onEditFlow={(f, trigger) => edit({ type: 'flow', value: f, isNew: false }, trigger)}
      onEditOverview={(trigger) => edit({ type: 'overview', value: plan.overview }, trigger)}
    />
  )
  return (
    <>
      <div className={`workspace-grid planning-grid planning-v2${editor ? ' planning-v2--editing' : ''}`}>
        <section className="panel planning-canvas-panel" ref={canvas}>
          <div className="planning-toolbar">
            <div
              className="plan-view-tabs"
              role="tablist"
              aria-label="Planning view"
            >
              {planningViews.map(([key, label, Icon]) => (
                <button
                  key={key}
                  role="tab"
                  id={`plan-tab-${key}`}
                  aria-selected={view === key}
                  aria-controls="planning-view-panel"
                  className={view === key ? 'selected' : ''}
                  onClick={() => setView(key)}
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>
            <div className="plan-toolbar-actions">
              <button
                ref={addIdeaButton}
                className="secondary-btn small-btn"
                onClick={(event) => add(event.currentTarget, defaultBranch, true)}
              >
                <Plus size={13} />
                <span>Add idea</span>
              </button>
              <span className="plan-toolbar-divider" />
              <IconButton
                icon={Maximize2}
                label="Expand planning canvas"
                size={15}
                onClick={() => setFullscreen(true)}
              />
            </div>
          </div>
          <div
            className="planning-content"
            id="planning-view-panel"
            role="tabpanel"
            aria-labelledby={`plan-tab-${view}`}
          >
            {view === 'map' && map()}
            {view === 'document' && (
              <div className="document-body plan-document">
                <div className="plan-doc-heading">
                  <span className="section-eyebrow">THE PRODUCT BLUEPRINT</span>
                  <h2>{project}</h2>
                  <p>One shared plan. Every idea connected.</p>
                  <button
                    className="secondary-btn small-btn"
                    onClick={(event) =>
                      edit({ type: 'overview', value: plan.overview }, event.currentTarget)
                    }
                  >
                    <Pencil size={12} />
                    Edit overview
                  </button>
                </div>
                <div className="doc-section-title">
                  <span>01</span>
                  <h3>Product overview</h3>
                </div>
                <p className="doc-overview">
                  {plan.overview || 'Add a short overview of what you want to build and who it is for.'}
                </p>
                <div className="document-columns">
                  <div>
                    <div className="doc-section-title">
                      <span>02</span>
                      <h3>Requirements</h3>
                      <span className="push-right">
                        {plan.requirements.length}
                      </span>
                    </div>
                    <div className="table-shell">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>ID</th>
                            <th>Requirement</th>
                            <th>Priority</th>
                          </tr>
                        </thead>
                        <tbody>
                          {!plan.requirements.length && (
                            <tr><td colSpan={3}>No requirements yet.</td></tr>
                          )}
                          {plan.requirements.map((r, i) => (
                            <tr key={r.id}>
                              <td className="mono muted">
                                R-{String(i + 1).padStart(2, '0')}
                              </td>
                              <td>
                                <button
                                  className="document-req-link"
                                  onClick={(event) =>
                                    edit({ type: 'requirement', value: r, isNew: false }, event.currentTarget)
                                  }
                                >
                                  <span>{r.text}</span>
                                  <Pencil size={10} aria-hidden="true" />
                                </button>
                              </td>
                              <td>
                                <span
                                  className={`small-tag ${r.priority === 'High' ? 'purple' : r.priority === 'Medium' ? 'amber' : 'gray'}`}
                                >
                                  {r.priority}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <button
                        className="table-add"
                        data-planning-add
                        onClick={(event) => add(event.currentTarget)}
                      >
                        <Plus size={12} />
                        Add requirement
                      </button>
                    </div>
                    <div className="doc-section-title spaced">
                      <span>03</span>
                      <h3>User flows</h3>
                    </div>
                    {!plan.flows.length && <p className="dp-empty">No user flows yet.</p>}
                    <div className="flow-list">
                      {plan.flows.map((f) => (
                        <div key={f.id}>
                          <button
                            aria-expanded={openFlow === f.id}
                            onClick={() =>
                              setOpenFlow(openFlow === f.id ? null : f.id)
                            }
                          >
                            <Workflow size={15} />
                            <span>{f.name}</span>
                            <ChevronDown
                              size={13}
                              className={openFlow === f.id ? 'rotated' : ''}
                            />
                          </button>
                          {openFlow === f.id && (
                            <>
                              <ol>
                                {f.steps.split('>').map((s, i) => (
                                  <li key={i}>{s.trim()}</li>
                                ))}
                              </ol>
                              <button
                                className="flow-edit-link"
                                onClick={(event) =>
                                  edit({ type: 'flow', value: f, isNew: false }, event.currentTarget)
                                }
                              >
                                <Pencil size={10} />
                                Edit flow
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                      <button className="table-add" onClick={(event) => addFlow(event.currentTarget)}>
                        <Plus size={12} />
                        Add user flow
                      </button>
                    </div>
                  </div>
                  <div>
                    <div className="doc-section-title">
                      <span>04</span>
                      <h3>Acceptance criteria</h3>
                    </div>
                    {!plan.criteria.length && <p className="dp-empty">Add acceptance criteria in Detailed plan.</p>}
                    <ul className="acceptance-list">
                      {plan.criteria.map((s) => (
                        <CheckLine key={s}>{s}</CheckLine>
                      ))}
                    </ul>
                    <div className="doc-section-title spaced">
                      <span>05</span>
                      <h3>MVP scope</h3>
                    </div>
                    {template === 'blank' && <p className="dp-empty">Use requirement priorities to define the first version.</p>}
                    <div className="scope-list">
                      {(template === 'clinic' ? scopeNames : []).map((s, i) => (
                        <label key={s}>
                          <input
                            type="checkbox"
                            checked={plan.scope[i]}
                            onChange={() =>
                              onChange({
                                ...plan,
                                scope: plan.scope.map((v, n) =>
                                  i === n ? !v : v,
                                ),
                              })
                            }
                          />
                          {s}
                        </label>
                      ))}
                    </div>
                    <button
                      className="doc-detailed-link"
                      onClick={() => setView('detailed')}
                    >
                      <ScrollText size={13} />
                      Open the detailed plan for diagrams & inline editing
                      <ArrowRight size={12} />
                    </button>
                  </div>
                </div>
              </div>
            )}
            {view === 'detailed' && (
              <DetailedPlan
                project={project}
                template={template}
                plan={plan}
                onChange={onChange}
                screens={screens}
                notify={notify}
                onTasks={onTasks}
                taskCount={taskCount}
                onAddRequirement={(trigger) => add(trigger)}
                onEditRequirement={(requirement, trigger) =>
                  edit({ type: 'requirement', value: requirement, isNew: false }, trigger)
                }
              />
            )}
          </div>
          <div className="planning-statusline">
            <span>
              <span className="status-dot" />
              {plan.requirements.length} requirements <i />
              {plan.flows.length} user flows
            </span>
            <button className="statusline-tasks-link" onClick={onTasks}>
              <Layers3 size={11} />
              {taskCount
                ? `${taskCount} tasks on the board`
                : 'Open the task board'}
              <ArrowRight size={10} />
            </button>
          </div>
          <SpecAssistant
            plan={plan}
            onChange={onChange}
            transport={bridge.repo ? bridge.proposeSpec : null}
            registerPreview={bridge.repo ? bridge.registerSpecPreview : null}
            retirePreview={bridge.repo ? bridge.retireSpecPreview : null}
            enabled={Boolean(bridge.repo?.capabilities?.specAssistant)}
            account={bridge.repo?.capabilities?.specAssistantAccount ?? null}
            model={bridge.repo?.capabilities?.specAssistantModel ?? null}
          />
        </section>
        {editor && (
          <PlanningEditor
            key={editor.key}
            initial={editor.draft}
            template={template}
            context={planningViews.find(([key]) => key === editor.view)?.[1] ?? 'Planning'}
            onSave={save}
            onRemove={remove}
            onClose={close}
          />
        )}
      </div>
      {fullscreen && (
        <Modal
          wide
          title={`${project} product plan`}
          subtitle="Explore the connections. Select any idea to refine it."
          onClose={() => setFullscreen(false)}
        >
          <div className="expanded-mindmap">{map(true)}</div>
        </Modal>
      )}
    </>
  )
}
