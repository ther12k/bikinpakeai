import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Copy,
  Eye,
  Link2,
  ShieldCheck,
} from 'lucide-react'
import {
  EVIDENCE_LABELS,
  EVIDENCE_LABEL_MEANING,
  PUBLIC_EXAMPLES,
  copyExampleToWorkspace,
  earnedEvidenceLabels,
  exampleRouteUrl,
  exampleShareUrl,
  type PublicExample,
  type PublicExampleRoute,
} from '../public-examples'
import { BrandMark } from './UI'

function Header() {
  return (
    <header className="examples-header">
      <a className="brand-lockup" href={window.location.pathname}>
        <BrandMark />
        <span>
          bikinpake<b>ai</b>
        </span>
      </a>
      <span className="examples-working-name">
        BikinBisa (working name) · public examples
      </span>
      <a className="secondary-btn" href={window.location.pathname}>
        Open workspace <ArrowUpRight size={14} />
      </a>
    </header>
  )
}

function EvidenceLegend({ example }: { example?: PublicExample }) {
  const earned = example ? earnedEvidenceLabels(example) : []
  return (
    <section className="examples-legend" aria-label="Evidence labels">
      <h2>
        <ShieldCheck size={16} /> Evidence labels — claimed vs not claimed
      </h2>
      <p>
        Every claim carries exactly one label. A label that is not earned is
        shown as <strong>not claimed</strong>, never implied by a green check.
      </p>
      <ul>
        {EVIDENCE_LABELS.map((label) => (
          <li key={label}>
            <span
              className={`evidence-chip ${earned.includes(label) ? 'earned' : 'unclaimed'}`}
            >
              {label}
              {example
                ? earned.includes(label)
                  ? ' · in this example'
                  : ' · not claimed'
                : ''}
            </span>
            <span>{EVIDENCE_LABEL_MEANING[label]}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function PublicExamplesGallery() {
  return (
    <div className="examples-page">
      <Header />
      <main className="examples-main">
        <p className="examples-eyebrow">
          <Eye size={14} /> Read-only · no login · nothing here can edit your
          workspace
        </p>
        <h1>See a whole project before you start one.</h1>
        <p className="examples-lede">
          Three complete walkthroughs — Planning, Tasks, Design, Development,
          Testing, Deploy — with honest evidence labels on every claim. Open
          one, share its link, or copy it into your own workspace as a new
          local project.
        </p>
        <div className="examples-grid">
          {PUBLIC_EXAMPLES.map((example) => (
            <article
              className="example-card"
              key={example.slug}
              style={{ borderTopColor: example.accent }}
            >
              <h2>{example.title}</h2>
              <p className="example-audience">{example.audience}</p>
              <p>{example.summary}</p>
              <p className="example-labels">
                {earnedEvidenceLabels(example).map((label) => (
                  <span className="evidence-chip earned" key={label}>
                    {label}
                  </span>
                ))}
                <span className="evidence-chip unclaimed">
                  {EVIDENCE_LABELS.length - earnedEvidenceLabels(example).length}{' '}
                  labels not claimed
                </span>
              </p>
              <a
                className="primary-btn example-open"
                href={exampleRouteUrl(window.location.href, example.slug)}
              >
                Open read-only example <ArrowUpRight size={14} />
              </a>
            </article>
          ))}
        </div>
        <EvidenceLegend />
      </main>
    </div>
  )
}

export function PublicExampleView({
  example,
  source,
}: {
  example: PublicExample
  source: 'static' | 'share'
}) {
  const [stageIndex, setStageIndex] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const stage = example.stages[stageIndex]
  const shareUrl = exampleShareUrl(window.location.href, example)
  const staticUrl = exampleRouteUrl(window.location.href, example.slug)

  const copyLink = async (url: string, label: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setNotice(`${label} copied. Anyone with it can open this read-only example — no login.`)
      setError('')
    } catch {
      setError(`Copy failed; the ${label.toLowerCase()} is shown below for manual copying.`)
    }
  }

  const copyToWorkspace = () => {
    try {
      const { name } = copyExampleToWorkspace(localStorage, example)
      setNotice(`Copied as “${name}” in this browser. Opening your workspace…`)
      setError('')
      window.location.assign(window.location.pathname)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Copy failed; nothing was changed.',
      )
    }
  }

  return (
    <div className="examples-page">
      <Header />
      <main className="examples-main">
        <a
          className="examples-back"
          href={`${window.location.pathname}?view=examples`}
        >
          <ArrowLeft size={14} /> All public examples
        </a>
        <p className="examples-eyebrow">
          <Eye size={14} /> Read-only {source === 'share' ? 'share snapshot' : 'public example'} ·
          no login · the source cannot be edited from here
        </p>
        <h1>{example.title}</h1>
        <p className="examples-lede">{example.summary}</p>
        <p className="example-audience">For: {example.audience}</p>

        <div className="example-actions">
          <button className="primary-btn" onClick={copyToWorkspace}>
            <Copy size={15} /> Copy to my workspace
          </button>
          <button
            className="secondary-btn"
            onClick={() => void copyLink(shareUrl, 'Share link')}
          >
            <Link2 size={15} /> Copy share link
          </button>
          <button
            className="secondary-btn"
            onClick={() => void copyLink(staticUrl, 'Example link')}
          >
            <Link2 size={15} /> Copy example link
          </button>
        </div>
        {notice && (
          <p className="examples-notice" role="status">
            <Check size={14} /> {notice}
          </p>
        )}
        {error && (
          <p className="examples-error" role="alert">
            {error}
          </p>
        )}
        <label className="field examples-share-field">
          <span>Share link (snapshot travels in the link itself)</span>
          <input readOnly value={shareUrl} onFocus={(e) => e.target.select()} />
        </label>

        <nav className="example-stages" aria-label="Project stages">
          {example.stages.map((entry, index) => (
            <button
              key={entry.stage}
              className={index === stageIndex ? 'selected' : ''}
              aria-current={index === stageIndex ? 'step' : undefined}
              onClick={() => setStageIndex(index)}
            >
              <span>{index + 1}</span> {entry.stage}
            </button>
          ))}
        </nav>

        <section
          className="example-stage"
          style={{ borderTopColor: example.accent }}
          aria-label={`${stage.stage} stage`}
        >
          <h2>
            {stageIndex + 1}. {stage.stage}
          </h2>
          <p className="example-goal">{stage.goal}</p>
          <ul className="example-items">
            {stage.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {stage.evidence.map((entry) => (
            <article className="example-evidence" key={entry.claim}>
              <span className="evidence-chip earned">{entry.label}</span>
              <p>
                <strong>{entry.claim}</strong>
              </p>
              <p>
                <span>Basis:</span> {entry.basis}
              </p>
              <p>
                <span>Limitation:</span> {entry.limitation}
              </p>
            </article>
          ))}
          <div className="example-stage-nav">
            <button
              className="secondary-btn"
              disabled={stageIndex === 0}
              onClick={() => setStageIndex(stageIndex - 1)}
            >
              <ArrowLeft size={14} /> Previous stage
            </button>
            <button
              className="secondary-btn"
              disabled={stageIndex === example.stages.length - 1}
              onClick={() => setStageIndex(stageIndex + 1)}
            >
              Next stage <ArrowUpRight size={14} />
            </button>
          </div>
        </section>

        <EvidenceLegend example={example} />
      </main>
    </div>
  )
}

export function PublicExampleInvalid({ reason }: { reason: string }) {
  return (
    <div className="examples-page">
      <Header />
      <main className="examples-main">
        <h1>This example link could not be opened.</h1>
        <p className="examples-lede">{reason}</p>
        <p>
          Nothing was changed in your workspace. Ask the sender for a fresh
          link, or browse the bundled public examples instead.
        </p>
        <a
          className="primary-btn example-open"
          href={`${window.location.pathname}?view=examples`}
        >
          Browse public examples <ArrowUpRight size={14} />
        </a>
      </main>
    </div>
  )
}

export function PublicExampleRouteView({ route }: { route: PublicExampleRoute }) {
  if (route.kind === 'gallery') return <PublicExamplesGallery />
  if (route.kind === 'invalid') return <PublicExampleInvalid reason={route.reason} />
  return <PublicExampleView example={route.example} source={route.source} />
}
