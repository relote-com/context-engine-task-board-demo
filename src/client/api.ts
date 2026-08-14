import type { McpTool, McpToolResult } from './engine'

export interface Card {
  id: string
  list_id: string
  title: string
  description: string
  position: number
  engine_ref: string | null
  created_at: number
  updated_at: number
}

export interface List {
  id: string
  board_id: string
  title: string
  position: number
  cards: Card[]
}

export interface Board {
  id: string
  title: string
  lists: List[]
}

export interface Me {
  authenticated: boolean
  user?: { id: number; sub: string; name: string | null; email: string | null }
  requestedScopes: string
  grantedScopes?: string | null
  redirectUri?: string
  appBaseUrl?: string
  signInUrl?: string
}

/** A 401 from the engine or from our own session — the person must sign in again. */
export class ReauthRequired extends Error {
  constructor(message = 'Your engine session expired. Sign in again.') {
    super(message)
    this.name = 'ReauthRequired'
  }
}

/** The token's role does not permit this tool. One panel degrades; the page does not. */
export class ScopeDenied extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScopeDenied'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })

  if (response.status === 401) {
    const body = (await response.json().catch(() => ({}))) as { message?: string }
    throw new ReauthRequired(body.message)
  }

  const body = (await response.json().catch(() => null)) as
    | (T & { error?: string; message?: string })
    | null

  if (response.status === 403) throw new ScopeDenied(body?.message ?? 'Not permitted for this account.')
  if (!response.ok) throw new Error(body?.message ?? body?.error ?? `Request failed (${response.status})`)
  return body as T
}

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
  links: Array<{ type: string; slug: string; relation: string | null }>
}

export interface TaskBoard {
  tasks: EngineTask[]
  totalCount: number
  truncated: boolean
  cached: boolean
}

export const api = {
  me: () => request<Me>('/api/me'),
  logout: () => request<{ ok: true }>('/auth/logout', { method: 'POST' }),

  board: () => request<Board>('/api/board'),
  addList: (title: string) => request<Board>('/api/lists', { method: 'POST', body: JSON.stringify({ title }) }),
  renameList: (id: string, title: string) =>
    request<Board>(`/api/lists/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteList: (id: string) => request<Board>(`/api/lists/${id}`, { method: 'DELETE' }),

  addCard: (input: { listId: string; title: string; description?: string; engineRef?: string }) =>
    request<Board>('/api/cards', { method: 'POST', body: JSON.stringify(input) }),
  updateCard: (
    id: string,
    patch: { title?: string; description?: string; engineRef?: string | null; listId?: string; index?: number },
  ) => request<Board>(`/api/cards/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteCard: (id: string) => request<Board>(`/api/cards/${id}`, { method: 'DELETE' }),

  engineTasks: (refresh = false) =>
    request<TaskBoard>(`/api/engine/tasks${refresh ? '?refresh=1' : ''}`),
  setTaskDone: (slug: string, done: boolean) =>
    request<{ task: EngineTask | null }>(`/api/engine/tasks/${encodeURIComponent(slug)}/done`, {
      method: 'POST',
      body: JSON.stringify({ done }),
    }),

  abilities: (refresh = false) =>
    request<{ result: McpToolResult; cached: boolean }>(`/api/engine/abilities${refresh ? '?refresh=1' : ''}`),
  tools: (refresh = false) =>
    request<{ result: { tools?: McpTool[] }; cached: boolean }>(`/api/engine/tools${refresh ? '?refresh=1' : ''}`),
  call: (name: string, args: Record<string, unknown> = {}, options: { refresh?: boolean; ttlMs?: number } = {}) =>
    request<{ result: McpToolResult; cached: boolean }>('/api/engine/call', {
      method: 'POST',
      body: JSON.stringify({ name, arguments: args, ...options }),
    }),
}

export function signIn(): void {
  const returnTo = encodeURIComponent(window.location.pathname + window.location.search)
  window.location.href = `/auth/login?return_to=${returnTo}`
}
