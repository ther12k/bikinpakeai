import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronDown,
  Circle,
  CircleCheck,
  FileText,
  GitFork,
  GripVertical,
  Kanban,
  LayoutList,
  ListFilter,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import { makeId, useStored } from '../model'
import { projectKey } from '../storage-keys'
import {
  boardColumns,
  taskCode,
  type BoardTask,
  type Priority,
  type TaskArea,
  type TaskAssignee,
  type TaskStatus,
} from '../planning'
import { AvatarImage, Dropdown, IconButton, MenuItem, Modal, SelectField } from './UI'

type Props = {
  project: string
  tasks: BoardTask[]
  onChange: (tasks: BoardTask[]) => void
  onSourceReviewed: (taskId: string) => void
  onGenerate: () => void
  generating: boolean
  generated: boolean
  stale: boolean
  onPlan: () => void
  name: string
  notify: (message: string) => void
  requirementCount: number
}
const areas: TaskArea[] = ['Design', 'Research', 'Development', 'Quality']
const statusLabel = (status: TaskStatus) =>
  boardColumns.find((c) => c.id === status)?.label || status
function PriorityIcon({ priority }: { priority: Priority }) {
  return priority === 'High' ? (
    <ArrowUp size={12} className="task-priority-high" />
  ) : priority === 'Low' ? (
    <ArrowDown size={12} className="task-priority-low" />
  ) : (
    <span className="task-priority-medium">=</span>
  )
}
export function TaskWorkspace({
  project,
  tasks,
  onChange,
  onSourceReviewed,
  onGenerate,
  generating,
  generated,
  stale,
  onPlan,
  name,
  notify,
  requirementCount,
}: Props) {
  const [view, setView] = useStored<'board' | 'list'>(
    projectKey('task-view', project),
    'board',
  )
  const [query, setQuery] = useState('')
  const [priority, setPriority] = useState('All priorities')
  const [area, setArea] = useState('All work')
  const [editor, setEditor] = useState<{
    task: BoardTask
    isNew: boolean
  } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<TaskStatus | null>(null)
  const [regenerate, setRegenerate] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [mobileColumn, setMobileColumn] = useState<TaskStatus>('todo')
  const searchInput = useRef<HTMLInputElement>(null)
  const reviewNotice = useRef<HTMLElement>(null)
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (
        event.key === '/' &&
        !(event.target as HTMLElement).closest(
          'input, textarea, select, [contenteditable="true"]',
        ) &&
        !document.querySelector('[role="dialog"]')
      ) {
        event.preventDefault()
        searchInput.current?.focus()
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])
  const filtered = tasks.filter(
    (t) =>
      (!query ||
        `${t.title} ${t.description} ${taskCode(project, t)}`
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (priority === 'All priorities' || t.priority === priority) &&
      (area === 'All work' || t.area === area),
  )
  const filtering = Boolean(
    query || priority !== 'All priorities' || area !== 'All work',
  )
  const sourceReviews = tasks.filter((t) => t.sourceReview)
  const reviewBlocked = stale || generating
  const nextNumber = Math.max(0, ...tasks.map((t) => t.number)) + 1
  const add = (status: TaskStatus = 'todo') =>
    setEditor({
      isNew: true,
      task: {
        id: makeId(),
        number: nextNumber,
        title: '',
        description: '',
        status,
        priority: 'Medium',
        area: 'Design',
        assignee: 'unassigned',
        checklist: [],
      },
    })
  const move = (id: string, status: TaskStatus, before?: string) => {
    const current = tasks.find((t) => t.id === id)
    if (!current || id === before) return
    const rest = tasks.filter((t) => t.id !== id)
    const index = before ? rest.findIndex((t) => t.id === before) : -1
    const updated = { ...current, status }
    if (index >= 0) rest.splice(index, 0, updated)
    else rest.push(updated)
    onChange(rest)
    setDragging(null)
    setDropTarget(null)
    setAnnouncement(`${current.title} moved to ${statusLabel(status)}`)
  }
  const onDrag = (event: DragEvent, task: BoardTask) => {
    event.dataTransfer.setData('text/plain', task.id)
    event.dataTransfer.effectAllowed = 'move'
    setDragging(task.id)
  }
  const drop = (event: DragEvent, status: TaskStatus, before?: string) => {
    event.preventDefault()
    event.stopPropagation()
    const id = event.dataTransfer.getData('text/plain')
    move(id, status, before)
  }
  const clearFilters = () => {
    setQuery('')
    setPriority('All priorities')
    setArea('All work')
  }
  const openTask = (task: BoardTask) =>
    setEditor({
      task: { ...task, checklist: task.checklist.map((c) => ({ ...c })) },
      isNew: false,
    })
  const reviewSource = (task: BoardTask) => {
    if (reviewBlocked || !task.sourceReview) return
    if (sourceReviews.length === 1) searchInput.current?.focus()
    else reviewNotice.current?.focus()
    onSourceReviewed(task.id)
    setAnnouncement(
      `${taskCode(project, task)} ${task.sourceReview.kind === 'removed' ? 'kept as a standalone task' : 'marked reviewed'}`,
    )
  }
  const menu = (task: BoardTask) => (
    <Dropdown
      label={`Move ${taskCode(project, task)}`}
      align="right"
      className="task-menu-button"
      portal
      trigger={<MoreHorizontal size={16} />}
    >
      {(close) => (
        <>
          <div className="menu-label">MOVE TO</div>
          {boardColumns.map((c) => (
            <MenuItem
              key={c.id}
              icon={c.id === 'done' ? CircleCheck : Circle}
              selected={task.status === c.id}
              onClick={() => {
                move(task.id, c.id)
                close()
              }}
            >
              {c.label}
            </MenuItem>
          ))}
          <div className="menu-divider" />
          <MenuItem
            icon={FileText}
            onClick={() => {
              openTask(task)
              close()
            }}
          >
            Edit task details
          </MenuItem>
        </>
      )}
    </Dropdown>
  )
  return (
    <section
      className={`panel task-workspace${sourceReviews.length ? ' has-task-source-reviews' : ''}`}
      aria-label="Project task board"
    >
      <div className="task-workspace-toolbar">
        <div
          className="plan-view-tabs task-view-tabs"
          role="tablist"
          aria-label="Task view"
        >
          {(
            [
              ['board', 'Board', Kanban],
              ['list', 'List', LayoutList],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              role="tab"
              aria-selected={view === key}
              className={view === key ? 'selected' : ''}
              onClick={() => setView(key)}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>
        <span className="task-toolbar-source">
          <span className="task-toolbar-divider" />
          <FileText size={13} />
          <button onClick={onPlan}>Product plan</button>
          <ArrowUpRight size={11} />
        </span>
        <div className="task-toolbar-actions">
          {generated && (
            <button
              className="secondary-btn small-btn regenerate-button"
              disabled={generating}
              onClick={() => setRegenerate(true)}
            >
              <RefreshCw size={12} />
              <span>Sync plan</span>
            </button>
          )}
          <button
            className="primary-btn small-btn"
            onClick={() => add()}
            disabled={generating}
          >
            <Plus size={13} />
            Add task
          </button>
        </div>
      </div>
      <div className="task-board-heading">
        <div>
          <span className="section-eyebrow">FROM BIG PICTURE TO NEXT STEP</span>
          <h2>Your next steps, connected.</h2>
          <p>
            {generated
              ? 'Prioritize, assign, and shape the work ahead.'
              : 'Give every idea a next step before the design work begins.'}
          </p>
        </div>
        <span className={`generation-state ${generating ? 'generating' : ''}`}>
          {generating ? (
            <>
              <LoaderCircle size={12} className="spin" />
              Breaking down your plan...
            </>
          ) : generated ? (
            <>
              <GitFork size={12} />
              {tasks.length} connected tasks
            </>
          ) : (
            <>
              <Sparkles size={13} />
              Ready when you are
            </>
          )}
        </span>
      </div>
      {(generated || tasks.length > 0) && (
        <div className="board-filterbar">
          <label className="task-search">
            <Search size={14} />
            <input
              aria-label="Search tasks"
              ref={searchInput}
              placeholder="Find a task..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                aria-label="Clear task search"
                onClick={() => setQuery('')}
              >
                <X size={12} />
              </button>
            )}
            <kbd>/</kbd>
          </label>
          <div className="board-filters">
            <span className="filter-label">
              <ListFilter size={13} />
              Filter
            </span>
            <span className="board-select">
              <select
                aria-label="Filter by task priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                {['All priorities', 'High', 'Medium', 'Low'].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <ChevronDown size={11} />
            </span>
            <span className="board-select">
              <select
                aria-label="Filter by work type"
                value={area}
                onChange={(e) => setArea(e.target.value)}
              >
                {['All work', ...areas].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
              <ChevronDown size={11} />
            </span>
            {filtering && (
              <button className="clear-board-filters" onClick={clearFilters}>
                Clear
              </button>
            )}
          </div>
          <span className="task-result-count">
            {filtered.length} {filtering ? 'matching' : 'total'}
          </span>
        </div>
      )}
      {stale && generated && (
        <div className="plan-sync-notice">
          <span>
            <span className="status-dot" />
            Your product plan has changed. Sync to see which tasks are affected
            without overwriting your manual edits.
          </span>
          <button onClick={onGenerate} disabled={generating}>
            Sync changes <RefreshCw size={11} />
          </button>
        </div>
      )}
      {sourceReviews.length > 0 && (
        <section
          className="task-source-reviews"
          id="linked-task-reviews"
          ref={reviewNotice}
          tabIndex={-1}
          aria-labelledby="linked-task-reviews-heading"
        >
          <h3 id="linked-task-reviews-heading">
            {sourceReviews.length} linked{' '}
            {sourceReviews.length === 1 ? 'task needs' : 'tasks need'} review
          </h3>
          <p>
            {generating
              ? 'Review actions will be available when syncing finishes.'
              : stale
                ? 'Sync changes before marking linked tasks as reviewed.'
                : 'Check what changed in the product plan and edit the tasks if needed.'}
          </p>
          <ul className="task-source-review-list">
            {sourceReviews.map((task) => {
              const review = task.sourceReview
              if (!review) return null
              const removed = review.kind === 'removed'
              const taskName = `${taskCode(project, task)}: ${task.title}`
              const action = removed ? 'Keep as standalone' : 'Mark reviewed'
              return (
                <li key={task.id}>
                  <details name="linked-task-source-review">
                    <summary>
                      <strong>{taskName}</strong>{' '}
                      <span className="task-source-review-marker">
                        {removed ? 'Source removed' : 'Source changed'}
                      </span>
                    </summary>
                    <div className="task-source-review-comparison">
                      <div>
                        <h4>Previous source</h4>
                        <strong>{review.before.label}</strong>
                        <p>{review.before.details || 'No details provided.'}</p>
                      </div>
                      {review.next && (
                        <div>
                          <h4>Updated source</h4>
                          <strong>{review.next.label}</strong>
                          <p>{review.next.details || 'No details provided.'}</p>
                        </div>
                      )}
                      {removed && (
                        <div>
                          <h4>Removed from the plan</h4>
                          <p>
                            Keeping this task leaves it on the board without a plan link.
                          </p>
                        </div>
                      )}
                    </div>
                    <div className="task-source-review-actions">
                      <button
                        type="button"
                        className="secondary-btn small-btn"
                        aria-label={`Edit task ${taskName}`}
                        onClick={() => openTask(task)}
                      >
                        Edit task
                      </button>
                      <button
                        type="button"
                        className="secondary-btn small-btn"
                        aria-label={`${action}: ${taskName}`}
                        disabled={reviewBlocked}
                        onClick={() => reviewSource(task)}
                      >
                        {action}
                      </button>
                    </div>
                  </details>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {generating ? (
        <div className="task-generating" role="status">
          <div className="generation-orbit">
            <Sparkles size={27} />
            <i />
            <i />
          </div>
          <span className="section-eyebrow">MAKING ROOM FOR GOOD WORK</span>
          <h3>Connecting ideas to action.</h3>
          <p>
            Reading {requirementCount} requirements and shaping your task board.
          </p>
          <div className="generation-progress">
            <i />
          </div>
          <small>
            Your existing edits and task statuses will stay exactly as they are.
          </small>
        </div>
      ) : !generated && !tasks.length ? (
        <div className="task-empty-state">
          <div className="empty-board-illustration" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i}>
                <i />
                <span />
                <span />
              </div>
            ))}
            <span>
              <Sparkles size={19} />
            </span>
          </div>
          <span className="section-eyebrow">A CLEARER WAY FORWARD</span>
          <h3>Good plans deserve a next step.</h3>
          <p>
            Turn your requirements and user flows into a connected
            <br />
            board of tasks, ready for a thoughtful design process.
          </p>
          <button className="primary-btn" onClick={onGenerate}>
            <Sparkles size={14} />
            Generate tasks from plan
            <ArrowRight size={14} />
          </button>
          <span className="task-generation-footnote">
            Based on your current product plan. Fully editable.
          </span>
        </div>
      ) : (
        <>
          {view === 'board' ? (
            <>
              <div
                className="mobile-board-tabs"
                role="group"
                aria-label="Task columns"
              >
                {boardColumns.map((c) => (
                  <button
                    key={c.id}
                    className={mobileColumn === c.id ? 'selected' : ''}
                    onClick={() => setMobileColumn(c.id)}
                  >
                    <i style={{ background: c.color }} />
                    {c.label}
                    <span>
                      {filtered.filter((t) => t.status === c.id).length}
                    </span>
                  </button>
                ))}
              </div>
              <div
                className={`kanban-board mobile-column-${mobileColumn}`}
                role="group"
                aria-label="Kanban task columns"
              >
                {boardColumns.map((column) => {
                  const items = filtered.filter((t) => t.status === column.id)
                  return (
                    <section
                      key={column.id}
                      className={`kanban-column column-${column.id} ${dropTarget === column.id ? 'drop-active' : ''}`}
                      aria-label={`${column.label} column`}
                      data-column={column.id}
                      onDragOver={(e) => {
                        if (!dragging) return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        setDropTarget(column.id)
                      }}
                      onDrop={(e) => drop(e, column.id)}
                    >
                      <div className="kanban-column-header">
                        <i style={{ background: column.color }} />
                        <h3>{column.label}</h3>
                        <span className="column-count">{items.length}</span>
                        <IconButton
                          icon={Plus}
                          label={`Add task to ${column.label}`}
                          size={14}
                          onClick={() => add(column.id)}
                        />
                      </div>
                      <div className="kanban-column-scroll">
                        {items.map((task) => (
                          <article
                            key={task.id}
                            draggable
                            onDragStart={(e) => onDrag(e, task)}
                            onDragEnd={() => {
                              setDragging(null)
                              setDropTarget(null)
                            }}
                            onDragOver={(e) => {
                              if (dragging) e.preventDefault()
                            }}
                            onDrop={(e) => drop(e, column.id, task.id)}
                            className={`kanban-card ${dragging === task.id ? 'is-dragging' : ''}`}
                            data-task-id={task.id}
                            data-status={task.status}
                          >
                            <div className="task-card-top">
                              <span
                                className={`task-work-type work-${task.area.toLowerCase()}`}
                              >
                                <i />
                                {task.area}
                              </span>
                              <GripVertical size={12} className="task-grip" />
                              {menu(task)}
                            </div>
                            <button
                              className="task-card-open"
                              aria-label={`Open task ${taskCode(project, task)}: ${task.title}`}
                              onClick={() => openTask(task)}
                            >
                              <h4>{task.title}</h4>
                              <p>{task.description}</p>
                            </button>
                            {task.sourceReview && (
                              <span className="task-source-review-marker task-card-review-marker">
                                Needs review
                              </span>
                            )}
                            <div className="task-card-bottom">
                              <span className="task-code">
                                {taskCode(project, task)}
                              </span>
                              <span
                                title={`${task.priority} priority`}
                                className="task-card-priority"
                              >
                                <PriorityIcon priority={task.priority} />
                                <span>{task.priority}</span>
                              </span>
                              {task.checklist.length > 0 && (
                                <span className="task-checklist-count">
                                  <CheckCheck size={11} />
                                  {task.checklist.filter((c) => c.done).length}/
                                  {task.checklist.length}
                                </span>
                              )}
                              <Assignee assignee={task.assignee} name={name} />
                            </div>
                          </article>
                        ))}
                        {!items.length && (
                          <div className="kanban-empty-column">
                            <span>
                              {filtering
                                ? 'No matching tasks'
                                : column.description}
                            </span>
                            {!filtering && (
                              <small>
                                {dragging
                                  ? 'Drop a task here'
                                  : 'Drag a task here, or add one below.'}
                              </small>
                            )}
                          </div>
                        )}
                        <button
                          aria-label={`Create task in ${column.label}`}
                          className="column-add-task"
                          onClick={() => add(column.id)}
                        >
                          <Plus size={13} />
                          Add task
                        </button>
                      </div>
                    </section>
                  )
                })}
              </div>
            </>
          ) : (
            <div className="task-list-scroll">
              <table className="task-list-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Status</th>
                    <th>Priority</th>
                    <th>Type</th>
                    <th>Assignee</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((task) => (
                    <tr key={task.id}>
                      <td>
                        <button onClick={() => openTask(task)}>
                          <span className="task-code">
                            {taskCode(project, task)}
                          </span>
                          <strong>{task.title}</strong>
                        </button>
                        {task.sourceReview && (
                          <span className="task-source-review-marker task-list-review-marker">
                            Needs review
                          </span>
                        )}
                      </td>
                      <td>
                        <select
                          aria-label={`Status for ${taskCode(project, task)}`}
                          value={task.status}
                          onChange={(e) =>
                            move(task.id, e.target.value as TaskStatus)
                          }
                        >
                          {boardColumns.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <span className="list-priority">
                          <PriorityIcon priority={task.priority} />
                          {task.priority}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`task-work-type work-${task.area.toLowerCase()}`}
                        >
                          <i />
                          {task.area}
                        </span>
                      </td>
                      <td>
                        <Assignee assignee={task.assignee} name={name} />
                      </td>
                      <td>{menu(task)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!filtered.length && (
                <div className="no-matching-tasks">
                  <Search size={23} />
                  <h3>No tasks found</h3>
                  <p>Try another search or clear your filters.</p>
                  <button
                    className="secondary-btn small-btn"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      <div className="task-workspace-footer">
        <span>
          {generated ? (
            <>
              <GripVertical size={12} />
              <span className="task-desktop-hint">
                {view === 'board'
                  ? 'Drag to move, click to make it yours.'
                  : 'Update statuses to keep your work moving.'}
              </span>
              <span className="task-mobile-hint">
                Open a task or use its move menu.
              </span>
            </>
          ) : (
            <>
              <FileText size={12} />
              Connected to your product plan
            </>
          )}
        </span>
        <span>
          {generated ? (
            <>
              <span className="status-dot" />
              Changes saved locally
            </>
          ) : (
            <>
              <GitFork size={12} />
              Planning <ArrowRight size={10} />
              Tasks <ArrowRight size={10} />
              Design
            </>
          )}
        </span>
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
      {editor && (
        <TaskEditor
          key={editor.task.id}
          task={editor.task}
          isNew={editor.isNew}
          project={project}
          name={name}
          onClose={() => setEditor(null)}
          onSave={(task) => {
            onChange(
              editor.isNew
                ? [...tasks, task]
                : tasks.map((t) =>
                    t.id === task.id
                      ? { ...task, source: t.source, sourceReview: t.sourceReview }
                      : t,
                  ),
            )
            setEditor(null)
            notify(editor.isNew ? 'Task added to your board' : 'Task updated')
          }}
          onDelete={() => {
            onChange(tasks.filter((t) => t.id !== editor.task.id))
            setEditor(null)
            notify('Task removed')
          }}
        />
      )}
      {regenerate && (
        <Modal
          title="Sync with your product plan?"
          subtitle="Keep the plan and the next steps connected."
          onClose={() => setRegenerate(false)}
        >
          <div className="modal-body">
            <div className="sync-plan-explanation">
              <RefreshCw size={26} />
              <h3>New ideas, without the rework.</h3>
              <p>
                New requirements and user flows will become tasks. Existing
                tasks whose sources changed or were removed will be flagged for
                review, without overwriting your edits, assignments, or statuses.
              </p>
            </div>
            <div className="modal-actions">
              <button
                className="secondary-btn"
                onClick={() => setRegenerate(false)}
              >
                Cancel
              </button>
              <button
                className="primary-btn"
                onClick={() => {
                  setRegenerate(false)
                  onGenerate()
                }}
              >
                <RefreshCw size={13} />
                Sync tasks
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}

function Assignee({
  assignee,
  name,
}: {
  assignee: TaskAssignee
  name: string
}) {
  return assignee === 'you' ? (
    <span className="task-assignee" title={name}>
      <AvatarImage name={name} />
    </span>
  ) : assignee === 'agent' ? (
    <span className="task-assignee agent-assignee" title="Design Agent">
      <Sparkles size={10} />
    </span>
  ) : (
    <span className="task-assignee unassigned" title="Unassigned">
      <UserRound size={11} />
    </span>
  )
}
function TaskEditor({
  task,
  isNew,
  project,
  name,
  onClose,
  onSave,
  onDelete,
}: {
  task: BoardTask
  isNew: boolean
  project: string
  name: string
  onClose: () => void
  onSave: (task: BoardTask) => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState(task)
  const [newCheck, setNewCheck] = useState('')
  const [deleting, setDeleting] = useState(false)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!draft.title.trim()) return
    onSave({
      ...draft,
      title: draft.title.trim(),
      description: draft.description.trim(),
    })
  }
  const addCheck = () => {
    if (!newCheck.trim()) return
    setDraft((d) => ({
      ...d,
      checklist: [
        ...d.checklist,
        { id: makeId(), text: newCheck.trim(), done: false },
      ],
    }))
    setNewCheck('')
  }
  return (
    <Modal
      title={isNew ? 'Make room for a new task' : taskCode(project, task)}
      subtitle={
        isNew
          ? 'A small, clear next step is a good place to start.'
          : 'A thoughtful next step, connected to the bigger picture.'
      }
      onClose={onClose}
    >
      <form className="modal-form task-editor-form" onSubmit={submit}>
        <label className="field">
          <span>Task title</span>
          <input
            required
            maxLength={140}
            placeholder="What needs to happen?"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
        </label>
        <label className="field">
          <span>Description</span>
          <textarea
            rows={3}
            placeholder="Add a little context, an outcome, or a useful reference..."
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
          />
        </label>
        <div className="task-editor-fields">
          <SelectField
            label="Status"
            value={statusLabel(draft.status)}
            options={boardColumns.map((c) => c.label)}
            onChange={(v) =>
              setDraft({
                ...draft,
                status: boardColumns.find((c) => c.label === v)!.id,
              })
            }
          />
          <SelectField
            label="Priority"
            value={draft.priority}
            options={['High', 'Medium', 'Low']}
            onChange={(v) => setDraft({ ...draft, priority: v as Priority })}
          />
          <SelectField
            label="Work type"
            value={draft.area}
            options={areas}
            onChange={(v) => setDraft({ ...draft, area: v as TaskArea })}
          />
          <SelectField
            label="Assignee"
            value={
              draft.assignee === 'you'
                ? name
                : draft.assignee === 'agent'
                  ? 'Design Agent'
                  : 'Unassigned'
            }
            options={['Unassigned', name, 'Design Agent']}
            onChange={(v) =>
              setDraft({
                ...draft,
                assignee:
                  v === name
                    ? 'you'
                    : v === 'Design Agent'
                      ? 'agent'
                      : 'unassigned',
              })
            }
          />
        </div>
        <div className="task-editor-checklist">
          <div className="field">
            <span>
              Acceptance checklist{' '}
              <small>
                {draft.checklist.filter((c) => c.done).length}/
                {draft.checklist.length}
              </small>
            </span>
          </div>
          {draft.checklist.map((c) => (
            <div key={c.id}>
              <label>
                <input
                  type="checkbox"
                  checked={c.done}
                  onChange={() =>
                    setDraft({
                      ...draft,
                      checklist: draft.checklist.map((x) =>
                        x.id === c.id ? { ...x, done: !x.done } : x,
                      ),
                    })
                  }
                />
                <span className={c.done ? 'completed' : ''}>{c.text}</span>
              </label>
              <IconButton
                icon={X}
                label={`Remove checklist item ${c.text}`}
                size={11}
                onClick={() =>
                  setDraft({
                    ...draft,
                    checklist: draft.checklist.filter((x) => x.id !== c.id),
                  })
                }
              />
            </div>
          ))}
          <div className="new-checklist-item">
            <Plus size={12} />
            <input
              aria-label="New checklist item"
              placeholder="Add an acceptance check..."
              value={newCheck}
              onChange={(e) => setNewCheck(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addCheck()
                }
              }}
            />
            <button
              type="button"
              disabled={!newCheck.trim()}
              onClick={addCheck}
            >
              Add
            </button>
          </div>
        </div>
        {draft.source && (
          <div className="task-linked-source">
            <GitFork size={14} />
            <span>
              <small>FROM YOUR PRODUCT PLAN</small>
              <strong>{draft.source.label}</strong>
            </span>
            <Check size={12} />
          </div>
        )}
        {deleting && (
          <div className="form-error">
            Delete this task? This cannot be undone.{' '}
            <button type="button" onClick={onDelete}>
              Delete task
            </button>
          </div>
        )}
        <div className="modal-actions">
          {!isNew && (
            <button
              className="delete-idea-button"
              type="button"
              onClick={() => setDeleting(true)}
            >
              <Trash2 size={13} />
              Delete
            </button>
          )}
          <button className="secondary-btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn">
            {isNew ? 'Create task' : 'Save task'}
            <Check size={13} />
          </button>
        </div>
      </form>
    </Modal>
  )
}
