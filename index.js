/**
 * dsh-proxy — runtime-switchable outbound proxy for DeepSeek Harness.
 *
 * The profile row's Config is marked volatile, so editing `mode`, `proxy`,
 * `noProxy`, `exportEnv`, or `bypassLoopback` re-applies routing in place
 * without remounting the plugin. Routing itself lives in lib/proxy-core.js.
 */

import z from '@deepseek-ai/schemastery'
import { PROXY_MODES, createEngine, readSection } from './lib/proxy-core.js'

export { readSection }

/** Cordis plugin id; matches the Loader row id and the settings namespace. */
export const name = 'dsh-proxy'

/** No hard service dependencies; `settings` and `connection` are optional. */
export const inject = []

/** Read-only route snapshot served to the Web client. */
export const STATUS_PATH = '/api/dsh-proxy/status'

/**
 * Live schema of the `dsh-proxy` profile entry config. Every field is volatile
 * so a `cordis.patch.yml` edit or a settings write applies without a reload.
 */
export const Config = z.object({
  /** `direct` ignores proxies, `system` follows the OS/ambient proxy, `manual` uses `proxy`. */
  mode: z.union(PROXY_MODES).default('direct').volatile(),
  /** Manual proxy URL: http(s)://host:port or socks5://[user:pass@]host:port. */
  proxy: z.string().default('').volatile(),
  /** Hosts that bypass the proxy (curl-style: host, .suffix, host:port, *, <local>). */
  noProxy: z.array(String).default([]).volatile(),
  /** Also export HTTP(S)_PROXY/NO_PROXY so later child processes follow the route. */
  exportEnv: z.boolean().default(true).volatile(),
  /** Keep loopback traffic direct regardless of the bypass rules. */
  bypassLoopback: z.boolean().default(true).volatile(),
})

/**
 * Cordis entry.
 * @param ctx - Cordis context.
 * @param config - entry config resolved through {@link Config}.
 */
export function apply(ctx, config) {
  const engine = createEngine(ctx?.logger)
  const section = () => readSection(config)

  engine.apply(section())
  ctx.on('loader/volatile-update', () => engine.apply(section()))
  ctx.effect(() => () => engine.restore(), 'dsh-proxy: dispatcher lifetime')

  // The general settings row owns this section's UI, so no automatic page.
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.effect(
      () => settingsCtx.settings.configure({ auto: false }, settingsCtx.fiber),
      'dsh-proxy: settings page policy',
    )
  })

  // Read-only route snapshot for the settings row and the sidebar button.
  ctx.inject(['connection'], (connectionCtx) => {
    const dispose = connectionCtx.connection?.fetch?.register?.({
      path: STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () => Response.json(
        engine.getStatus() ?? { ok: false, code: 'uninitialized' },
        { headers: { 'cache-control': 'no-store' } },
      ),
    })
    if (!dispose) return
    connectionCtx.effect(
      () => () => { void Promise.resolve(dispose()).catch(() => {}) },
      'dsh-proxy: status route',
    )
  })
}