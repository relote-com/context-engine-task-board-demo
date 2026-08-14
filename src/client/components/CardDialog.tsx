import { useEffect, useState } from 'react'

import { ScopeDenied, api, type Card } from '../api'
import { renderResult, toolLabel, type JsonSchema, type McpTool } from '../engine'
import { Badge, Button, Denied, ResultView, Spinner } from './ui'

interface Props {
  card: Card
  listTitle: string
  /** The engine's brief-assembling tool, when this token can reach one. */
  briefTool: McpTool | null
  onClose: () => void
  onSave: (patch: { title?: string; description?: string }) => Promise<void>
  onDelete: () => Promise<void>
  onToolCalled: (name: string) => void
}

/** First string-ish property, so the brief gets a subject without guessing names. */
function subjectField(schema: JsonSchema | undefined): string | null {
  const entries = Object.entries(schema?.properties ?? {})
  const required = schema?.required ?? []
  const preferred =
    entries.find(([key]) => required.includes(key) && /subject|topic|query|about|title|prompt|q/i.test(key)) ??
    entries.find(([key]) => /subject|topic|query|about|title|prompt|q/i.test(key)) ??
    entries.find(([, value]) => value.type === 'string' || value.type === undefined)
  return preferred?.[0] ?? null
}

export default function CardDialog({
  card,
  listTitle,
  briefTool,
  onClose,
  onSave,
  onDelete,
  onToolCalled,
}: Props) {
  const [title, setTitle] = useState(card.title)
  const [description, setDescription] = useState(card.description)
  const [saving, setSaving] = useState(false)
  const [brief, setBrief] = useState<{
    status: 'idle' | 'loading' | 'ok' | 'denied' | 'error'
    text?: string
    json?: unknown
    message?: string
  }>({ status: 'idle' })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const dirty = title !== card.title || description !== card.description

  async function assembleBrief() {
    if (!briefTool) return
    setBrief({ status: 'loading' })
    try {
      const field = subjectField(briefTool.inputSchema)
      const args: Record<string, unknown> = field ? { [field]: card.title } : {}
      // A brief is assembled fresh for the subject rather than served stale.
      const { result } = await api.call(briefTool.name, args, { refresh: true })
      onToolCalled(briefTool.name)
      const rendered = renderResult(result)
      if (rendered.isError) {
        setBrief({ status: 'error', message: rendered.text || 'The engine could not assemble a brief.' })
        return
      }
      setBrief({ status: 'ok', text: rendered.text, json: rendered.json })
    } catch (error) {
      if (error instanceof ScopeDenied) setBrief({ status: 'denied', message: error.message })
      else setBrief({ status: 'error', message: (error as Error).message })
    }
  }

  function appendBriefToCard() {
    const body = brief.text?.trim() || (brief.json ? JSON.stringify(brief.json, null, 2) : '')
    if (!body) return
    setDescription((current) => `${current}${current ? '\n\n' : ''}## Brief\n\n${body}`.slice(0, 8000))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/70 p-4 backdrop-blur-sm sm:p-8"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl bg-slate-900 shadow-2xl ring-1 ring-white/10"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-white/5 p-4">
          <div className="min-w-0 flex-1">
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="w-full rounded-lg bg-transparent text-lg font-semibold outline-none focus:bg-slate-950/60 focus:px-2 focus:py-1 focus:ring-1 focus:ring-sky-400/50"
            />
            <p className="mt-1 flex items-center gap-2 text-xs text-slate-500">
              in <span className="text-slate-300">{listTitle}</span>
              {card.engine_ref ? <Badge tone="violet">{card.engine_ref}</Badge> : null}
            </p>
          </div>
          <button onClick={onClose} className="rounded-md px-2 py-1 text-slate-500 hover:bg-white/5 hover:text-slate-200">
            ×
          </button>
        </header>

        <div className="space-y-4 p-4">
          <div>
            <label className="text-[10px] tracking-wide text-slate-500 uppercase">Description</label>
            <textarea
              rows={8}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Add more detail…"
              className="mt-1 w-full resize-y rounded-lg bg-slate-950/60 p-3 font-mono text-xs leading-relaxed outline-none ring-1 ring-inset ring-white/10 placeholder:text-slate-600 focus:ring-sky-400/50"
            />
          </div>

          {/* Shown only when this token can actually assemble a brief. */}
          {briefTool ? (
            <div className="rounded-xl bg-slate-950/40 p-3 ring-1 ring-inset ring-white/5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-slate-100">Assemble a brief</p>
                  <p className="text-[11px] text-slate-500">
                    via <span className="font-mono">{toolLabel(briefTool)}</span> on the engine
                  </p>
                </div>
                <Button variant="primary" onClick={() => void assembleBrief()} disabled={brief.status === 'loading'}>
                  {brief.status === 'loading' ? <Spinner /> : 'Assemble'}
                </Button>
              </div>

              {brief.status === 'denied' && (
                <div className="mt-3">
                  <Denied message={brief.message ?? ''} />
                </div>
              )}
              {brief.status === 'error' && (
                <p className="mt-3 rounded-lg bg-rose-500/5 px-3 py-2 text-xs text-rose-300 ring-1 ring-inset ring-rose-400/20">
                  {brief.message}
                </p>
              )}
              {brief.status === 'ok' && (
                <div className="mt-3 space-y-2">
                  <ResultView text={brief.text ?? ''} json={brief.json ?? null} />
                  <Button onClick={appendBriefToCard}>Append to description</Button>
                </div>
              )}
            </div>
          ) : null}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-white/5 p-4">
          <Button
            variant="danger"
            onClick={() => {
              if (confirm('Delete this card?')) void onDelete()
            }}
          >
            Delete card
          </Button>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={!dirty || saving}
              onClick={async () => {
                setSaving(true)
                try {
                  await onSave({ title: title.trim() || card.title, description })
                } finally {
                  setSaving(false)
                }
              }}
            >
              {saving ? <Spinner /> : 'Save'}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  )
}
