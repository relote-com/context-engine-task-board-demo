/**
 * Helpers for reading whatever the engine hands back.
 *
 * The engine's tool list differs between versions and the ability list differs
 * between roles, so nothing here assumes a fixed shape: it reads what arrived
 * and adapts. Tool names are never hard-coded — they are matched against the
 * discovered list and its (model-readable) descriptions.
 */

export interface JsonSchema {
  type?: string
  description?: string
  title?: string
  enum?: unknown[]
  default?: unknown
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
}

export interface McpTool {
  name: string
  title?: string
  description?: string
  inputSchema?: JsonSchema
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean }
}

export interface McpToolResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>
  structuredContent?: unknown
  isError?: boolean
  [key: string]: unknown
}

/* ---------------------------- abilities --------------------------- */

const ABILITY_KEYS = [
  'abilities',
  'ability',
  'scopes',
  'scope',
  'permissions',
  'granted',
  'grants',
  'allowed',
  'capabilities',
]

const ABILITY_PATTERN = /^[a-z*][\w.*-]*:[\w.*-]+$|^\*$/i

function harvestStrings(value: unknown, depth = 0): string[] {
  if (depth > 6 || value == null) return []
  if (typeof value === 'string') return ABILITY_PATTERN.test(value.trim()) ? [value.trim()] : []
  if (Array.isArray(value)) return value.flatMap((item) => harvestStrings(item, depth + 1))
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    // A named ability object, e.g. { name: "briefs:assemble", granted: true }
    const named = record.name ?? record.ability ?? record.scope ?? record.id
    if (typeof named === 'string' && ABILITY_PATTERN.test(named)) {
      const granted = record.granted ?? record.allowed ?? record.enabled
      if (granted === false) return []
      return [named]
    }
    const preferred = ABILITY_KEYS.filter((key) => key in record)
    const source = preferred.length ? preferred.map((key) => record[key]) : Object.values(record)
    return source.flatMap((item) => harvestStrings(item, depth + 1))
  }
  return []
}

/** Pull the ability list out of whatever `probe-tool` returned. */
export function extractAbilities(result: McpToolResult | null | undefined): string[] {
  if (!result) return []
  const candidates: unknown[] = []
  if (result.structuredContent !== undefined) candidates.push(result.structuredContent)

  for (const block of result.content ?? []) {
    if (typeof block.text !== 'string') continue
    try {
      candidates.push(JSON.parse(block.text))
    } catch {
      candidates.push(block.text.split(/[\s,;]+/))
    }
  }
  if (!candidates.length) candidates.push(result)

  const found = new Set<string>()
  for (const candidate of candidates) for (const ability of harvestStrings(candidate)) found.add(ability)
  return [...found].sort()
}

function abilityMatches(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) return true
  const [grantedResource, grantedAction = '*'] = granted.split(':')
  const [requiredResource, requiredAction = '*'] = required.split(':')
  return (
    (grantedResource === '*' || grantedResource === requiredResource) &&
    (grantedAction === '*' || grantedAction === requiredAction)
  )
}

/**
 * `*:read` grants any read; `briefs:*` grants any brief action. If the engine
 * reported no abilities at all we do not pretend it denied everything — the
 * panel renders and a real denial degrades it at call time.
 */
export function hasAbility(abilities: string[], required: string): boolean {
  if (!abilities.length) return true
  return abilities.some((granted) => abilityMatches(granted, required))
}

/* ------------------------------ tools ----------------------------- */

export function requiredArgs(tool: McpTool): string[] {
  return tool.inputSchema?.required ?? []
}

export function isZeroArg(tool: McpTool): boolean {
  return requiredArgs(tool).length === 0
}

const WRITE_HINT = /\b(create|update|delete|remove|write|emit|upload|set|put|patch|revoke|assign|archive)\b/i

/** Read-shaped: annotated read-only, or named/described like a read. */
export function isReadShaped(tool: McpTool): boolean {
  if (tool.annotations?.readOnlyHint === true) return true
  if (tool.annotations?.destructiveHint === true) return false
  const label = `${tool.name} ${tool.description ?? ''}`
  if (WRITE_HINT.test(tool.name.replace(/[-_]/g, ' '))) return false
  return /\b(list|get|read|search|find|show|fetch|query|summar|recent|stats|status|probe|describe)\b/i.test(label)
}

export function looksLikeBriefAssembler(tool: McpTool): boolean {
  const label = `${tool.name} ${tool.description ?? ''}`.toLowerCase()
  return /brief/.test(label) && /assembl|compos|build|generate|create|prepare/.test(label)
}

export function looksLikeSearch(tool: McpTool): boolean {
  return /search|query|find|lookup/i.test(tool.name)
}

/** Group tools by the resource part of their name (`tasks-list` → `tasks`). */
export function toolGroup(tool: McpTool): string {
  const head = tool.name.split(/[-_.:/]/)[0] ?? tool.name
  return head.toLowerCase()
}

export function toolLabel(tool: McpTool): string {
  return tool.annotations?.title ?? tool.title ?? tool.name.replace(/[-_]/g, ' ')
}

/* ----------------------------- results ---------------------------- */

export interface RenderedResult {
  text: string
  json: unknown | null
  isError: boolean
}

export function renderResult(result: McpToolResult | null | undefined): RenderedResult {
  if (!result) return { text: '', json: null, isError: false }

  const texts: string[] = []
  let json: unknown | null = result.structuredContent ?? null

  for (const block of result.content ?? []) {
    if (typeof block.text === 'string') {
      texts.push(block.text)
      if (json === null) {
        try {
          json = JSON.parse(block.text)
        } catch {
          /* plain prose */
        }
      }
    } else {
      texts.push(`[${block.type}]`)
    }
  }

  if (!texts.length && json === null && Object.keys(result).length) json = result

  return { text: texts.join('\n\n'), json, isError: result.isError === true }
}

/** Turn an arbitrary engine record into something a card can be made from. */
export function summarise(value: unknown, max = 220): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.slice(0, max)
  if (typeof value !== 'object') return String(value)
  const record = value as Record<string, unknown>
  for (const key of ['title', 'name', 'summary', 'subject', 'label', 'text', 'description']) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, max)
  }
  return JSON.stringify(value).slice(0, max)
}
