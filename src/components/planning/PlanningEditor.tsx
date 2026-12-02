import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Check, Trash2, X } from 'lucide-react'
import type { ProjectTemplate } from '../../model'
import { planBranchesFor, type PlanFlow, type PlanRequirement, type Priority } from '../../planning'
import { IconButton, SelectField } from '../UI'

export type PlanningDraft =
  | { type: 'requirement'; value: PlanRequirement; isNew: boolean; chooseType?: boolean }
  | { type: 'flow'; value: PlanFlow; isNew: boolean; chooseType?: boolean }
  | { type: 'overview'; value: string }

export function PlanningEditor({
  initial,
  template,
  context,
  onSave,
  onRemove,
  onClose,
}: {
  initial: PlanningDraft
  template: ProjectTemplate
  context: string
  onSave: (draft: PlanningDraft) => void
  onRemove: (draft: PlanningDraft) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [invalid, setInvalid] = useState<'main' | 'steps' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const mainField = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const stepsField = useRef<HTMLTextAreaElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const keepButton = useRef<HTMLButtonElement>(null)
  const id = useId()
  const title = draft.type === 'overview'
    ? 'Edit product overview'
    : `${draft.isNew ? 'Add' : 'Edit'} ${draft.type === 'flow' ? 'user flow' : 'requirement'}`
  const mainValue = draft.type === 'overview' ? draft.value : draft.type === 'flow' ? draft.value.name : draft.value.text
  const mainError = draft.type === 'overview'
    ? 'Enter a product overview.'
    : draft.type === 'flow' ? 'Enter a flow name.' : 'Enter a requirement.'
  const canDelete = draft.type !== 'overview' && !draft.isNew

  useEffect(() => {
    heading.current?.focus()
  }, [])
  useLayoutEffect(() => {
    if (confirmDelete) keepButton.current?.focus()
  }, [confirmDelete])
  useLayoutEffect(() => {
    if (invalid === 'main') mainField.current?.focus()
    if (invalid === 'steps') stepsField.current?.focus()
  }, [invalid])

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (confirmDelete) return
    if (!mainValue.trim()) {
      if (invalid === 'main') mainField.current?.focus()
      else setInvalid('main')
      return
    }
    if (draft.type === 'flow' && !draft.value.steps.trim()) {
      if (invalid === 'steps') stepsField.current?.focus()
      else setInvalid('steps')
      return
    }
    if (draft.type === 'overview') onSave({ ...draft, value: mainValue.trim() })
    else if (draft.type === 'flow') onSave({ ...draft, value: { ...draft.value, name: mainValue.trim() } })
    else onSave({ ...draft, value: { ...draft.value, text: mainValue.trim() } })
  }

  const clearError = (field: typeof invalid) => {
    if (invalid === field) setInvalid(null)
  }
  const setMainValue = (value: string) => {
    clearError('main')
    if (draft.type === 'overview') setDraft({ ...draft, value })
    else if (draft.type === 'flow') setDraft({ ...draft, value: { ...draft.value, name: value } })
    else setDraft({ ...draft, value: { ...draft.value, text: value } })
  }
  const mainProps = {
    ref: (node: HTMLInputElement | HTMLTextAreaElement | null) => { mainField.current = node },
    required: true,
    id: `${id}-main`,
    value: mainValue,
    'aria-invalid': invalid === 'main' || undefined,
    'aria-describedby': invalid === 'main' ? `${id}-main-error` : undefined,
  }

  return (
    <section
      className="panel planning-editor"
      aria-labelledby={`${id}-heading`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="planning-editor-header">
        <div>
          <p>{context}</p>
          <h2 id={`${id}-heading`} ref={heading} tabIndex={-1}>{title}</h2>
        </div>
        <IconButton icon={X} label="Close planning editor" onClick={onClose} />
      </header>
      <form className="planning-editor-form" noValidate onSubmit={save}>
        {draft.type !== 'overview' && draft.isNew && draft.chooseType && (
          <SelectField
            label="Idea type"
            value={draft.type === 'requirement' ? 'Requirement' : 'User flow'}
            options={['Requirement', 'User flow']}
            onChange={(value) => {
              setInvalid(null)
              const { id, branch } = draft.value
              if (value === 'User flow' && draft.type === 'requirement')
                setDraft({ type: 'flow', isNew: true, chooseType: true, value: { id, branch, name: draft.value.text, steps: '' } })
              else if (value === 'Requirement' && draft.type === 'flow')
                setDraft({ type: 'requirement', isNew: true, chooseType: true, value: { id, branch, text: draft.value.name, note: '', priority: 'High' } })
            }}
          />
        )}
        <div className="field">
          <label className="planning-field-label" htmlFor={mainProps.id}>
            {draft.type === 'overview' ? 'Product overview' : draft.type === 'flow' ? 'Flow name' : 'Idea / requirement'}
          </label>
          {draft.type === 'overview' ? (
            <textarea
              {...mainProps}
              name="overview"
              rows={5}
              placeholder="What are you building, and who is it for?"
              onChange={(event) => setMainValue(event.target.value)}
            />
          ) : (
            <input
              {...mainProps}
              name={draft.type === 'flow' ? 'flowName' : 'requirement'}
              maxLength={110}
              placeholder={draft.type === 'flow' ? 'Name this user journey' : 'What should the product do?'}
              onChange={(event) => setMainValue(event.target.value)}
            />
          )}
          {invalid === 'main' && <p id={`${id}-main-error`} className="form-error" role="alert">{mainError}</p>}
        </div>
        {draft.type !== 'overview' && (
          <fieldset className="planning-branches">
            <legend className="planning-field-label">Connected branch</legend>
            <div className="branch-picker">
              {planBranchesFor(template).map((branch) => (
                <label
                  key={branch.id}
                  className={draft.value.branch === branch.id ? 'selected' : ''}
                  style={{ '--branch-color': branch.color, '--branch-soft': branch.soft } as CSSProperties}
                >
                  <input
                    type="radio"
                    name="branch"
                    value={branch.id}
                    checked={draft.value.branch === branch.id}
                    onChange={() => {
                      if (draft.type === 'requirement') setDraft({ ...draft, value: { ...draft.value, branch: branch.id } })
                      else setDraft({ ...draft, value: { ...draft.value, branch: branch.id } })
                    }}
                  />
                  {branch.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {draft.type === 'requirement' && (
          <>
            <SelectField
              label="Priority"
              value={draft.value.priority}
              options={['High', 'Medium', 'Low']}
              onChange={(value) => setDraft({ ...draft, value: { ...draft.value, priority: value as Priority } })}
            />
            <label className="field">
              <span>Additional context <small>Optional</small></span>
              <textarea
                name="note"
                rows={3}
                placeholder="Add context for the design and development team..."
                value={draft.value.note}
                onChange={(event) => setDraft({ ...draft, value: { ...draft.value, note: event.target.value } })}
              />
            </label>
          </>
        )}
        {draft.type === 'flow' && (
          <div className="field">
            <label className="planning-field-label" htmlFor={`${id}-steps`}>Journey steps, separated by &gt;</label>
            <textarea
              id={`${id}-steps`}
              name="steps"
              ref={stepsField}
              required
              rows={3}
              aria-invalid={invalid === 'steps' || undefined}
              aria-describedby={invalid === 'steps' ? `${id}-steps-error` : undefined}
              placeholder={template === 'clinic'
                ? 'Choose a service > Pick a date > Confirm booking'
                : 'Open the page > Choose an option > Review the result'}
              value={draft.value.steps}
              onChange={(event) => {
                clearError('steps')
                setDraft({ ...draft, value: { ...draft.value, steps: event.target.value } })
              }}
            />
            {invalid === 'steps' && <p id={`${id}-steps-error`} className="form-error" role="alert">Enter at least one journey step.</p>}
          </div>
        )}
        {canDelete && confirmDelete && (
          <div className="planning-delete-confirm form-error" id={`${id}-delete`}>
            <p id={`${id}-delete-message`}>This {draft.type === 'flow' ? 'user flow' : 'requirement'} will be removed from the plan.</p>
            <button
              type="button"
              ref={keepButton}
              aria-describedby={`${id}-delete-message`}
              onClick={() => {
                setConfirmDelete(false)
                deleteButton.current?.focus()
              }}
            >
              Keep {draft.type === 'flow' ? 'user flow' : 'requirement'}
            </button>
            <button type="button" onClick={() => onRemove(draft)}>
              Remove {draft.type === 'flow' ? 'user flow' : 'requirement'}
            </button>
          </div>
        )}
        <div className="planning-editor-actions">
          {canDelete && (
            <button
              type="button"
              ref={deleteButton}
              className="delete-idea-button"
              aria-expanded={confirmDelete}
              aria-controls={confirmDelete ? `${id}-delete` : undefined}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 size={13} aria-hidden="true" />
              Delete
            </button>
          )}
          <button type="button" className="secondary-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-btn" disabled={confirmDelete}>
            {draft.type !== 'overview' && draft.isNew ? 'Add to plan' : 'Save changes'}
            <Check size={13} aria-hidden="true" />
          </button>
        </div>
      </form>
    </section>
  )
}
