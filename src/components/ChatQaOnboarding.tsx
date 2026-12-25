import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, MessagesSquare, X } from 'lucide-react'
import {
  buildQaDraft,
  emptyQaAnswers,
  qaQuestions,
  suggestQaProjectName,
  type QaAnswers,
  type QaDraft,
} from '../chat-qa'
import { generatePlanTasks, type ProjectPlan } from '../planning'

/**
 * Chat-style Q&A onboarding (5 questions -> editable draft spec).
 * Everything stays in component state until "Simpan proyek" — the
 * parent performs the only storage write, so cancel/back mutates
 * nothing. No provider/model call happens here.
 */
export function ChatQaOnboarding({
  projects,
  onCancel,
  onSave,
}: {
  projects: string[]
  onCancel: () => void
  onSave: (name: string, draft: QaDraft) => string
}) {
  const [answers, setAnswers] = useState<QaAnswers>(emptyQaAnswers)
  const [step, setStep] = useState(0)
  const [draftPlan, setDraftPlan] = useState<ProjectPlan | null>(null)
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const question = qaQuestions[step]
  const reviewing = draftPlan !== null
  const trimmedName = name.trim()
  const nameError = !trimmedName
    ? 'Beri nama proyek dulu.'
    : trimmedName.length > 50
      ? 'Maksimal 50 karakter.'
      : projects.some((p) => p.trim().toLowerCase() === trimmedName.toLowerCase())
        ? 'Nama proyek ini sudah ada — draft tidak akan menimpa proyek lama.'
        : ''

  const draft = useMemo(
    () =>
      draftPlan
        ? {
            plan: draftPlan,
            tasks: generatePlanTasks(draftPlan, [], trimmedName || 'Proyek baru', 'blank'),
          }
        : null,
    [draftPlan, trimmedName],
  )

  useEffect(() => {
    if (!reviewing) inputRef.current?.focus()
    else headingRef.current?.focus()
  }, [step, reviewing])

  const setAnswer = (value: string) =>
    setAnswers((old) => ({ ...old, [question.id]: value }))

  const next = () => {
    if (question.required && !answers[question.id].trim()) {
      setError('Jawaban ini wajib — satu kalimat saja cukup.')
      inputRef.current?.focus()
      return
    }
    setError('')
    if (step < qaQuestions.length - 1) {
      setStep(step + 1)
      return
    }
    const built = buildQaDraft(answers, suggestQaProjectName(answers.idea))
    if (!built) {
      setStep(0)
      setError('Jawaban pertama wajib diisi.')
      return
    }
    if (!nameTouched) setName(suggestQaProjectName(answers.idea))
    setDraftPlan(built.plan)
  }

  const save = () => {
    if (!draft) return
    if (nameError) {
      setError(nameError)
      return
    }
    const failure = onSave(trimmedName, draft)
    if (failure) setError(failure)
  }

  return (
    <section className="chat-qa" aria-label="Onboarding tanya-jawab">
      <div className="chat-qa-head">
        <MessagesSquare size={18} aria-hidden="true" />
        <div>
          <h2>{reviewing ? 'Draft Planning spec kamu' : 'Bikin lewat tanya-jawab'}</h2>
          <p>
            {reviewing
              ? 'Deterministik dari jawabanmu, tanpa AI/provider. Edit dulu, simpan kalau sudah pas.'
              : '5 pertanyaan singkat, langsung jadi draft spec. Tanpa AI, tanpa API key, semua lokal.'}
          </p>
        </div>
      </div>

      {!reviewing ? (
        <>
          <ol className="chat-qa-thread">
            {qaQuestions.slice(0, step).map((q) => (
              <li key={q.id}>
                <p className="chat-qa-bubble is-question">{q.prompt}</p>
                <p className="chat-qa-bubble is-answer">
                  {answers[q.id].trim() || <em>Dilewati</em>}
                </p>
              </li>
            ))}
            <li>
              <p className="chat-qa-bubble is-question">
                {question.prompt}
                <span className="chat-qa-hint">{question.hint}</span>
              </p>
            </li>
          </ol>
          <label className="field" htmlFor="chat-qa-answer">
            <span>
              Pertanyaan {step + 1} dari {qaQuestions.length}
              {question.required ? ' (wajib)' : ' (boleh dilewati)'}
            </span>
            <textarea
              ref={inputRef}
              id="chat-qa-answer"
              rows={question.id === 'features' ? 4 : 2}
              placeholder={question.placeholder}
              value={answers[question.id]}
              onChange={(event) => setAnswer(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  next()
                }
              }}
            />
          </label>
          {error && (
            <p className="project-create-error" role="alert">{error}</p>
          )}
          <div className="project-create-actions">
            <button type="button" className="secondary-btn" onClick={onCancel}>
              <X size={14} /> Batal
            </button>
            {step > 0 && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => { setError(''); setStep(step - 1) }}
              >
                <ArrowLeft size={14} /> Kembali
              </button>
            )}
            <button type="button" className="primary-btn" onClick={next}>
              {step === qaQuestions.length - 1
                ? 'Buat draft spec'
                : answers[question.id].trim()
                  ? 'Lanjut'
                  : 'Lewati'}{' '}
              <ArrowRight size={15} />
            </button>
          </div>
        </>
      ) : (
        <>
          <h3 ref={headingRef} tabIndex={-1} className="chat-qa-review-title">
            Periksa &amp; edit sebelum disimpan
          </h3>
          <label className="field" htmlFor="chat-qa-name">
            <span>Nama proyek</span>
            <input
              id="chat-qa-name"
              type="text"
              autoComplete="off"
              value={name}
              aria-invalid={Boolean(nameTouched && nameError)}
              onChange={(event) => { setName(event.target.value); setNameTouched(true) }}
            />
          </label>
          {nameTouched && nameError && (
            <p className="project-create-error" role="alert">{nameError}</p>
          )}
          <label className="field" htmlFor="chat-qa-overview">
            <span>Ringkasan (Planning overview)</span>
            <textarea
              id="chat-qa-overview"
              rows={6}
              value={draftPlan.overview}
              onChange={(event) =>
                setDraftPlan({ ...draftPlan, overview: event.target.value })
              }
            />
          </label>
          <fieldset className="chat-qa-requirements">
            <legend>Fitur inti (requirements)</legend>
            {draftPlan.requirements.map((req, i) => (
              <div className="chat-qa-requirement" key={req.id}>
                <input
                  type="text"
                  aria-label={`Fitur ${i + 1}`}
                  value={req.text}
                  onChange={(event) =>
                    setDraftPlan({
                      ...draftPlan,
                      requirements: draftPlan.requirements.map((r) =>
                        r.id === req.id ? { ...r, text: event.target.value } : r,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  className="secondary-btn"
                  aria-label={`Hapus fitur ${i + 1}`}
                  disabled={draftPlan.requirements.length <= 1}
                  onClick={() =>
                    setDraftPlan({
                      ...draftPlan,
                      requirements: draftPlan.requirements.filter(
                        (r) => r.id !== req.id,
                      ),
                    })
                  }
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </fieldset>
          <label className="field" htmlFor="chat-qa-criteria">
            <span>Kriteria selesai (satu per baris)</span>
            <textarea
              id="chat-qa-criteria"
              rows={3}
              value={draftPlan.criteria.join('\n')}
              onChange={(event) =>
                setDraftPlan({
                  ...draftPlan,
                  criteria: event.target.value
                    .split('\n')
                    .map((line) => line.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
          <p className="chat-qa-tasks">
            Task awal yang akan dibuat: {draft?.tasks.length ?? 0} task
            (scope, review, dan satu task desain per fitur). Belum ada yang
            tersimpan sampai kamu klik simpan.
          </p>
          {error && (
            <p className="project-create-error" role="alert">{error}</p>
          )}
          <div className="project-create-actions">
            <button type="button" className="secondary-btn" onClick={onCancel}>
              <X size={14} /> Batal (tidak menyimpan apa pun)
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => { setError(''); setDraftPlan(null); setStep(qaQuestions.length - 1) }}
            >
              <ArrowLeft size={14} /> Edit jawaban
            </button>
            <button type="button" className="primary-btn" onClick={save}>
              <Check size={15} /> Simpan proyek
            </button>
          </div>
        </>
      )}
    </section>
  )
}
