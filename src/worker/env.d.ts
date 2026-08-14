/**
 * Bindings that `wrangler types` cannot see, merged into the generated `Env`.
 *
 * The OIDC client secret is a Worker secret — never a `var`, never in source.
 *   local:      put it in .dev.vars (git-ignored)
 *   deployed:   npx wrangler secret put OIDC_CLIENT_SECRET
 */
interface Env {
  OIDC_CLIENT_SECRET: string
}
