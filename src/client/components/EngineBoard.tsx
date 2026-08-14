import { useMemo, useState } from 'react'

import type { EngineTask, TaskBoard } from '../api'
import { Badge, Button, Spinner } from './ui'

/**
 * A `task` on this engine is title + optional `due_at` + optional `done_at` —
 * there is no status field. So the columns are derived from those two dates
 * rather than read off the entity, and cards are not drag-reorderable: nothing
 * on the entity could record the move. The one interaction that maps onto a
 * real engine action is completion, which is why that is a control on the card.
 */
interface Column {
  id: string
  title: string
  hint: string
  accent: string
  match: (task: EngineTask, today: string) => boolean
  /**
   * A due date that would land a new task in this column, or null for "no due
   * date". Absent on Overdue and Done, where creating a task makes no sense —
   * you cannot file something as already late or already finished.
   */
  defaultDue?: (today: string) => string | null
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** `due_at` may be a date or a full timestamp; compare on the date part. */
const day = (value: string | null): string | null => (value ? value.slice(0, 10) : null)

const COLUMNS: Column[] = [
  {
    id: 'overdue',
    title: 'Overdue',
    hint: 'past due, still open',
    accent: 'text-rose-300',
    match: (task, today) => !task.doneAt && !!day(task.dueAt) && day(task.dueAt)! < today,
  },
  {
    id: 'week',
    title: 'This week',
    hint: 'due within 7 days',
    accent: 'text-amber-300',
    match: (task, today) => {
      const due = day(task.dueAt)
      return !task.doneAt && !!due && due >= today && due <= addDays(today, 7)
    },
    defaultDue: (today) => addDays(today, 3),
  },
  {
    id: 'month',
    title: 'Next 30 days',
    hint: '',
    accent: 'text-sky-300',
    match: (task, today) => {
      const due = day(task.dueAt)
      return !task.doneAt && !!due && due > addDays(today, 7) && due <= addDays(today, 30)
    },
    defaultDue: (today) => addDays(today, 21),
  },
  {
    id: 'later',
    title: 'Later',
    hint: 'beyond 30 days, or undated',
    accent: 'text-slate-300',
    match: (task, today) => {
      const due = day(task.dueAt)
      return !task.doneAt && (!due || due > addDays(today, 30))
    },
    defaultDue: () => null,
  },
  {
    id: 'done',
    title: 'Done',
    hint: 'done_at is set',
    accent: 'text-emerald-300',
    match: (task) => !!task.doneAt,
  },
]

/** Tags that say something about the state of the work, not its subject. */
const STATE_TAGS: Record<string, 'rose' | 'amber' | 'violet'> = {
  blocked: 'rose',
  slipped: 'amber',
  unowned: 'amber',
  commitment: 'violet',
  rewrite: 'violet',
}

interface Props {
  board: TaskBoard | null
  loading: boolean
  error: string | null
  /** From probe-tool: the board writes back only when the token can emit events. */
  canWrite: boolean
  onRefresh: () => void
  onToggleDone: (task: EngineTask, done: boolean) => Promise<void>
  onCreate: (input: { title: string; dueAt: string | null }) => Promise<void>
  onOpen: (task: EngineTask) => void
}

export default function EngineBoard({
  board,
  loading,
  error,
  canWrite,
  onRefresh,
  onToggleDone,
  onCreate,
  onOpen,
}: Props) {
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const today = useMemo(() => new Date().toISOString().slice(0, 10), [])

  const tags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const task of board?.tasks ?? []) {
      for (const tag of task.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [board])

  const visible = useMemo(
    () => (board?.tasks ?? []).filter((task) => !tagFilter || task.tags.includes(tagFilter)),
    [board, tagFilter],
  )

  if (error) {
    return (
      <div className="p-6">
        <div className="max-w-lg rounded-xl bg-rose-500/5 p-4 text-sm text-rose-200 ring-1 ring-inset ring-rose-400/20">
          <p className="font-medium">Could not read tasks from the engine</p>
          <p className="mt-1 text-xs text-rose-200/70">{error}</p>
          <Button className="mt-3" onClick={onRefresh}>
            Try again
          </Button>
        </div>
      </div>
    )
  }

  if (!board) {
    return (
      <div className="flex h-full items-center justify-center text-slate-500">
        <Spinner className="size-6" />
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 sm:px-6">
        <span className="text-xs text-slate-400">
          {board.totalCount} {board.totalCount === 1 ? 'task' : 'tasks'} in the engine
          {board.cached ? ' · cached' : ''}
        </span>
        {board.truncated && (
          <span className="rounded-md bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200 ring-1 ring-inset ring-amber-400/20">
            showing the first {board.tasks.length}
          </span>
        )}
        {!canWrite && (
          <span
            className="rounded-md bg-white/5 px-2 py-0.5 text-[11px] text-slate-400 ring-1 ring-inset ring-white/10"
            title="This token has no events:emit ability, so completing a task is not permitted."
          >
            read-only
          </span>
        )}
        <Button variant="ghost" onClick={onRefresh} title="Re-read tasks from the engine">
          {loading ? <Spinner /> : '↻'}
        </Button>

        {tags.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {tagFilter && (
              <button
                onClick={() => setTagFilter(null)}
                className="rounded-md px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-slate-100"
              >
                clear
              </button>
            )}
            {tags.slice(0, 10).map(([tag, count]) => (
              <button
                key={tag}
                onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] ring-1 ring-inset transition ${
                  tagFilter === tag
                    ? 'bg-sky-500/20 text-sky-200 ring-sky-400/40'
                    : 'bg-white/5 text-slate-400 ring-white/10 hover:text-slate-200'
                }`}
              >
                {tag} {count}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="scroll-thin flex flex-1 items-start gap-4 overflow-x-auto px-4 pt-3 pb-6 sm:px-6">
        {COLUMNS.map((column) => {
          const cards = visible.filter((task) => column.match(task, today))
          return (
            <section
              key={column.id}
              className="flex max-h-full w-72 shrink-0 flex-col rounded-xl bg-slate-900/60 ring-1 ring-inset ring-white/10 backdrop-blur-sm"
            >
              <header className="flex items-baseline gap-2 px-3 pt-3 pb-2">
                <h2 className={`text-sm font-semibold ${column.accent}`}>{column.title}</h2>
                <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-[11px] text-slate-400">
                  {cards.length}
                </span>
                {column.hint ? (
                  <span className="ml-auto truncate text-[10px] text-slate-600">{column.hint}</span>
                ) : null}
              </header>

              <div className="scroll-thin flex-1 space-y-2 overflow-y-auto px-2 pb-3">
                {cards.length === 0 ? (
                  <p className="px-1 py-2 text-[11px] text-slate-600">Nothing here.</p>
                ) : (
                  cards.map((task) => (
                    <TaskCard
                      key={task.slug}
                      task={task}
                      today={today}
                      canWrite={canWrite}
                      onToggleDone={onToggleDone}
                      onOpen={onOpen}
                    />
                  ))
                )}

                {/* A new task lands in whichever column its due date implies, so
                    the composer only appears where that is unambiguous. */}
                {canWrite && column.defaultDue ? (
                  <Composer
                    key={column.id}
                    initialDue={column.defaultDue(today)}
                    onCreate={onCreate}
                  />
                ) : null}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Creating a task writes straight to the engine via `create-task-tool`, which
 * mints the slug. Only title and due date are offered here — notes are markdown
 * with wikilink semantics, which belongs in the engine's own editor.
 */
function Composer({
  initialDue,
  onCreate,
}: {
  initialDue: string | null
  onCreate: (input: { title: string; dueAt: string | null }) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [due, setDue] = useState(initialDue ?? '')
  const [busy, setBusy] = useState(false)

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200"
      >
        + Add a task
      </button>
    )
  }

  return (
    <form
      className="rounded-lg bg-slate-950/60 p-2 ring-1 ring-inset ring-white/10"
      onSubmit={async (event) => {
        event.preventDefault()
        const clean = title.trim()
        if (!clean || busy) return
        setBusy(true)
        try {
          await onCreate({ title: clean, dueAt: due || null })
          setTitle('')
          setOpen(false)
          setDue(initialDue ?? '')
        } finally {
          setBusy(false)
        }
      }}
    >
      <textarea
        autoFocus
        rows={2}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
          if (event.key === 'Escape') setOpen(false)
        }}
        placeholder="What needs doing?"
        className="w-full resize-none rounded-md bg-transparent text-sm outline-none placeholder:text-slate-600"
      />
      <div className="mt-1.5 flex items-center gap-1.5">
        <input
          type="date"
          value={due}
          onChange={(event) => setDue(event.target.value)}
          className="rounded-md bg-white/5 px-1.5 py-1 text-[11px] text-slate-300 outline-none ring-1 ring-inset ring-white/10 focus:ring-sky-400/50"
        />
        <Button type="submit" variant="primary" disabled={busy || !title.trim()}>
          {busy ? <Spinner /> : 'Add'}
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

function TaskCard({
  task,
  today,
  canWrite,
  onToggleDone,
  onOpen,
}: {
  task: EngineTask
  today: string
  canWrite: boolean
  onToggleDone: (task: EngineTask, done: boolean) => Promise<void>
  onOpen: (task: EngineTask) => void
}) {
  const [busy, setBusy] = useState(false)
  const done = !!task.doneAt
  const due = day(task.dueAt)
  const overdue = !done && !!due && due < today

  return (
    <article
      onClick={() => onOpen(task)}
      className="group cursor-pointer rounded-lg bg-slate-800/80 p-2.5 shadow-sm ring-1 ring-inset ring-white/5 transition hover:ring-sky-400/40"
    >
      <div className="flex items-start gap-2">
        {canWrite ? (
          <button
            onClick={async (event) => {
              event.stopPropagation()
              setBusy(true)
              try {
                await onToggleDone(task, !done)
              } finally {
                setBusy(false)
              }
            }}
            disabled={busy}
            title={done ? 'Reopen this task in the engine' : 'Complete this task in the engine'}
            className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded border text-[10px] transition ${
              done
                ? 'border-emerald-400/50 bg-emerald-400/20 text-emerald-300'
                : 'border-white/20 text-transparent hover:border-sky-400/60 hover:text-sky-300/50'
            }`}
          >
            {busy ? '·' : '✓'}
          </button>
        ) : null}
        <p
          className={`flex-1 text-sm leading-snug ${done ? 'text-slate-500 line-through' : 'text-slate-100'}`}
        >
          {task.title}
        </p>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {due ? (
          <span className={`text-[11px] ${overdue ? 'text-rose-300' : 'text-slate-400'}`}>
            {overdue ? 'was due ' : 'due '}
            {due}
          </span>
        ) : null}
        {task.tags
          .filter((tag) => tag in STATE_TAGS)
          .map((tag) => (
            <Badge key={tag} tone={STATE_TAGS[tag]}>
              {tag}
            </Badge>
          ))}
        {task.links.length > 0 && (
          <span className="text-[10px] text-slate-600" title={`${task.links.length} linked entities`}>
            ⚯ {task.links.length}
          </span>
        )}
      </div>
    </article>
  )
}
