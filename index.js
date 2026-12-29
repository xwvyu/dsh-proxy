/**
 * dsh-proxy — runtime-switchable outbound proxy for DeepSeek Harness.
 *
 * The profile row's Config is marked volatile, so editing `mode`, `proxy`,
 * `noProxy`, `exportEnv`, `bypassLoopback`, or `providers` re-applies routing
 * in place without remounting the plugin. Routing itself lives in
 * lib/proxy-core.js.
 */

import { readFileSync } from 'node:fs'
import z from '@deepseek-ai/schemastery'
import { DEFAULT_TEST_URL, PROVIDER_MODES, PROXY_MODES, createEngine, readSection } from './lib/proxy-core.js'

export { readSection }

/** Read the plugin version from package.json on disk, or null if unreadable. */
function readDiskVersion() {
  try {
    const raw = readFileSync(new URL('./package.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw)
    return typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null
  } catch {
    return null
  }
}

/** Version loaded into this Host process when the plugin module was imported. */
const BOOT_VERSION = readDiskVersion()

/** Cordis plugin id; matches the Loader row id and the settings namespace. */
export const name = 'dsh-proxy'

/** No hard service dependencies; `settings`, `connection`, and `llm` are optional. */
export const inject = []

/** Read-only route snapshot served to the Web client. */
export const STATUS_PATH = '/api/dsh-proxy/status'
/** Active connectivity probe endpoint served to the Web client. */
export const TEST_PATH = '/api/dsh-proxy/test'

/** Per-provider proxy override schema. */
export const ProviderConfig = z.object({
  /** `inherit` follows global, `direct` bypasses all proxies, `system` follows OS proxy, `manual` uses `proxy`. */
  mode: z.union(PROVIDER_MODES).default('inherit'),
  /** Manual proxy URL for this provider: http(s)://host:port or socks5://[user:pass@]host:port. */
  proxy: z.string().default(''),
})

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
  /** Optional custom loopback rules (empty array uses built-in defaults). */
  loopbackRules: z.array(String).default([]).volatile(),
  /** Keep private LAN and *.local traffic direct regardless of the bypass rules. */
  bypassLan: z.boolean().default(true).volatile(),
  /** Optional custom LAN rules (empty array uses built-in defaults). */
  lanRules: z.array(String).default([]).volatile(),
  /** Saved reusable manual proxy URLs for quick selection. */
  presets: z.array(String).default([]).volatile(),
  /** Optional per-provider route overrides keyed by provider id (provider > global). */
  providers: z.dict(ProviderConfig).default({}).volatile(),
})

/** Collect live and configurable model providers from `ctx.llm` for the settings UI. */
function collectAvailableProviders(llm) {
  if (!llm) return []
  const byId = new Map()
  try {
    const live = llm.listProviders?.() ?? []
    for (const entry of live) {
      if (!entry?.id) continue
      byId.set(entry.id, {
        id: String(entry.id),
        name: String(entry.name || entry.id),
        active: true,
      })
    }
  } catch {
    // Ignore if listProviders is unavailable on an older or custom Host.
  }
  try {
    const configurable = llm.listConfigurableProviders?.() ?? []
    for (const entry of configurable) {
      const id = entry?.provider
      if (!id || byId.has(id)) continue
      byId.set(id, {
        id: String(id),
        name: String(entry.displayName || id),
        active: false,
      })
    }
  } catch {
    // Ignore if listConfigurableProviders is unavailable.
  }
  return [...byId.values()]
}

/** Parse an http(s) URL and return its normalized href (auto-prefixing https:// for bare hosts), or null. */
function parseProbeUrl(raw) {
  let text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return null
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `https://${text}`
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return parsed.href
  } catch {
    return null
  }
}

/** Parse an http(s) URL and return its origin, or null if unusable. */
function httpOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

/** Fallback probe origins for well-known providers whose adapters omit `defaultBaseURL`. */
const WELL_KNOWN_PROVIDER_ORIGINS = {
  'deepseek-official': 'https://api.deepseek.com',
  'deepseek-account': 'https://api.deepseek.com',
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
  groq: 'https://api.groq.com',
  xai: 'https://api.x.ai',
  mistral: 'https://api.mistral.ai',
}

/**
 * Resolve the target origin for testing a provider's route:
 * 1. Configured `baseURL` from the provider's settings section (`settingsNs` + `settingsPath`)
 * 2. Any `baseURLEnv` environment variable declared by the adapter
 * 3. Adapter's `defaultBaseURL`
 * 4. Well-known official provider origin fallback
 */
function providerProbeOrigin(llm, settings, providerId) {
  if (!providerId) return null
  try {
    const configurable = llm?.listConfigurableProviders?.() ?? []
    const hit = configurable.find((entry) => entry?.provider === providerId)

    if (hit?.settingsNs && typeof settings?.describe === 'function') {
      try {
        const descriptors = settings.describe({ redactSecrets: true }) ?? []
        const desc = descriptors.find((d) => d?.ns === hit.settingsNs)
        let node = desc?.value
        for (const seg of hit.settingsPath ?? []) {
          if (!node || typeof node !== 'object') { node = undefined; break }
          node = node[seg]
        }
        const configured = httpOrigin(
          node?.baseURL ?? node?.baseUrl ?? node?.endpoint ?? node?.protocol?.baseURL,
        )
        if (configured) return configured
      } catch {
        // Fall through to env / defaultBaseURL.
      }
    }

    for (const envName of hit?.baseURLEnv ?? []) {
      const fromEnv = httpOrigin(process.env[envName])
      if (fromEnv) return fromEnv
    }

    const fromDefault = httpOrigin(hit?.defaultBaseURL)
    if (fromDefault) return fromDefault
  } catch {
    // Fall through to well-known map.
  }
  return WELL_KNOWN_PROVIDER_ORIGINS[providerId] ?? null
}

/**
 * Cordis entry.
 * @param ctx - Cordis context.
 * @param config - entry config resolved through {@link Config}.
 */
export function apply(ctx, config) {
  const engine = createEngine(ctx?.logger)
  const section = () => readSection(config)
  let llmService = null
  let settingsService = null

  engine.apply(section())
  ctx.on('loader/volatile-update', () => engine.apply(section()))
  ctx.effect(() => () => engine.restore(), 'dsh-proxy: dispatcher lifetime')

  // The general settings group owns this section's UI, so no automatic page.
  ctx.inject(['settings'], (settingsCtx) => {
    const settings = settingsCtx.settings
    settingsService = settings
    settingsCtx.effect(() => () => {
      if (settingsService === settings) settingsService = null
    }, 'dsh-proxy: settings service ref')
    settingsCtx.effect(
      () => settings.configure({ auto: false }, settingsCtx.fiber),
      'dsh-proxy: settings page policy',
    )
  })

  // Route per-provider streaming calls and model discovery through provider overrides.
  ctx.inject(['llm'], (llmCtx) => {
    const llm = llmCtx.llm
    llmService = llm
    llmCtx.effect(() => () => {
      if (llmService === llm) llmService = null
    }, 'dsh-proxy: llm service ref')

    llmCtx.on('llm/stream', (options, next) => engine.wrapProviderStream(options?.provider, next))

    if (typeof llm?.discoverModels === 'function') {
      const originalDiscover = llm.discoverModels
      const wrappedDiscover = function discoverModels(settingsNs, request, signal) {
        return engine.runForProvider(
          request?.provider,
          () => originalDiscover.call(this, settingsNs, request, signal),
        )
      }
      llm.discoverModels = wrappedDiscover
      llmCtx.effect(() => () => {
        if (llm.discoverModels === wrappedDiscover) llm.discoverModels = originalDiscover
      }, 'dsh-proxy: discoverModels hook')
    }
  })

  // Read-only route snapshot (plus discovered providers) and active probe route.
  ctx.inject(['connection'], (connectionCtx) => {
    const disposeStatus = connectionCtx.connection?.fetch?.register?.({
      path: STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => {
        let forceRefresh = false
        try {
          const url = new URL(request.url, 'http://localhost')
          forceRefresh = url.searchParams.get('refresh') === '1'
          if (forceRefresh) engine.refreshSystemProxy()
        } catch {
          // Ignore malformed request URLs.
        }
        const diskVersion = readDiskVersion()
        return Response.json(
          {
            ...(engine.getStatus() ?? { ok: false, code: 'uninitialized' }),
            availableProviders: collectAvailableProviders(llmService),
            detectedSystemProxy: engine.peekSystemProxy(forceRefresh),
            version: BOOT_VERSION,
            diskVersion: diskVersion ?? BOOT_VERSION,
            restartRequired: Boolean(BOOT_VERSION && diskVersion && diskVersion !== BOOT_VERSION),
          },
          { headers: { 'cache-control': 'no-store' } },
        )
      },
    })
    if (disposeStatus) {
      connectionCtx.effect(
        () => () => { void Promise.resolve(disposeStatus()).catch(() => {}) },
        'dsh-proxy: status route',
      )
    }

    const disposeTest = connectionCtx.connection?.fetch?.register?.({
      path: TEST_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = {}
        try {
          const text = await request.text()
          if (text.trim()) body = JSON.parse(text)
        } catch {
          body = {}
        }
        const provider = typeof body?.provider === 'string' ? body.provider.trim() : ''
        const requestedUrl = typeof body?.url === 'string' && body.url.trim()
          ? parseProbeUrl(body.url)
          : null
        if (typeof body?.url === 'string' && body.url.trim() && !requestedUrl) {
          return Response.json(
            { ok: false, code: 'invalid-url', error: 'Invalid http(s) test URL' },
            { status: 400, headers: { 'cache-control': 'no-store' } },
          )
        }
        const origin = provider ? providerProbeOrigin(llmService, settingsService, provider) : null
        const targetUrl = requestedUrl || origin || undefined
        const isDefault204 = !targetUrl || targetUrl === DEFAULT_TEST_URL
        const result = await engine.testConnection({
          provider: provider || undefined,
          url: targetUrl,
          acceptAnyHttp: !isDefault204,
        })
        return Response.json(result, { headers: { 'cache-control': 'no-store' } })
      },
    })
    if (disposeTest) {
      connectionCtx.effect(
        () => () => { void Promise.resolve(disposeTest()).catch(() => {}) },
        'dsh-proxy: test route',
      )
    }
  })
}
