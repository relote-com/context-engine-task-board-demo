import { useEffect, useMemo, useRef, useState } from 'react'

import { ScopeDenied, api } from '../api'
import {
  hasAbility,
  isReadShaped,
  isZeroArg,
  renderResult,
  requiredArgs,
  summarise,
  toolGroup,
  toolLabel,
  type JsonSchema,
  type McpTool,
  type McpToolResult,
} from '../engine'
import { Badge, Button, Denied, Panel, ResultView, Spinner } from './ui'

interface Props {
  abilities: string[]
  abilitiesError: string | null
  tools: McpTool[]
  toolsError: string | null
  loading: boolean
  onRefresh: () => void
  onAddCard: (title: string, description: string, engineRef: string) => Promise<void>
  onToolCalled: (name: string) => void
}

export default function EnginePanel({
  abilities,
  abilitiesError,
  tools,
  toolsError,
  loading,
  onRefresh,
  onAddCard,
  onToolCalled,
}: Props) {
  const [tab, setTab] = useState<'panels' | 'tools'>('panels')

  // Panels are derived from the token's actual abilities and the discovered
  // tool list — never from the scopes we happened to request.
  const panelTools = useMemo(
    () =>
      tools
        .filter((tool) => tool.name !== 'probe-tool')
        .filter((tool) => isReadShaped(tool) && isZeroArg(tool))
        .filter((tool) => hasAbility(abilities, `${toolGroup(tool)}:read`))
        .slice(0, 8),
    [tools, abilities],
  )

  return (
    <aside className="scroll-thin flex h-full w-full shrink-0 flex-col gap-3 overflow-y-auto border-l border-white/5 bg-slate-950/40 p-3 lg:w-[26rem]">
      <Panel
        title="A Context Engine"
        subtitle={
          abilitiesError
            ? 'Could not read this token’s abilities'
            : `${abilities.length} ${abilities.length === 1 ? 'ability' : 'abilities'} on this token · ${tools.length} tools`
        }
        actions={
          <Button variant="ghost" onClick={onRefresh} title="Re-read abilities and tools">
            {loading ? <Spinner /> : '↻'}
          </Button>
        }
      >
        {abilitiesError ? (
          <Denied message={abilitiesError} />
        ) : abilities.length ? (
          <div className="flex flex-wrap gap-1.5">
            {abilities.map((ability) => (
              <Badge key={ability} tone={ability.endsWith(':read') ? 'sky' : 'violet'}>
                {ability}
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400">
            The engine did not report a distinct ability list for this token. Panels stay visible and
            individual tools degrade if a call is refused.
          </p>
        )}
      </Panel>

      <div className="flex gap-1 rounded-lg bg-white/5 p-1 text-xs">
        {(['panels', 'tools'] as const).map((value) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            className={`flex-1 rounded-md px-2 py-1.5 capitalize transition ${
              tab === value ? 'bg-slate-800 text-slate-100 shadow-sm' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {value === 'panels' ? 'Context' : `All tools (${tools.length})`}
          </button>
        ))}
      </div>

      {toolsError ? (
        <Panel title="Tools" tone="muted">
          <Denied message={toolsError} />
        </Panel>
      ) : tab === 'panels' ? (
        panelTools.length ? (
          panelTools.map((tool) => (
            <ToolRunner key={tool.name} tool={tool} onAddCard={onAddCard} onCalled={onToolCalled} autoRun />
          ))
        ) : (
          <Panel title="No context panels" tone="muted">
            <p className="text-xs text-slate-400">
              {loading
                ? 'Reading the engine…'
                : 'This token holds no read-shaped tools that run without arguments. Open “All tools” to run one with parameters.'}
            </p>
          </Panel>
        )
      ) : (
        <ToolExplorer tools={tools} abilities={abilities} onAddCard={onAddCard} onCalled={onToolCalled} />
      )}
    </aside>
  )
}

function ToolExplorer({
  tools,
  abilities,
  onAddCard,
  onCalled,
}: {
  tools: McpTool[]
  abilities: string[]
  onAddCard: Props['onAddCard']
  onCalled: (name: string) => void
}) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return tools
    return tools.filter((tool) =>
      `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(needle),
    )
  }, [tools, query])

  return (
    <>
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Filter tools…"
        className="w-full rounded-lg bg-slate-900/60 px-3 py-2 text-xs outline-none ring-1 ring-inset ring-white/10 placeholder:text-slate-500 focus:ring-sky-400/50"
      />
      {filtered.length === 0 ? (
        <p className="px-1 text-xs text-slate-500">No tool matches “{query}”.</p>
      ) : (
        filtered.map((tool) => (
          <ToolRunner
            key={tool.name}
            tool={tool}
            onAddCard={onAddCard}
            onCalled={onCalled}
            muted={!hasAbility(abilities, `${toolGroup(tool)}:read`)}
          />
        ))
      )}
    </>
  )
}

function defaultArgs(schema: JsonSchema | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, property] of Object.entries(schema?.properties ?? {})) {
    out[key] = property.default === undefined ? '' : String(property.default)
  }
  return out
}

function coerce(raw: string, schema: JsonSchema | undefined): unknown {
  if (raw === '') return undefined
  switch (schema?.type) {
    case 'number':
    case 'integer': {
      const value = Number(raw)
      return Number.isFinite(value) ? value : raw
    }
    case 'boolean':
      return raw === 'true' || raw === '1' || raw === 'yes'
    case 'array':
      return raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    case 'object':
      try {
        return JSON.parse(raw)
      } catch {
        return raw
      }
    default:
      return raw
  }
}

function ToolRunner({
  tool,
  onAddCard,
  onCalled,
  autoRun = false,
  muted = false,
}: {
  tool: McpTool
  onAddCard: Props['onAddCard']
  onCalled: (name: string) => void
  autoRun?: boolean
  muted?: boolean
}) {
  const [open, setOpen] = useState(autoRun)
  const [args, setArgs] = useState<Record<string, string>>(() => defaultArgs(tool.inputSchema))
  const [state, setState] = useState<{
    status: 'idle' | 'loading' | 'ok' | 'denied' | 'error'
    result?: McpToolResult
    cached?: boolean
    message?: string
  }>({ status: 'idle' })
  const ran = useRef(false)

  const properties = Object.entries(tool.inputSchema?.properties ?? {})
  const required = requiredArgs(tool)
  const missing = required.filter((key) => !args[key]?.trim())

  async function run(refresh = false) {
    setState({ status: 'loading' })
    try {
      const payload: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(args)) {
        const coerced = coerce(value, tool.inputSchema?.properties?.[key])
        if (coerced !== undefined) payload[key] = coerced
      }
      const { result, cached } = await api.call(tool.name, payload, { refresh })
      onCalled(tool.name)
      setState({ status: 'ok', result, cached })
    } catch (error) {
      if (error instanceof ScopeDenied) {
        // Degrade this panel only — the rest of the page is unaffected.
        setState({ status: 'denied', message: error.message })
      } else {
        setState({ status: 'error', message: (error as Error).message })
      }
    }
  }

  // Run once when a context panel is first expanded; results are cached
  // server-side, so re-renders do not mean re-fetches.
  useEffect(() => {
    if (!open || !autoRun || ran.current || missing.length) return
    ran.current = true
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, autoRun, missing.length])

  const rendered = state.result ? renderResult(state.result) : null
  const rows = useMemo(() => {
    if (!rendered?.json) return []
    const json = rendered.json as Record<string, unknown>
    const array = Array.isArray(json)
      ? json
      : (Object.values(json).find((value) => Array.isArray(value)) as unknown[] | undefined)
    return (array ?? []).slice(0, 8)
  }, [rendered?.json])

  return (
    <Panel
      tone={muted ? 'muted' : 'default'}
      title={
        <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 text-left">
          <span className="text-slate-500">{open ? '▾' : '▸'}</span>
          <span className="truncate capitalize">{toolLabel(tool)}</span>
          {state.cached ? <span className="text-[10px] font-normal text-slate-500">cached</span> : null}
        </button>
      }
      subtitle={open ? undefined : tool.description?.slice(0, 90)}
      actions={
        open ? (
          <Button
            variant="ghost"
            onClick={() => void run(true)}
            disabled={state.status === 'loading' || missing.length > 0}
            title="Run against the engine (bypasses the cache)"
          >
            {state.status === 'loading' ? <Spinner /> : '↻'}
          </Button>
        ) : null
      }
    >
      {!open ? null : (
        <div className="space-y-2.5">
          {tool.description ? (
            <p className="text-[11px] leading-relaxed text-slate-400">{tool.description}</p>
          ) : null}

          {properties.length > 0 && (
            <div className="space-y-1.5">
              {properties.map(([key, property]) => (
                <label key={key} className="block">
                  <span className="text-[10px] tracking-wide text-slate-500 uppercase">
                    {key}
                    {required.includes(key) ? ' *' : ''}
                  </span>
                  {property.enum ? (
                    <select
                      value={args[key] ?? ''}
                      onChange={(event) => setArgs({ ...args, [key]: event.target.value })}
                      className="mt-0.5 w-full rounded-md bg-slate-950/60 px-2 py-1.5 text-xs outline-none ring-1 ring-inset ring-white/10 focus:ring-sky-400/50"
                    >
                      <option value="">—</option>
                      {property.enum.map((option) => (
                        <option key={String(option)} value={String(option)}>
                          {String(option)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={args[key] ?? ''}
                      onChange={(event) => setArgs({ ...args, [key]: event.target.value })}
                      placeholder={property.description?.slice(0, 60) ?? property.type ?? 'value'}
                      className="mt-0.5 w-full rounded-md bg-slate-950/60 px-2 py-1.5 text-xs outline-none ring-1 ring-inset ring-white/10 placeholder:text-slate-600 focus:ring-sky-400/50"
                    />
                  )}
                </label>
              ))}
            </div>
          )}

          {state.status === 'idle' && (
            <Button variant="primary" onClick={() => void run()} disabled={missing.length > 0}>
              {missing.length ? `Needs ${missing.join(', ')}` : 'Run'}
            </Button>
          )}
          {state.status === 'loading' && (
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Spinner /> Reading the engine…
            </div>
          )}
          {state.status === 'denied' && <Denied message={state.message ?? ''} />}
          {state.status === 'error' && (
            <p className="rounded-lg bg-rose-500/5 px-3 py-2 text-xs text-rose-300 ring-1 ring-inset ring-rose-400/20">
              {state.message}
            </p>
          )}

          {state.status === 'ok' && rendered && (
            <>
              {rendered.isError ? (
                <Denied message={rendered.text || 'The engine reported an error for this tool.'} />
              ) : (
                <ResultView text={rendered.text} json={rendered.json} />
              )}

              {rows.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] tracking-wide text-slate-500 uppercase">Add to board</p>
                  {rows.map((row, index) => {
                    const label = summarise(row, 80)
                    if (!label) return null
                    return (
                      <button
                        key={index}
                        onClick={() =>
                          void onAddCard(label, '```json\n' + JSON.stringify(row, null, 2) + '\n```', tool.name)
                        }
                        className="block w-full truncate rounded-md bg-white/5 px-2 py-1.5 text-left text-[11px] text-slate-300 transition hover:bg-sky-500/10 hover:text-sky-200"
                        title="Create a card from this record"
                      >
                        + {label}
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Panel>
  )
}
