import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Check, Copy, FolderPlus, MessagesSquare, Upload } from 'lucide-react'
import { copyTextToClipboard } from '../clipboard'
import {
  CLI_WALKTHROUGH,
  EXAMPLE_IDEA,
  FIRST_VALUE_STEPS,
  VALUE_PROP,
  recordFirstValueEvent,
  recordQaProjectCreated,
} from '../first-value'
import { ChatQaOnboarding } from './ChatQaOnboarding'
import { saveQaProject } from '../chat-qa'
import { clearStoredSessionState, type ProjectTemplate } from '../model'
import { BrandMark, Tooth } from './UI'
import {
  snapshotOverwritesProject,
  SnapshotError,
} from '../project-snapshot'
import {
  getBrowserStore,
  parseAnySnapshot,
  importV1CrossStore,
  importV2CrossStore,
} from '../project-store'

const sampleName = 'Klinik Gigi'
const startingPoints = [
  {
    id: 'blank',
    label: 'Blank project',
    description: 'Start with an empty plan, task board, and design workspace.',
    icon: FolderPlus,
  },
  {
    id: 'clinic',
    label: sampleName,
    description: 'Explore a sample project with a clinic plan and eight design screens.',
    icon: Tooth,
  },
] as const

export function CreateProjectPage({
  projects,
  onCancel,
  onCreate,
}: {
  projects: string[]
  onCancel?: () => void
  onCreate: (name: string, template: ProjectTemplate) => void
}) {
  const [name, setName] = useState('')
  const [template, setTemplate] = useState<ProjectTemplate>('blank')
  const [touched, setTouched] = useState(false)
  const [importError, setImportError] = useState('')
  const [qaMode, setQaMode] = useState(false)
  const [copied, setCopied] = useState<'example' | 'cli' | 'failed' | ''>('')
  const importInput = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const trimmedName = name.trim()
  const hasProject = (candidate: string) =>
    projects.some((project) => project.trim().toLowerCase() === candidate.toLowerCase())
  const nameError = !trimmedName
    ? 'Enter a project name.'
    : trimmedName.length > 50
      ? 'Use 50 characters or fewer.'
      : hasProject(trimmedName)
        ? 'A project with this name already exists.'
        : ''
  const error = touched ? nameError : ''

  useEffect(() => {
    document.title = 'Create a project | bikinpakeai'
    heading.current?.focus()
    recordFirstValueEvent(localStorage, 'viewed')
  }, [])

  const copyJourneyText = async (kind: 'example' | 'cli', text: string) => {
    const ok = await copyTextToClipboard(text)
    if (ok) recordFirstValueEvent(localStorage, kind === 'example' ? 'example_copied' : 'cli_copied')
    setCopied(ok ? kind : 'failed')
  }

  const chooseTemplate = (next: ProjectTemplate) => {
    if (next === template) return
    if (next === 'clinic' && !trimmedName) {
      if (!hasProject(sampleName)) setName(sampleName)
    } else if (next === 'blank' && name === sampleName) {
      setName('')
    }
    setTemplate(next)
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setTouched(true)
    if (nameError) {
      nameInput.current?.focus()
      return
    }
    recordFirstValueEvent(localStorage, 'project_created')
    onCreate(trimmedName, template)
  }

  return (
    <div className="project-create">
      <header className="project-create-header">
        <div className="brand-lockup">
          <BrandMark />
          <span>bikinpake<b>ai</b></span>
        </div>
        {onCancel && (
          <button className="secondary-btn project-create-back" onClick={onCancel}>
            <ArrowLeft size={15} /> Back to workspace
          </button>
        )}
      </header>
      <main className="project-create-main">
        <div className="project-create-intro">
          <h1 ref={heading} tabIndex={-1}>{VALUE_PROP}</h1>
          <p>
            Dari ide sampai bukti implementasi dalam enam tahap: Planning, Tasks,
            Design, Development, Testing, Deploy. Mulai dari contoh, atau langsung
            buat project pertamamu di bawah.
          </p>
        </div>
        <section className="first-value" aria-label="Cara kerja bikinpakeai">
          <ol className="first-value-steps">
            {FIRST_VALUE_STEPS.map((step) => (
              <li key={step.id}>
                <strong>{step.title}</strong>
                <span>{step.detail}</span>
              </li>
            ))}
          </ol>
          <div className="first-value-copy">
            <p className="first-value-example">“{EXAMPLE_IDEA}”</p>
            <div className="first-value-actions">
              <button type="button" className="secondary-btn" onClick={() => void copyJourneyText('example', EXAMPLE_IDEA)}>
                <Copy size={14} /> Salin contoh ide
              </button>
              <button type="button" className="secondary-btn" onClick={() => void copyJourneyText('cli', CLI_WALKTHROUGH)}>
                <Copy size={14} /> Salin perintah CLI
              </button>
            </div>
            <pre className="first-value-cli" aria-label="Perintah CLI lokal">{CLI_WALKTHROUGH}</pre>
            {copied && (
              <p className="first-value-copied" role="status">
                {copied === 'failed'
                  ? 'Copy gagal di browser ini — teksnya bisa disalin manual dari atas.'
                  : copied === 'example'
                    ? 'Contoh ide tersalin. Tempel di Planning project barumu.'
                    : 'Perintah CLI tersalin. Export dulu handoff + result ke folder tujuan, lalu jalankan dari folder repo bikinpakeai dengan path folder itu (atau ganti . dengan path file-nya).'}
              </p>
            )}
            <p className="first-value-privacy">
              Semua lokal: project dan hitungan langkah tersimpan di browser ini saja,
              tidak dikirim ke mana pun.
            </p>
          </div>
        </section>
        {qaMode ? (
          <ChatQaOnboarding
            projects={projects}
            onCancel={() => setQaMode(false)}
            onSave={(qaName, draft) => {
              try {
                saveQaProject(localStorage, qaName, draft)
                recordQaProjectCreated(localStorage, '')
                window.location.assign(window.location.pathname)
                return ''
              } catch (cause) {
                return cause instanceof Error
                  ? cause.message
                  : 'Save failed; nothing was changed.'
              }
            }}
          />
        ) : (
        <>
        <div className="project-create-import">
          <span>Belum tahu mulai dari mana?</span>
          <button
            type="button"
            className="primary-btn"
            onClick={() => { recordFirstValueEvent(localStorage, 'qa_started'); setQaMode(true) }}
          >
            <MessagesSquare size={14} /> Jawab 5 pertanyaan, jadi draft spec
          </button>
        </div>
        <form className="project-create-form" onSubmit={submit} noValidate>
          <label className="field" htmlFor="new-project-name">
            <span>Project name</span>
            <input
              ref={nameInput}
              id="new-project-name"
              name="project-name"
              type="text"
              placeholder="e.g. Inventory workspace"
              required
              autoComplete="off"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'new-project-error' : undefined}
              value={name}
              onBlur={() => {
                if (trimmedName) setTouched(true)
              }}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {error && <p id="new-project-error" className="project-create-error" role="alert">{error}</p>}
          <fieldset className="project-create-options">
            <legend>Starting point</legend>
            {startingPoints.map(({ id, label, description, icon: Icon }) => (
              <label className="project-create-option" key={id}>
                <input
                  type="radio"
                  name="project-template"
                  value={id}
                  checked={template === id}
                  onChange={() => chooseTemplate(id)}
                  aria-labelledby={`project-template-${id}`}
                  aria-describedby={`project-template-${id}-help`}
                />
                <span className="project-create-option-content">
                  <span className="project-create-option-icon" aria-hidden="true"><Icon size={19} /></span>
                  <span className="project-create-option-copy">
                    <strong id={`project-template-${id}`}>{label}</strong>
                    {id === 'clinic' && <span className="project-create-sample">Sample</span>}
                    <span id={`project-template-${id}-help`}>{description}</span>
                  </span>
                  <span className="project-create-indicator" aria-hidden="true"><Check size={12} strokeWidth={2.5} /></span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="project-create-actions">
            {onCancel && <button type="button" className="secondary-btn" onClick={onCancel}>Cancel</button>}
            <button type="submit" className="primary-btn">Create project <ArrowRight size={15} /></button>
          </div>
        </form>
        <div className="project-create-import">
          <span>Already have a project snapshot?</span>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => importInput.current?.click()}
          >
            <Upload size={14} /> Import project JSON
          </button>
          <input
            ref={importInput}
            type="file"
            accept="application/json,.json"
            aria-label="Import project JSON file"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (!file) return
              try {
                if (file.size > 5 * 1024 * 1024)
                  throw new SnapshotError('Snapshot file is larger than 5 MB and cannot be imported.')
                const parsed = parseAnySnapshot(await file.text())
                const store = getBrowserStore()
                if (parsed.version === 1) {
                  const snapshot = parsed.snapshot
                  if (
                    snapshotOverwritesProject(localStorage, snapshot) &&
                    !window.confirm(
                      `Importing will replace the existing "${snapshot.project.name}" project in this browser. Continue?`,
                    )
                  ) {
                    setImportError('Import cancelled.')
                    return
                  }
                  await importV1CrossStore(localStorage, store, snapshot)
                } else {
                  let outcome = await importV2CrossStore(localStorage, store, parsed.snapshot)
                  if (outcome.status === 'overlap') {
                    if (window.confirm(`"${outcome.existing.name}" already exists here. OK = replace it, Cancel = choose keep-both/skip.`)) {
                      outcome = await importV2CrossStore(localStorage, store, parsed.snapshot, 'replace')
                    } else if (window.confirm('Keep both projects (imported copy gets a new name)? Cancel = skip import.')) {
                      outcome = await importV2CrossStore(localStorage, store, parsed.snapshot, 'keep-both')
                    } else {
                      setImportError('Import skipped.')
                      return
                    }
                  }
                  if (outcome.status === 'skipped' || outcome.status === 'overlap') {
                    setImportError('Import skipped.')
                    return
                  }
                  const record = await store.load(outcome.projectId)
                  if (!record) throw new SnapshotError('Imported project could not be read back.')
                  if (record.envReviewRequired)
                    window.alert('Imported environment values are flagged for review before use.')
                }
                clearStoredSessionState()
                window.location.reload()
              } catch (error) {
                setImportError(
                  error instanceof SnapshotError
                    ? `Import failed: ${error.message}`
                    : 'Import failed: could not read that file.',
                )
              }
            }}
          />
        </div>
        {importError && (
          <p className="project-create-error" role="alert">{importError}</p>
        )}
        <div className="project-create-import">
          <span>Want to see a finished walkthrough first?</span>
          <a
            className="secondary-btn"
            href={`${window.location.pathname}?view=examples`}
          >
            Explore public examples (read-only, no login)
          </a>
        </div>
        </>
        )}
        <p className="project-create-storage">Projects are saved in this browser.</p>
      </main>
    </div>
  )
}
