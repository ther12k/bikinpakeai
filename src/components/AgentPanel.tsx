import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Check,
  CircleDot,
  CornerDownLeft,
  Layers2,
  Plus,
  Sparkles,
  X,
} from 'lucide-react'
import { makeId, nowTime, useStored, type Message, type ProjectTemplate, type Screen } from '../model'
import { projectKey } from '../storage-keys'
import { CheckLine, Dropdown, MenuItem } from './UI'

type Props = {
  mode: 'Design' | 'Planning'
  template?: ProjectTemplate
  project: string
  screens: Screen[]
  onRequest: (text: string) => string
}
export function AgentPanel({ mode, project, screens, onRequest, template = 'clinic' }: Props) {
  const isDesign = mode === 'Design'
  const [messages, setMessages] = useStored<Message[]>(
    projectKey(`chat-${mode}`, project),
    template === 'blank' ? [] : [
      {
        id: 'brief',
        role: 'user',
        text: isDesign
          ? `Create a clean, modern design for ${project}. Include a booking flow and a patient dashboard.`
          : `Plan a dental clinic app for ${project} with online booking, patient records, and an admin dashboard.`,
        time: '10:42 AM',
      },
      {
        id: 'response',
        role: 'agent',
        text: isDesign
          ? `Your design for ${project} is ready. Here's what I've included:`
          : `I've prepared the product plan for ${project}, with a focused MVP scope.`,
        list: isDesign
          ? [
              'A welcoming landing page',
              'Appointment booking flow',
              'Patient & admin dashboards',
              'Patient and treatment records',
            ]
          : [
              'Product overview and requirements',
              'Three core user flows',
              'Clear acceptance criteria',
              'A prioritized MVP scope',
            ],
        followup: isDesign
          ? 'Take a look around. We can refine the colors, layout, or individual screens.'
          : 'Explore the mind map, refine your ideas, then generate a task board before moving into design.',
        time: '10:43 AM',
      },
    ],
  )
  const [draft, setDraft] = useState('')
  const [context, setContext] = useState('')
  const [thinking, setThinking] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (messages.length > 2 || thinking)
      scroll.current?.scrollTo({
        top: scroll.current.scrollHeight,
        behavior: 'smooth',
      })
  }, [messages.length, thinking])
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )
  const send = () => {
    const text = draft.trim()
    if (!text || thinking) return
    const content = context ? `${context}: ${text}` : text
    setMessages((m) => [
      ...m,
      { id: makeId(), role: 'user', text: content, time: nowTime() },
    ])
    setDraft('')
    setContext('')
    setThinking(true)
    timer.current = setTimeout(() => {
      const response = onRequest(text)
      setMessages((m) => [
        ...m,
        { id: makeId(), role: 'agent', text: response, time: nowTime() },
      ])
      setThinking(false)
    }, 750)
  }
  return (
    <aside className="panel agent-panel">
      <div className="panel-heading agent-heading">
        <span className="agent-heading-icon">
          <Sparkles size={18} />
        </span>
        <h2>AI {mode} Agent</h2>
        <span className="small-tag amber" title="Local scripted replies; no AI service is connected">
          Simulated
        </span>
      </div>
      <div className="conversation" ref={scroll}>
        {messages.length > 0 ? (
          <div className="day-divider">
            <i />
            <span>Today</span>
            <i />
          </div>
        ) : (
          <div className="empty-state">
            <h3>No messages yet</h3>
            <p>{isDesign ? 'Ask to add a screen or update your project styles.' : 'Send a note about your product plan.'}</p>
          </div>
        )}
        {messages.map((message) => (
          <div className={`message-entry ${message.role}`} key={message.id}>
            <div className="message-byline">
              {message.role === 'agent' && (
                <span className="agent-avatar">
                  <Sparkles size={12} fill="currentColor" />
                </span>
              )}
              <strong>
                {message.role === 'user' ? 'You' : `${mode} Agent`}
              </strong>
              <time>{message.time}</time>
            </div>
            <div className="message-bubble">
              <p>{message.text}</p>
              {message.list && (
                <ul>
                  {message.list.map((item) => (
                    <CheckLine key={item}>{item}</CheckLine>
                  ))}
                </ul>
              )}
              {message.followup && (
                <p className="message-followup">{message.followup}</p>
              )}
            </div>
          </div>
        ))}
        {thinking && (
          <div className="typing-indicator" aria-label="Preparing reply">
            <Sparkles size={13} />
            <i />
            <i />
            <i />
          </div>
        )}
      </div>
      <div className="composer-wrap">
        <form
          className="chat-composer"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          {context && (
            <div className="context-chip">
              <Layers2 size={11} />
              {context}
              <button
                type="button"
                aria-label="Remove context"
                onClick={() => setContext('')}
              >
                <X size={11} />
              </button>
            </div>
          )}
          <textarea
            ref={input}
            aria-label={`Message the ${mode.toLowerCase()} agent`}
            placeholder={
              isDesign ? 'Refine the design...' : 'Refine the plan...'
            }
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
          />
          <div className="composer-tools">
            {screens.length > 0 && <Dropdown
              label="Attach screen context"
              className="composer-attach"
              trigger={
                <>
                  <Plus size={15} />
                  <span>Context</span>
                </>
              }
            >
              {(close) => (
                <>
                  <div className="menu-label">ATTACH A SCREEN</div>
                  {screens.map((s) => (
                    <MenuItem
                      key={s.id}
                      icon={CircleDot}
                      selected={s.name === context}
                      onClick={() => {
                        setContext(s.name)
                        close()
                        input.current?.focus()
                      }}
                    >
                      {s.name}
                    </MenuItem>
                  ))}
                </>
              )}
            </Dropdown>}
            <span className="send-shortcut">
              <CornerDownLeft size={11} />
            </span>
            <button
              type="submit"
              className="send-btn"
              aria-label="Send message"
              disabled={!draft.trim() || thinking}
            >
              <ArrowUp size={16} strokeWidth={2.2} />
            </button>
          </div>
        </form>
        <div className="agent-footnote">
          <Check size={10} /> Connected to your workspace
        </div>
      </div>
    </aside>
  )
}
