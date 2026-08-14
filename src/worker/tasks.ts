/**
 * Reading the engine's `task` entities and shaping them into a board.
 *
 * Two things about this engine drive the design, both learned from `tools/list`
 * and `help-tool {type:"task"}` rather than assumed:
 *
 *   1. `list-tool` returns slugs and a frontmatter *summary* — no title. Titles
 *      live on the entity, so a board costs one `list-tool` call plus one
 *      `entity-tool` call per task. Every one of those is cached (see mcp.ts),
 *      so the N+1 is paid once per cache window, not once per render.
 *   2. A task has no status field. The v1.4 shape is title + optional `due_at` +
 *      optional `done_at`. So board columns are *derived* from those two, which
 *      is also why engine cards are not drag-reorderable: there is nothing on
 *      the entity that a drag between date columns could write to.
 */
import { McpError, TTL, callTool } from './mcp'

/** Entity type slug on this engine. Singular — `tasks` is the search surface. */
export const TASK_TYPE = 'task'

/**
 * Hydrating a task costs one subrequest. Cloudflare caps subrequests per
 * request (50 on the free plan), so the board is bounded and says so rather
 * than silently showing a prefix of the list.
 */
const MAX_HYDRATED = 45
const HYDRATE_CONCURRENCY = 6

export interface EngineTask {
  slug: string
  title: string
  dueAt: string | null
  doneAt: string | null
  tags: string[]
  notes: string
  url: string | null
  reviewStatus: string | null
  updatedAt: string | null
  /** Entities this task points at — people, meetings, notes. */
  links: Array<{ type: string; slug: string; relation: string | null }>
}

export interface TaskBoard {
  tasks: EngineTask[]
  totalCount: number
  /** True when the engine holds more tasks than we hydrated this pass. */
  truncated: boolean
  cached: boolean
}

/** Tool results arrive as a text block holding JSON. */
function parseResult(result: unknown): unknown {
  const shaped = result as { content?: Array<{ text?: string }>; structuredContent?: unknown; isError?: boolean }
  if (shaped?.structuredContent !== undefined) return shaped.structuredContent

  const text = shaped?.content?.find((block) => typeof block.text === 'string')?.text
  if (typeof text !== 'string') return null

  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {
    /* the engine returned prose — an error string, usually */
  }

  if (shaped?.isError) {
    const message = typeof parsed === 'string' ? parsed : text
    // The engine reports an unregistered type as a tool error, not a protocol
    // error. Surface it as a real failure rather than an empty board.
    throw new McpError(/scope|permission|denied/i.test(message) ? 'forbidden' : 'rpc', message)
  }
  return parsed
}

function normalise(entity: unknown): EngineTask | null {
  const record = entity as {
    slug?: string
    frontmatter?: Record<string, unknown>
    body?: string
    url?: string
    links_out?: Array<{ type?: string; slug?: string; relation?: string | null }>
  } | null
  if (!record?.slug) return null

  const frontmatter = record.frontmatter ?? {}
  const str = (key: string): string | null => {
    const value = frontmatter[key]
    return typeof value === 'string' && value.trim() ? value : null
  }

  return {
    slug: record.slug,
    title: str('title') ?? record.slug,
    dueAt: str('due_at'),
    doneAt: str('done_at'),
    tags: Array.isArray(frontmatter.tags) ? (frontmatter.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    notes: typeof record.body === 'string' ? record.body : '',
    url: typeof record.url === 'string' ? record.url : null,
    reviewStatus: str('review_status'),
    updatedAt: str('updated_at'),
    links: (record.links_out ?? [])
      .filter((link) => link.type && link.slug)
      .map((link) => ({ type: link.type!, slug: link.slug!, relation: link.relation ?? null })),
  }
}

/** Enumerate task slugs, following the cursor until the engine runs out. */
async function listSlugs(env: Env, token: string, refresh: boolean) {
  const slugs: string[] = []
  let totalCount = 0
  let cursor: string | undefined
  let cached = true

  for (let page = 0; page < 5; page += 1) {
    const response = await callTool(
      env,
      token,
      'list-tool',
      // `fields` keeps the row cheap: no per-row disk read for body size etc.
      { type: TASK_TYPE, limit: 200, fields: ['slug'], ...(cursor ? { cursor } : {}) },
      { ttlMs: TTL.call, refresh },
    )
    if (!response.cached) cached = false

    const parsed = parseResult(response.result) as {
      entities?: Array<{ slug?: string }>
      total_count?: number
      next_cursor?: string | null
    } | null

    for (const entity of parsed?.entities ?? []) if (entity.slug) slugs.push(entity.slug)
    if (typeof parsed?.total_count === 'number') totalCount = parsed.total_count

    cursor = parsed?.next_cursor ?? undefined
    if (!cursor) break
  }

  return { slugs, totalCount: totalCount || slugs.length, cached }
}

export async function readTaskBoard(env: Env, token: string, refresh = false): Promise<TaskBoard> {
  const { slugs, totalCount, cached: listCached } = await listSlugs(env, token, refresh)

  const hydrate = slugs.slice(0, MAX_HYDRATED)
  const tasks: EngineTask[] = []
  let cached = listCached

  for (let index = 0; index < hydrate.length; index += HYDRATE_CONCURRENCY) {
    const batch = hydrate.slice(index, index + HYDRATE_CONCURRENCY)
    const settled = await Promise.all(
      batch.map(async (slug) => {
        try {
          const response = await callTool(
            env,
            token,
            'entity-tool',
            { type: TASK_TYPE, slug },
            { ttlMs: TTL.probe, refresh },
          )
          if (!response.cached) cached = false
          return normalise(parseResult(response.result))
        } catch (error) {
          // A single unreadable task must not empty the board — but a token
          // problem is not a per-task problem, so let those through.
          if (error instanceof McpError && error.kind === 'unauthorized') throw error
          console.warn(`task ${slug} could not be read:`, (error as Error).message)
          return null
        }
      }),
    )
    for (const task of settled) if (task) tasks.push(task)
  }

  tasks.sort((a, b) => {
    if (!!a.doneAt !== !!b.doneAt) return a.doneAt ? 1 : -1
    if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt)
    if (a.dueAt) return -1
    if (b.dueAt) return 1
    return a.title.localeCompare(b.title)
  })

  return { tasks, totalCount, truncated: slugs.length > hydrate.length, cached }
}

/**
 * Completion is the one board interaction that maps onto a real engine action:
 * `complete-task-tool` / `uncomplete-task-tool` both take just a slug. Both
 * emit events, so they need the `events:emit` ability — a token without it gets
 * a scope denial, which the caller degrades rather than treating as a crash.
 */
export interface NewTask {
  title: string
  dueAt?: string | null
  notes?: string | null
}

/**
 * The engine is the database, so adding a task creates an entity there rather
 * than a local row. `create-task-tool` takes title plus optional due_at/notes
 * and mints the slug itself; it emits an event, so it needs `events:emit`.
 */
export async function createTask(env: Env, token: string, input: NewTask): Promise<EngineTask | null> {
  const args: Record<string, unknown> = { title: input.title }
  if (input.dueAt) args.due_at = input.dueAt
  if (input.notes) args.notes = input.notes

  const created = parseResult((await callTool(env, token, 'create-task-tool', args, { ttlMs: 0 })).result)

  // The create response shape is not guaranteed to be a full entity; re-read by
  // whatever slug it reports so the board gets the same shape as every other card.
  const slug =
    (created as { slug?: string; entity?: { slug?: string } } | null)?.slug ??
    (created as { entity?: { slug?: string } } | null)?.entity?.slug
  if (!slug) return null

  const fresh = await callTool(env, token, 'entity-tool', { type: TASK_TYPE, slug }, { ttlMs: 0 })
  return normalise(parseResult(fresh.result))
}

export async function setTaskDone(
  env: Env,
  token: string,
  slug: string,
  done: boolean,
): Promise<EngineTask | null> {
  const tool = done ? 'complete-task-tool' : 'uncomplete-task-tool'
  const response = await callTool(env, token, tool, { slug }, { ttlMs: 0 })
  parseResult(response.result)

  const fresh = await callTool(env, token, 'entity-tool', { type: TASK_TYPE, slug }, { ttlMs: 0 })
  return normalise(parseResult(fresh.result))
}
