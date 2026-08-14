/**
 * Reading the ability list out of `probe-tool`.
 *
 * The engine bounds every token by the signed-in person's role, so the scopes
 * we requested are not necessarily the scopes we hold. This is the only source
 * of truth for what the board may offer.
 *
 * The shape is read defensively rather than assumed: this engine answers with
 * `{engine, abilities: [...], capability_hints}` inside a JSON text block, but
 * that is a fact about this version, not a contract.
 */

const ABILITY_KEYS = ['abilities', 'ability', 'scopes', 'scope', 'permissions', 'granted', 'allowed', 'capabilities']
const ABILITY_PATTERN = /^[a-z*][\w.*-]*:[\w.*-]+$|^\*$/i

function harvest(value: unknown, depth = 0): string[] {
  if (depth > 6 || value == null) return []
  if (typeof value === 'string') return ABILITY_PATTERN.test(value.trim()) ? [value.trim()] : []
  if (Array.isArray(value)) return value.flatMap((item) => harvest(item, depth + 1))
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const named = record.name ?? record.ability ?? record.scope ?? record.id
    if (typeof named === 'string' && ABILITY_PATTERN.test(named)) {
      if (record.granted === false || record.allowed === false || record.enabled === false) return []
      return [named]
    }
    const preferred = ABILITY_KEYS.filter((key) => key in record)
    const source = preferred.length ? preferred.map((key) => record[key]) : Object.values(record)
    return source.flatMap((item) => harvest(item, depth + 1))
  }
  return []
}

export function extractAbilities(result: unknown): string[] {
  const shaped = result as { content?: Array<{ text?: string }>; structuredContent?: unknown } | null
  if (!shaped) return []

  const candidates: unknown[] = []
  if (shaped.structuredContent !== undefined) candidates.push(shaped.structuredContent)
  for (const block of shaped.content ?? []) {
    if (typeof block.text !== 'string') continue
    try {
      candidates.push(JSON.parse(block.text))
    } catch {
      candidates.push(block.text.split(/[\s,;]+/))
    }
  }
  if (!candidates.length) candidates.push(shaped)

  const found = new Set<string>()
  for (const candidate of candidates) for (const ability of harvest(candidate)) found.add(ability)
  return [...found].sort()
}

function matches(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) return true
  const [grantedResource, grantedAction = '*'] = granted.split(':')
  const [requiredResource, requiredAction = '*'] = required.split(':')
  return (
    (grantedResource === '*' || grantedResource === requiredResource) &&
    (grantedAction === '*' || grantedAction === requiredAction)
  )
}

/**
 * `*:read` grants any read; `briefs:*` grants any brief action. An empty list
 * means the engine told us nothing, so we do not infer a denial — the call
 * itself will be refused if it is not allowed, and that degrades gracefully.
 */
export function hasAbility(abilities: string[], required: string): boolean {
  if (!abilities.length) return true
  return abilities.some((granted) => matches(granted, required))
}
