import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  ReauthRequired,
  ScopeDenied,
  api,
  signIn,
  type Board as BoardData,
  type Card,
  type EngineTask,
  type Me,
  type TaskBoard,
} from './api'
import { extractAbilities, hasAbility, looksLikeBriefAssembler, type McpTool } from './engine'
import Board from './components/Board'
import CardDialog from './components/CardDialog'
import EngineBoard from './components/EngineBoard'
import EnginePanel from './components/EnginePanel'
import TaskDialog from './components/TaskDialog'
import { Badge, Button, Spinner } from './components/ui'

export default function App() {
  const [me, setMe] = useState<Me | null>(null)
  const [board, setBoard] = useState<BoardData | null>(null)
  const [abilities, setAbilities] = useState<string[]>([])
  const [abilitiesError, setAbilitiesError] = useState<string | null>(null)
  const [tools, setTools] = useState<McpTool[]>([])
  const [toolsError, setToolsError] = useState<string | null>(null)
  const [engineLoading, setEngineLoading] = useState(false)
  const [taskBoard, setTaskBoard] = useState<TaskBoard | null>(null)
  const [taskError, setTaskError] = useState<string | null>(null)
  const [taskLoading, setTaskLoading] = useState(false)
  const [openTaskSlug, setOpenTaskSlug] = useState<string | null>(null)
  const [savingTask, setSavingTask] = useState(false)
  const [view, setView] = useState<'engine' | 'local'>('engine')
  const [openCardId, setOpenCardId] = useState<string | null>(null)
  const [calledTools, setCalledTools] = useState<string[]>([])
  const [reauth, setReauth] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const authError = useMemo(() => new URLSearchParams(window.location.search).get('auth_error'), [])

  /** A 401 anywhere means the token expired or was revoked: back to sign-in. */
  const guard = useCallback(async <T,>(work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work()
    } catch (failure) {
      if (failure instanceof ReauthRequired) {
        setReauth(true)
        return null
      }
      if (!(failure instanceof ScopeDenied)) setError((failure as Error).message)
      throw failure
    }
  }, [])

  useEffect(() => {
    void api
      .me()
      .then(setMe)
      .catch(() => setMe({ authenticated: false, requestedScopes: '' }))
  }, [])

  const loadEngine = useCallback(
    async (refresh = false) => {
      setEngineLoading(true)
      // probe-tool first: it reports the abilities this token really holds,
      // and the UI is built from that rather than from the requested scopes.
      await guard(async () => {
        try {
          const { result } = await api.abilities(refresh)
          setAbilities(extractAbilities(result))
          setAbilitiesError(null)
        } catch (failure) {
          if (failure instanceof ReauthRequired) throw failure
          setAbilitiesError((failure as Error).message)
        }

        try {
          const { result } = await api.tools(refresh)
          setTools(result.tools ?? [])
          setToolsError(null)
        } catch (failure) {
          if (failure instanceof ReauthRequired) throw failure
          setToolsError((failure as Error).message)
        }
        return null
      }).catch(() => undefined)
      setEngineLoading(false)
    },
    [guard],
  )

  const loadTasks = useCallback(
    async (refresh = false) => {
      setTaskLoading(true)
      try {
        const data = await guard(() => api.engineTasks(refresh))
        if (data) {
          setTaskBoard(data)
          setTaskError(null)
        }
      } catch (failure) {
        setTaskError((failure as Error).message)
      } finally {
        setTaskLoading(false)
      }
    },
    [guard],
  )

  useEffect(() => {
    if (!me?.authenticated) return
    void guard(() => api.board()).then((data) => data && setBoard(data)).catch(() => undefined)
    void loadEngine()
    void loadTasks()
  }, [me?.authenticated, guard, loadEngine, loadTasks])

  /** Completing a task needs events:emit; probe-tool says whether we have it. */
  const canWriteTasks = useMemo(
    () => abilities.length > 0 && hasAbility(abilities, 'events:emit'),
    [abilities],
  )

  const toggleTaskDone = useCallback(
    async (task: EngineTask, done: boolean) => {
      setSavingTask(true)
      try {
        const result = await guard(() => api.setTaskDone(task.slug, done))
        if (result?.task) {
          const updated = result.task
          setTaskBoard((current) =>
            current
              ? { ...current, tasks: current.tasks.map((t) => (t.slug === updated.slug ? updated : t)) }
              : current,
          )
        }
      } catch (failure) {
        setError(
          failure instanceof ScopeDenied
            ? `The engine would not change "${task.title}": ${failure.message}`
            : (failure as Error).message,
        )
      } finally {
        setSavingTask(false)
      }
    },
    [guard],
  )

  const openTask = useMemo(
    () => taskBoard?.tasks.find((task) => task.slug === openTaskSlug) ?? null,
    [taskBoard, openTaskSlug],
  )

  const mutate = useCallback(
    (work: () => Promise<BoardData>) =>
      guard(work)
        .then((data) => {
          if (data) setBoard(data)
        })
        .catch(() => undefined),
    [guard],
  )

  const noteToolCall = useCallback((name: string) => {
    setCalledTools((current) => (current.includes(name) ? current : [...current, name]))
  }, [])

  const briefTool = useMemo(() => {
    if (!hasAbility(abilities, 'briefs:assemble')) return null
    return tools.find(looksLikeBriefAssembler) ?? null
  }, [tools, abilities])

  const openCard: { card: Card; listTitle: string } | null = useMemo(() => {
    if (!board || !openCardId) return null
    for (const list of board.lists) {
      const card = list.cards.find((item) => item.id === openCardId)
      if (card) return { card, listTitle: list.title }
    }
    return null
  }, [board, openCardId])

  if (me === null) {
    return (
      <div className="flex h-full items-center justify-center text-slate-400">
        <Spinner className="size-6" />
      </div>
    )
  }

  if (!me.authenticated || reauth) {
    return <SignIn expired={reauth} authError={authError} scopes={me.requestedScopes} />
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-white/5 bg-slate-950/60 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-linear-to-br from-sky-400 to-violet-500 text-sm font-black text-slate-950">
            TB
          </span>
          <div>
            <h1 className="text-sm leading-tight font-semibold">Task Board</h1>
            <p className="text-[11px] leading-tight text-slate-500">on A Context Engine</p>
          </div>
        </div>

        <div className="ml-4 flex gap-1 rounded-lg bg-white/5 p-1 text-xs">
          {(
            [
              ['engine', 'Engine tasks'],
              ['local', 'My board'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              onClick={() => setView(value)}
              className={`rounded-md px-3 py-1.5 transition ${
                view === value ? 'bg-slate-800 text-slate-100 shadow-sm' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-3">
          {calledTools.length > 0 && (
            <span className="hidden text-[11px] text-slate-500 lg:inline" title={calledTools.join(', ')}>
              {calledTools.length} engine {calledTools.length === 1 ? 'tool' : 'tools'} used
            </span>
          )}
          <div className="hidden text-right sm:block">
            <p className="text-xs leading-tight text-slate-200">{me.user?.name ?? me.user?.email ?? 'Signed in'}</p>
            <p className="font-mono text-[10px] leading-tight text-slate-500">{me.user?.sub}</p>
          </div>
          <Button
            variant="subtle"
            onClick={async () => {
              await api.logout().catch(() => undefined)
              window.location.href = '/'
            }}
          >
            Sign out
          </Button>
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-3 border-b border-rose-400/20 bg-rose-500/10 px-4 py-2 text-xs text-rose-200 sm:px-6">
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} className="text-rose-300 hover:text-rose-100">
            dismiss
          </button>
        </div>
      )}

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* min-w-0 so the horizontally scrolling board cannot push the panel off-screen */}
        <div className="min-h-0 min-w-0 flex-1">
          {view === 'engine' ? (
            <EngineBoard
              board={taskBoard}
              loading={taskLoading}
              error={taskError}
              canWrite={canWriteTasks}
              onRefresh={() => void loadTasks(true)}
              onToggleDone={toggleTaskDone}
              onOpen={(task) => setOpenTaskSlug(task.slug)}
            />
          ) : board ? (
            <Board
              board={board}
              briefedCardIds={new Set()}
              onAddList={(title) => mutate(() => api.addList(title))}
              onRenameList={(id, title) => mutate(() => api.renameList(id, title))}
              onDeleteList={(id) => mutate(() => api.deleteList(id))}
              onAddCard={(listId, title) => mutate(() => api.addCard({ listId, title }))}
              onMoveCard={(cardId, listId, index) => mutate(() => api.updateCard(cardId, { listId, index }))}
              onOpenCard={(card) => setOpenCardId(card.id)}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-slate-500">
              <Spinner className="size-6" />
            </div>
          )}
        </div>

        <EnginePanel
          abilities={abilities}
          abilitiesError={abilitiesError}
          tools={tools}
          toolsError={toolsError}
          loading={engineLoading}
          onRefresh={() => void loadEngine(true)}
          onToolCalled={noteToolCall}
          onAddCard={async (title, description, engineRef) => {
            const listId = board?.lists[0]?.id
            if (!listId) return
            await mutate(() => api.addCard({ listId, title, description, engineRef }))
          }}
        />
      </main>

      {openTask && (
        <TaskDialog
          task={openTask}
          canWrite={canWriteTasks}
          busy={savingTask}
          onClose={() => setOpenTaskSlug(null)}
          onToggleDone={(done) => void toggleTaskDone(openTask, done)}
        />
      )}

      {openCard && (
        <CardDialog
          card={openCard.card}
          listTitle={openCard.listTitle}
          briefTool={briefTool}
          onClose={() => setOpenCardId(null)}
          onToolCalled={noteToolCall}
          onSave={async (patch) => {
            await mutate(() => api.updateCard(openCard.card.id, patch))
            setOpenCardId(null)
          }}
          onDelete={async () => {
            await mutate(() => api.deleteCard(openCard.card.id))
            setOpenCardId(null)
          }}
        />
      )}
    </div>
  )
}

function SignIn({
  expired,
  authError,
  scopes,
}: {
  expired: boolean
  authError: string | null
  scopes: string
}) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-slate-900/70 p-8 shadow-2xl ring-1 ring-white/10 backdrop-blur">
        <span className="grid size-11 place-items-center rounded-xl bg-linear-to-br from-sky-400 to-violet-500 text-base font-black text-slate-950">
          TB
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Task Board</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          A board for your work, with your engine’s context alongside it. Sign in and the board reads
          the engine as you — never more than your role allows.
        </p>

        {expired && (
          <p className="mt-4 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-200 ring-1 ring-inset ring-amber-400/20">
            Your engine session expired or was revoked. Sign in again to continue.
          </p>
        )}
        {authError && (
          <p className="mt-4 rounded-lg bg-rose-500/10 px-3 py-2 text-xs break-words text-rose-200 ring-1 ring-inset ring-rose-400/20">
            {authError}
          </p>
        )}

        <Button variant="primary" size="md" className="mt-6 w-full" onClick={signIn}>
          Sign in with A Context Engine
        </Button>

        {scopes ? (
          <div className="mt-6">
            <p className="text-[10px] tracking-wide text-slate-500 uppercase">This app will ask for</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {scopes.split(/\s+/).map((scope) => (
                <Badge key={scope} tone={scope.includes(':') ? 'sky' : 'slate'}>
                  {scope}
                </Badge>
              ))}
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
              You will see an approval screen listing exactly this, once.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  )
}
