import { useEffect } from 'react'

import type { EngineTask } from '../api'
import { Badge, Button } from './ui'

/**
 * Read view of one engine task. Everything shown comes from `entity-tool`:
 * frontmatter, the markdown body, and the entity-link graph. `url` is the
 * engine's own console deep link — it needs a sign-in on the engine with
 * `context.read`, so it is offered as a link for the operator, not a public URL.
 */
export default function TaskDialog({
  task,
  canWrite,
  busy,
  onToggleDone,
  onClose,
}: {
  task: EngineTask
  canWrite: boolean
  busy: boolean
  onToggleDone: (done: boolean) => void
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const done = !!task.doneAt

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
            <h2 className={`text-lg font-semibold ${done ? 'text-slate-400 line-through' : ''}`}>
              {task.title}
            </h2>
            <p className="mt-1 font-mono text-[11px] text-slate-500">task::{task.slug}</p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md px-2 py-1 text-slate-500 hover:bg-white/5 hover:text-slate-200"
          >
            ×
          </button>
        </header>

        <div className="space-y-4 p-4">
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <Field label="Due">{task.dueAt?.slice(0, 10) ?? '—'}</Field>
            <Field label="Done">{task.doneAt ? task.doneAt.slice(0, 10) : '—'}</Field>
            <Field label="Review">{task.reviewStatus ?? '—'}</Field>
            <Field label="Updated">{task.updatedAt?.slice(0, 10) ?? '—'}</Field>
          </dl>

          {task.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {task.tags.map((tag) => (
                <Badge key={tag}>{tag}</Badge>
              ))}
            </div>
          )}

          {task.notes ? (
            <div>
              <p className="text-[10px] tracking-wide text-slate-500 uppercase">Notes</p>
              <div className="scroll-thin mt-1 max-h-64 overflow-auto rounded-lg bg-slate-950/60 p-3 text-xs leading-relaxed whitespace-pre-wrap text-slate-300 ring-1 ring-inset ring-white/5">
                {task.notes}
              </div>
            </div>
          ) : null}

          {task.links.length > 0 && (
            <div>
              <p className="text-[10px] tracking-wide text-slate-500 uppercase">
                Linked entities ({task.links.length})
              </p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {task.links.map((link) => (
                  <span
                    key={`${link.type}::${link.slug}`}
                    className="rounded-md bg-white/5 px-2 py-1 font-mono text-[10px] text-slate-300 ring-1 ring-inset ring-white/10"
                    title={link.relation ?? undefined}
                  >
                    {link.type}::{link.slug}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-white/5 p-4">
          {task.url ? (
            <a
              href={task.url}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-sky-300 underline-offset-2 hover:underline"
              title="Opens this record in the engine's console (needs a sign-in there)"
            >
              Open in the engine console ↗
            </a>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            {canWrite ? (
              <Button variant="primary" size="md" disabled={busy} onClick={() => onToggleDone(!done)}>
                {busy ? 'Saving…' : done ? 'Reopen task' : 'Complete task'}
              </Button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[10px] tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className="mt-0.5 text-slate-200">{children}</dd>
    </div>
  )
}
