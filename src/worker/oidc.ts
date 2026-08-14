import * as client from 'openid-client'

/**
 * Scopes this app asks for.
 *
 *   openid profile email  – identify the person
 *   *:read                – read across the engine (covers entities:read, which
 *                           is what reading `task` entities needs)
 *   events:emit           – completing and reopening a task emits an event, and
 *                           `*:read` does not cover a write. Requested because
 *                           the board does write that one thing back; without it
 *                           the complete/reopen control hides itself and the
 *                           board is read-only.
 *
 * `briefs:assemble` is deliberately NOT requested: this engine grants no such
 * ability (`probe-tool` returns events:emit, entities:read, *:read,
 * subject:claim, files:write) and exposes no brief-assembling tool, so asking
 * would be asking for a permission that cannot exist.
 *
 * Also not requested: files:write (this app uploads nothing), signals:write,
 * subject:claim (we never attribute events to someone else), and anything
 * administrative such as users:manage or system:config.
 */
export const SCOPES = 'openid profile email *:read events:emit'

export const CALLBACK_PATH = '/auth/callback'

/** Discovery is cached per isolate; so is the JWKS the Configuration holds. */
const DISCOVERY_TTL_MS = 10 * 60 * 1000
let cached: { issuer: string; clientId: string; config: client.Configuration; at: number } | null = null

export function appBaseUrl(env: Env, request: Request): string {
  const configured = env.APP_BASE_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')
  return new URL(request.url).origin
}

export function redirectUri(env: Env, request: Request): string {
  return appBaseUrl(env, request) + CALLBACK_PATH
}

function clientSecret(env: Env): string {
  const secret = env.OIDC_CLIENT_SECRET
  if (!secret) {
    throw new Error(
      'OIDC_CLIENT_SECRET is not set. Set it with `npx wrangler secret put OIDC_CLIENT_SECRET` ' +
        '(or in .dev.vars for local development).',
    )
  }
  return secret
}

/**
 * Fetch the discovery document and let openid-client configure endpoints,
 * signing keys and algorithms from it. Nothing about the protocol is
 * hand-rolled and no endpoint path is hard-coded.
 */
export async function getConfig(env: Env): Promise<client.Configuration> {
  const issuer = env.OIDC_ISSUER
  const clientId = env.OIDC_CLIENT_ID
  const secret = clientSecret(env)

  if (
    cached &&
    cached.issuer === issuer &&
    cached.clientId === clientId &&
    Date.now() - cached.at < DISCOVERY_TTL_MS
  ) {
    return cached.config
  }

  let config = await client.discovery(new URL(issuer), clientId, secret)

  const meta = config.serverMetadata()

  // The issuer identifier in the discovery document must be exactly the issuer
  // we were told to trust. openid-client checks this too; asserting it here
  // makes the guarantee visible rather than assumed.
  if (meta.issuer !== issuer) {
    throw new Error(`Discovery issuer mismatch: expected ${issuer}, got ${meta.issuer}`)
  }

  // openid-client defaults to client_secret_post. If the engine advertises the
  // supported methods and post is not among them, rebuild with what it accepts.
  const supported = meta.token_endpoint_auth_methods_supported
  if (Array.isArray(supported) && supported.length && !supported.includes('client_secret_post')) {
    const jwks = client.getJwksCache(config)
    const auth = supported.includes('client_secret_basic')
      ? client.ClientSecretBasic(secret)
      : supported.includes('client_secret_jwt')
        ? client.ClientSecretJwt(secret)
        : supported.includes('none')
          ? client.None()
          : client.ClientSecretBasic(secret)
    config = new client.Configuration(meta, clientId, { client_secret: secret }, auth)
    if (jwks) client.setJwksCache(config, jwks)
  }

  cached = { issuer, clientId, config, at: Date.now() }
  return config
}

export interface AuthStart {
  authorizationUrl: string
  state: string
  nonce: string
  codeVerifier: string
  redirectUri: string
}

/** Authorization code flow with PKCE (S256), plus state and nonce. */
export async function startAuth(env: Env, request: Request): Promise<AuthStart> {
  const config = await getConfig(env)

  const codeVerifier = client.randomPKCECodeVerifier()
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier)
  const state = client.randomState()
  const nonce = client.randomNonce()
  const uri = redirectUri(env, request)

  const authorizationUrl = client.buildAuthorizationUrl(config, {
    redirect_uri: uri,
    scope: SCOPES,
    response_type: 'code',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    nonce,
  })

  return { authorizationUrl: authorizationUrl.href, state, nonce, codeVerifier, redirectUri: uri }
}

export interface CompletedAuth {
  sub: string
  name: string | null
  email: string | null
  accessToken: string
  refreshToken: string | null
  /** epoch seconds, or null when the engine does not say */
  expiresAt: number | null
  scope: string | null
}

/**
 * Exchange the code. openid-client verifies the id_token for us: signature
 * against the engine's JWKS, `iss` equal to the issuer in the discovery
 * document (asserted above to be the expected one), `aud` containing our
 * client id, `exp`/`iat` within tolerance, and `nonce` equal to what we sent.
 * `idTokenExpected: true` makes a missing id_token an error rather than a
 * silent pass, and `expectedState` enforces the state check.
 */
export async function completeAuth(
  env: Env,
  currentUrl: URL,
  checks: { state: string; nonce: string; codeVerifier: string },
): Promise<CompletedAuth> {
  const config = await getConfig(env)

  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: checks.codeVerifier,
    expectedState: checks.state,
    expectedNonce: checks.nonce,
    idTokenExpected: true,
  })

  const claims = tokens.claims()
  if (!claims?.sub) throw new Error('id_token did not contain a sub claim')

  // Belt and braces on top of the library's own checks.
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== env.OIDC_ISSUER) throw new Error('id_token iss mismatch')
  if (!audience.includes(env.OIDC_CLIENT_ID)) throw new Error('id_token aud mismatch')
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) {
    throw new Error('id_token is expired')
  }

  const expiresIn = tokens.expiresIn()

  return {
    sub: claims.sub,
    name: typeof claims.name === 'string' ? claims.name : null,
    email: typeof claims.email === 'string' ? claims.email : null,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt: expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : null,
    scope: tokens.scope ?? null,
  }
}

export interface RefreshedTokens {
  accessToken: string
  refreshToken: string | null
  expiresAt: number | null
  scope: string | null
}

export async function refresh(env: Env, refreshToken: string): Promise<RefreshedTokens> {
  const config = await getConfig(env)
  const tokens = await client.refreshTokenGrant(config, refreshToken)
  const expiresIn = tokens.expiresIn()
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? refreshToken,
    expiresAt: expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : null,
    scope: tokens.scope ?? null,
  }
}

export function endSessionUrl(env: Env, idTokenHint?: string): string | null {
  try {
    if (!cached?.config) return null
    const meta = cached.config.serverMetadata()
    if (!meta.end_session_endpoint) return null
    return client.buildEndSessionUrl(
      cached.config,
      idTokenHint ? { id_token_hint: idTokenHint } : {},
    ).href
  } catch {
    return null
  }
}
