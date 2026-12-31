/**
 * dsh-proxy — runtime-switchable outbound proxy for DeepSeek Harness.
 *
 * The profile row's Config is marked volatile, so editing `mode`, `proxy`,
 * `noProxy`, `exportEnv`, `bypassLoopback`, or `providers` re-applies routing
 * in place without remounting the plugin. Routing itself lives in
 * lib/proxy-core.js.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import z from '@deepseek-ai/schemastery'
import {
  PROXY_PROMPT_SECTION_ORDER,
  PROXY_RUNTIME_CONTEXT_ORDER,
  PROXY_TOOLS_GUIDANCE,
  PROXY_TOOLS_RETIREMENT,
  createAgentProxyController,
  formatRuntimeProxyContext,
  redactAnyUrl,
} from './lib/agent-surface.js'
import { DEFAULT_TEST_URL, PROVIDER_MODES, PROXY_MODES, ROUTING_POLICIES, createEngine, isLocalOrLanProbeHost, normalizeProbeUrl, readSection, redactProxyUrl } from './lib/proxy-core.js'

export { createAgentProxyController, formatRuntimeProxyContext, readSection }

const PKG_URL = new URL('./package.json', import.meta.url)

/** Read the plugin version synchronously once at Host boot, or null if unreadable. */
function readDiskVersionSync() {
  try {
    const raw = readFileSync(PKG_URL, 'utf8')
    const parsed = JSON.parse(raw)
    return typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null
  } catch {
    return null
  }
}

/** Version loaded into this Host process when the plugin module was imported. */
const BOOT_VERSION = readDiskVersionSync()

const DISK_VERSION_TTL_MS = 30_000
let cachedDiskVersion = BOOT_VERSION
let cachedDiskVersionAt = Date.now()
let diskVersionInFlight = null

/** Non-blocking, 30s-cached read of on-disk package.json version (never blocks status polls). */
async function readDiskVersionAsync(force = false) {
  const now = Date.now()
  if (!force && now - cachedDiskVersionAt < DISK_VERSION_TTL_MS) {
    return cachedDiskVersion
  }
  if (diskVersionInFlight) return diskVersionInFlight
  const run = readFile(PKG_URL, 'utf8')
    .then((raw) => {
      const parsed = JSON.parse(raw)
      cachedDiskVersion = typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null
      cachedDiskVersionAt = Date.now()
      return cachedDiskVersion
    })
    .catch(() => {
      cachedDiskVersionAt = Date.now()
      return cachedDiskVersion
    })
    .finally(() => {
      if (diskVersionInFlight === run) diskVersionInFlight = null
    })
  diskVersionInFlight = run
  return run
}

/** Cordis plugin id; matches the Loader row id and the settings namespace. */
export const name = 'dsh-proxy'

/** No hard service dependencies; `settings`, `connection`, and `llm` are optional. */
export const inject = []

/** Read-only route snapshot served to the Web client. */
export const STATUS_PATH = '/api/dsh-proxy/status'
/** Active connectivity probe endpoint served to the Web client. */
export const TEST_PATH = '/api/dsh-proxy/test'
/** Zero-probe URL route-hit diagnosis & outbound request log endpoint served to the Web client. */
export const DIAGNOSE_PATH = '/api/dsh-proxy/diagnose'
/** Client-side `/proxy <args>` execution endpoint so Web/Desktop commands never pollute session history. */
export const COMMAND_PATH = '/api/dsh-proxy/command'

/** Per-provider proxy override schema. */
export const ProviderConfig = z.object({
  /** `inherit` follows global, `direct` bypasses all proxies, `system` follows OS proxy, `manual` uses `proxy`. */
  mode: z.union(PROVIDER_MODES).default('inherit'),
  /** Manual proxy URL for this provider: http(s)://host:port or socks5://[user:pass@]host:port. */
  proxy: z.string().default(''),
  /** Optional custom connectivity test URL for this provider (blank = auto-detect). */
  testUrl: z.string().default(''),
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
  /** Routing policy: `bypass` proxies everything except `noProxy`; `only` routes direct except `proxyHosts`. */
  routingPolicy: z.union(ROUTING_POLICIES).default('bypass').volatile(),
  /** Hosts that route through the proxy when `routingPolicy` is `only` (same syntax as `noProxy`). */
  proxyHosts: z.array(String).default([]).volatile(),
  /** Also export HTTP(S)_PROXY/NO_PROXY so later child processes follow the route. */
  exportEnv: z.boolean().default(true).volatile(),
  /** Automatically fall back to direct when the active proxy endpoint is unreachable, and recover when it returns. */
  fallbackDirect: z.boolean().default(true).volatile(),
  /** Expose live outbound proxy runtime context and `proxy_status` / `proxy_test` / `proxy_set` tools to Agents. */
  agentTools: z.boolean().default(true).volatile(),
  /** Keep loopback traffic direct regardless of the bypass rules. */
  bypassLoopback: z.boolean().default(true).volatile(),
  /** Optional custom loopback rules (empty array uses built-in defaults). */
  loopbackRules: z.array(String).default([]).volatile(),
  /** Keep private LAN and *.local traffic direct regardless of the bypass rules. */
  bypassLan: z.boolean().default(true).volatile(),
  /** Optional custom LAN rules (empty array uses built-in defaults). */
  lanRules: z.array(String).default([]).volatile(),
  /** Whether Test Connection also detects real outbound exit region & IP. */
  detectExitIp: z.boolean().default(true).volatile(),
  /** Optional custom exit-IP detection endpoints raced in parallel (empty = built-in ipinfo, ip.sb, cloudflare). */
  exitProbes: z.array(String).default([]).volatile(),
  /** Saved reusable manual proxy URLs for quick selection. */
  presets: z.array(String).default([]).volatile(),
  /** Optional per-provider route overrides keyed by provider id (provider > global). */
  providers: z.dict(ProviderConfig).default({}).volatile(),
})

/** Mask userinfo in an http(s) probe URL while preserving path/query. */
function redactProbeUrl(raw) {
  if (typeof raw !== 'string' || !raw.includes('@')) return raw
  try {
    const parsed = new URL(raw)
    if (!parsed.username && !parsed.password) return raw
    const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`
    return `${parsed.protocol}//***@${parsed.host}${rest === '/' && !raw.endsWith('/') ? '' : rest}`
  } catch {
    return redactProxyUrl(raw)
  }
}

/** Collect live and configurable model providers from `ctx.llm` (accepts optional pre-fetched configurable list). */
function collectAvailableProviders(llm, preConfigurable = null) {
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
    const configurable = preConfigurable ?? llm.listConfigurableProviders?.() ?? []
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

/** Parse an http(s) URL (auto-prefixing http:// for local/LAN/custom-range hosts and https:// for public hosts), or null. */
function parseProbeUrl(raw, sec = null) {
  return normalizeProbeUrl(raw, sec ? {
    loopbackRules: sec.loopbackRules,
    lanRules: sec.lanRules,
  } : undefined)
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

/** Extract the first valid http(s) origin from a provider settings node without empty-string short-circuiting. */
function firstHttpOrigin(node) {
  if (!node || typeof node !== 'object') return null
  return httpOrigin(node.baseURL)
    || httpOrigin(node.baseUrl)
    || httpOrigin(node.endpoint)
    || httpOrigin(node.protocol?.baseURL)
}

/** Fallback probe origins for well-known providers whose adapters omit `defaultBaseURL`. */
const WELL_KNOWN_PROVIDER_ORIGINS = Object.assign(Object.create(null), {
  'deepseek-official': 'https://api.deepseek.com',
  'deepseek-account': 'https://api.deepseek.com',
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
  groq: 'https://api.groq.com',
  xai: 'https://api.x.ai',
  mistral: 'https://api.mistral.ai',
})

/** Build once-per-snapshot lookup maps so resolving N providers never calls `settings.describe()` N times. */
function buildProbeLookup(llm, settings, preConfigurable = null) {
  const configurableById = new Map()
  try {
    for (const entry of preConfigurable ?? llm?.listConfigurableProviders?.() ?? []) {
      if (entry?.provider) configurableById.set(entry.provider, entry)
    }
  } catch {
    // Ignore when adapter discovery is unavailable.
  }

  const descriptorByNs = new Map()
  const customProviderOrigins = new Map()
  if (typeof settings?.describe === 'function') {
    try {
      for (const desc of settings.describe({ redactSecrets: true }) ?? []) {
        if (desc?.ns) descriptorByNs.set(desc.ns, desc)
        const provMap = desc?.value?.providers
        if (provMap && typeof provMap === 'object' && !Array.isArray(provMap)) {
          for (const [pid, entry] of Object.entries(provMap)) {
            if (!pid || !entry || typeof entry !== 'object' || customProviderOrigins.has(pid)) continue
            const origin = firstHttpOrigin(entry)
            if (origin) customProviderOrigins.set(pid, origin)
          }
        }
      }
    } catch {
      // Ignore if settings snapshot is temporarily unavailable.
    }
  }

  return { configurableById, descriptorByNs, customProviderOrigins }
}

/**
 * Resolve the target URL and source for testing a provider's route:
 * 1. Custom `testUrl` configured by the user (`custom`)
 * 2. Configured `baseURL` from the provider's settings section (`config`)
 * 3. Any `baseURLEnv` environment variable declared by the adapter (`env`)
 * 4. Adapter's `defaultBaseURL` or well-known official provider origin (`default`)
 * 5. Built-in connectivity fallback (`fallback`: gstatic generate_204)
 */
function resolveProviderProbeTarget(llm, settings, providerId, customTestUrl = '', lookup = null, sec = null) {
  const custom = parseProbeUrl(customTestUrl, sec)
  if (custom) return { url: custom, source: 'custom' }

  if (providerId) {
    try {
      const maps = lookup ?? buildProbeLookup(llm, settings)
      const hit = maps.configurableById.get(providerId)

      if (hit?.settingsNs) {
        const desc = maps.descriptorByNs.get(hit.settingsNs)
        let node = desc?.value
        for (const seg of hit.settingsPath ?? []) {
          if (!node || typeof node !== 'object') { node = undefined; break }
          node = node[seg]
        }
        const configured = firstHttpOrigin(node)
        if (configured) return { url: configured, source: 'config' }
      }

      const fromCustomSection = maps.customProviderOrigins?.get(providerId)
      if (fromCustomSection) return { url: fromCustomSection, source: 'config' }

      for (const envName of hit?.baseURLEnv ?? []) {
        const fromEnv = httpOrigin(process.env[envName])
        if (fromEnv) return { url: fromEnv, source: 'env' }
      }

      const fromDefault = httpOrigin(hit?.defaultBaseURL)
      if (fromDefault) return { url: fromDefault, source: 'default' }
    } catch {
      // Fall through to well-known map.
    }

    if (WELL_KNOWN_PROVIDER_ORIGINS[providerId]) {
      return { url: WELL_KNOWN_PROVIDER_ORIGINS[providerId], source: 'default' }
    }
  }

  return { url: DEFAULT_TEST_URL, source: 'fallback' }
}

/** Collect resolved probe targets for all discovered and user-configured providers in a single settings pass. */
function collectProbeTargets(llm, settings, availableProviders, configuredProviders, sec = null, preConfigurable = null) {
  const ids = new Set()
  for (const entry of availableProviders ?? []) {
    if (entry?.id) ids.add(entry.id)
  }
  for (const id of Object.keys(configuredProviders ?? {})) {
    if (id) ids.add(id)
  }
  const lookup = buildProbeLookup(llm, settings, preConfigurable)
  const targets = Object.create(null)
  const safeTargets = Object.create(null)
  for (const id of ids) {
    const customTestUrl = (configuredProviders && Object.hasOwn(configuredProviders, id))
      ? (configuredProviders[id]?.testUrl ?? '')
      : ''
    const autoTarget = resolveProviderProbeTarget(llm, settings, id, '', lookup, sec)
    const activeTarget = customTestUrl
      ? resolveProviderProbeTarget(llm, settings, id, customTestUrl, lookup, sec)
      : autoTarget
    targets[id] = {
      ...activeTarget,
      autoUrl: autoTarget.url,
      autoSource: autoTarget.source,
    }
    safeTargets[id] = {
      ...activeTarget,
      url: redactProbeUrl(activeTarget.url),
      autoUrl: redactProbeUrl(autoTarget.url),
      autoSource: autoTarget.source,
    }
  }
  return { targets, safeTargets, lookup }
}

const MAX_JSON_BODY_BYTES = 64 * 1024

/** Read and validate a plain-object JSON request body with streaming size cap. */
async function readJsonBody(request) {
  const rawLen = request?.headers?.get?.('content-length')
  if (rawLen != null && rawLen !== '') {
    const declared = Number(rawLen)
    if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) {
      return { ok: false, status: 413, error: 'Request body too large' }
    }
  }
  let text = ''
  try {
    if (request?.body && typeof request.body.getReader === 'function') {
      const reader = request.body.getReader()
      const chunks = []
      let totalBytes = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          const buf = value instanceof Uint8Array
            ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            : Buffer.from(String(value), 'utf8')
          totalBytes += buf.byteLength
          if (totalBytes > MAX_JSON_BODY_BYTES) {
            await reader.cancel().catch(() => {})
            return { ok: false, status: 413, error: 'Request body too large' }
          }
          chunks.push(buf)
        }
      } finally {
        try { reader.releaseLock?.() } catch {}
      }
      text = totalBytes > 0 ? Buffer.concat(chunks, totalBytes).toString('utf8') : ''
    } else {
      text = await request.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_JSON_BODY_BYTES) {
        return { ok: false, status: 413, error: 'Request body too large' }
      }
    }
  } catch {
    return { ok: false, status: 400, error: 'Failed to read request body' }
  }
  if (!text.trim()) return { ok: true, body: {} }
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'Request body must be a JSON object' }
    }
    return { ok: true, body: parsed }
  } catch {
    return { ok: false, status: 400, error: 'Malformed JSON request body' }
  }
}

/** RFC 9110 weak/list `If-None-Match` matcher against a pure-ASCII weak ETag. */
function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false
  const trimmed = String(ifNoneMatch).trim()
  if (trimmed === '*') return true
  const stripWeak = (tag) => tag.trim().replace(/^W\//i, '')
  const target = stripWeak(etag)
  for (const part of trimmed.split(',')) {
    if (stripWeak(part) === target) return true
  }
  return false
}

/** Hash an arbitrary Unicode signature payload into a pure-ASCII fixed-length weak ETag. */
function hashWeakEtag(payload) {
  const digest = createHash('sha256').update(payload).digest('hex').slice(0, 24)
  return `W/"${digest}"`
}

/** Attach compact exit-IP metadata (or explicit exit failure) to a connectivity probe result. */
function attachExitInfo(connResult, exitResult, exitRequested = false) {
  if (!connResult) return connResult
  if (connResult.code === 'refused' || connResult.code === 'proxy-auth') {
    return connResult
  }
  if (exitResult?.ok) {
    return {
      ...connResult,
      exit: {
        ip: exitResult.ip ?? null,
        country: exitResult.country ?? null,
        region: exitResult.region ?? null,
        city: exitResult.city ?? null,
        org: exitResult.org ?? null,
        colo: exitResult.colo ?? null,
        source: exitResult.source ?? null,
      },
    }
  }
  if (exitRequested && connResult.ok && exitResult && !exitResult.ok) {
    return {
      ...connResult,
      exitError: {
        code: exitResult.code ?? 'network-error',
        error: exitResult.error ?? 'Exit-IP probe failed',
      },
    }
  }
  return connResult
}

/**
 * Cordis entry.
 * @param ctx - Cordis context.
 * @param config - entry config resolved through {@link Config}.
 */
export function apply(ctx, config) {
  const engine = createEngine(ctx?.logger)
  let memoryPatch = null
  const section = () => {
    const base = readSection(config)
    return memoryPatch ? { ...base, ...memoryPatch } : base
  }
  let llmService = null
  let settingsService = null
  let toolsService = null
  let systemPromptService = null
  let commandsService = null
  let hostCommandDisposer = null
  let hostCommandRegistered = false
  let webSurfaceActive = Boolean(ctx.get?.('connection') || ctx.get?.('webStartup'))
  let disposed = false
  let toolsRegistered = false
  let promptsRegistered = false
  let activeToolDisposers = []
  let activePromptDisposers = []
  let providerMetaCache = null
  let providerMetaCachedAt = 0
  let providerMetaVersion = 0
  let lastProviderMetaSig = ''
  // Event-invalidated on settings/volatile/service changes; 60s fallback TTL avoids hot settings.describe() scans.
  const PROVIDER_META_TTL_MS = 60_000
  const invalidateProviderMeta = () => {
    providerMetaCache = null
    providerMetaCachedAt = 0
  }

  const getProviderMeta = (force = false) => {
    const now = Date.now()
    if (!force && providerMetaCache && now - providerMetaCachedAt < PROVIDER_META_TTL_MS) {
      return providerMetaCache
    }
    let preConfigurable = null
    try {
      preConfigurable = llmService?.listConfigurableProviders?.() ?? []
    } catch {
      preConfigurable = []
    }
    const availableProviders = collectAvailableProviders(llmService, preConfigurable)
    const curSec = section()
    const { targets, safeTargets, lookup } = collectProbeTargets(
      llmService,
      settingsService,
      availableProviders,
      curSec.providers,
      curSec,
      preConfigurable,
    )
    const nextMetaJson = JSON.stringify([availableProviders, safeTargets])
    if (nextMetaJson !== lastProviderMetaSig) {
      lastProviderMetaSig = nextMetaJson
      providerMetaVersion += 1
    }
    providerMetaCache = {
      availableProviders,
      probeTargets: targets,
      safeProbeTargets: safeTargets,
      lookup,
      sig: nextMetaJson,
      version: providerMetaVersion,
    }
    providerMetaCachedAt = now
    return providerMetaCache
  }

  let cachedContextKey = ''
  let cachedContextText = ''
  const getMemoizedRuntimeProxyContext = () => {
    const st = engine.getStatus()
    if (!st || !st.ok) return ''
    const key = `${st.generation ?? 0}|${st.proxyReachable}|${st.proxyReachableError ?? ''}|${st.proxyDegraded?.at ?? ''}|${st.proxyDegraded?.code ?? ''}`
    if (key === cachedContextKey) return cachedContextText
    cachedContextKey = key
    cachedContextText = formatRuntimeProxyContext(st)
    return cachedContextText
  }

  const persistPatch = async (patch) => {
    if (disposed) throw new Error('dsh-proxy plugin is disposed')
    if (!patch || typeof patch !== 'object') return
    const mergedPatch = memoryPatch ? { ...memoryPatch, ...patch } : patch
    if (settingsService && typeof settingsService.mutate === 'function') {
      const ops = Object.entries(mergedPatch).map(([key, value]) => ({
        op: 'set',
        path: [key],
        value,
      }))
      const res = await settingsService.mutate(name, ops)
      if (disposed) return
      if (res === false || (res && typeof res === 'object' && res.ok === false)) {
        throw new Error(res?.error || 'Settings store rejected proxy config write (read-only or conflict)')
      }
      memoryPatch = null
      return
    }
    if (settingsService && typeof settingsService.update === 'function') {
      const res = await settingsService.update(name, mergedPatch)
      if (disposed) return
      if (res === false || (res && typeof res === 'object' && res.ok === false)) {
        throw new Error(res?.error || 'Settings store rejected proxy config update')
      }
      memoryPatch = null
      return
    }
    if (disposed) throw new Error('dsh-proxy plugin is disposed')
    memoryPatch = mergedPatch
    invalidateProviderMeta()
    engine.apply(section())
  }

  const resolveDefaultProvider = (sessionId = '') => {
    try {
      if (sessionId) {
        const agentsSvc = ctx.get?.('agents')
        const agent = agentsSvc?.get?.(sessionId) ?? agentsSvc?.active?.(sessionId)
        const routed = agent?.session?.requestHeader?.()?.config
        const p = routed?.provider ?? agent?.options?.provider
        if (typeof p === 'string' && p.trim()) return p.trim()
      }
    } catch {
      // Ignore if agents service is unavailable.
    }
    try {
      const defModel = ctx.get?.('agentDefaultModel')
      const sel = defModel?.currentSelection?.()
      if (typeof sel?.provider === 'string' && sel.provider.trim()) return sel.provider.trim()
    } catch {
      // Ignore if agentDefaultModel service is unavailable.
    }
    return ''
  }

  const agentController = createAgentProxyController({
    engine,
    getSection: section,
    persistPatch,
    resolveProbeTarget: (providerId, customTestUrl) => {
      const meta = getProviderMeta(false)
      if (!customTestUrl && providerId && meta.probeTargets?.[providerId]) {
        return meta.probeTargets[providerId]
      }
      return resolveProviderProbeTarget(llmService, settingsService, providerId, customTestUrl, meta.lookup, section())
    },
    collectProviders: () => getProviderMeta(false).availableProviders,
    getDefaultProvider: (sessionId) => resolveDefaultProvider(sessionId),
  })

  const disposeToolRegistrations = () => {
    toolsRegistered = false
    const list = activeToolDisposers
    activeToolDisposers = []
    for (const dispose of list) {
      try { dispose?.() } catch {}
    }
  }

  const disposePromptRegistrations = () => {
    promptsRegistered = false
    const list = activePromptDisposers
    activePromptDisposers = []
    for (const dispose of list) {
      try { dispose?.() } catch {}
    }
  }

  const syncAgentCapabilities = () => {
    if (disposed) return
    const enabled = section().agentTools !== false
    if (!enabled) {
      disposeToolRegistrations()
      disposePromptRegistrations()
      return
    }
    if (toolsService && !toolsRegistered && typeof toolsService.register === 'function') {
      toolsRegistered = true
      for (const tool of agentController.tools) {
        try {
          const dispose = toolsService.register(tool)
          if (typeof dispose === 'function') activeToolDisposers.push(dispose)
        } catch (err) {
          ctx?.logger?.warn?.(`dsh-proxy: failed to register tool "${tool.name}" — ${err?.message ?? String(err)}`)
        }
      }
    }
    if (systemPromptService && !promptsRegistered) {
      const added = []
      try {
        if (typeof systemPromptService.section === 'function') {
          const disposeSec = systemPromptService.section({
            name: 'tool:dsh-proxy',
            order: PROXY_PROMPT_SECTION_ORDER,
            interpolate: false,
            text: PROXY_TOOLS_GUIDANCE,
            retirement: PROXY_TOOLS_RETIREMENT,
          })
          if (typeof disposeSec === 'function') added.push(disposeSec)
        }
        if (typeof systemPromptService.context === 'function') {
          const disposeCtx = systemPromptService.context({
            name: 'dsh-proxy:route',
            order: PROXY_RUNTIME_CONTEXT_ORDER,
            interpolate: false,
            text: getMemoizedRuntimeProxyContext,
          })
          if (typeof disposeCtx === 'function') added.push(disposeCtx)
        }
        activePromptDisposers.push(...added)
        promptsRegistered = true
      } catch (err) {
        for (const dispose of added) {
          try { dispose?.() } catch {}
        }
        ctx?.logger?.warn?.(`dsh-proxy: failed to register systemPrompt awareness — ${err?.message ?? String(err)}`)
      }
    }
  }

  const disposeHostCommand = () => {
    hostCommandRegistered = false
    const dispose = hostCommandDisposer
    hostCommandDisposer = null
    if (typeof dispose === 'function') {
      try { dispose() } catch {}
    }
  }

  // Register Host `/proxy` command ONLY in headless/CLI/TUI runtimes where no Web
  // surface (`connection` / `webStartup`) is present. On Desktop/Web, `client.js`
  // owns `/proxy` via `commandUi.register` + `inputTriggers` + `POST /api/dsh-proxy/command`
  // (like built-in `/model`), preventing `command/run` / `command/done` session-log pollution.
  const syncHostCommandRegistration = () => {
    if (disposed || webSurfaceActive) {
      disposeHostCommand()
      return
    }
    if (commandsService && !hostCommandRegistered && typeof commandsService.register === 'function') {
      try {
        const dispose = commandsService.register(agentController.command)
        hostCommandRegistered = true
        if (typeof dispose === 'function') hostCommandDisposer = dispose
      } catch (err) {
        ctx?.logger?.warn?.(`dsh-proxy: failed to register /proxy host command — ${err?.message ?? String(err)}`)
      }
    }
  }

  engine.apply(section())
  ctx.on('loader/volatile-update', () => {
    memoryPatch = null
    invalidateProviderMeta()
    engine.apply(section())
    syncAgentCapabilities()
  })
  ctx.on('settings/document-updated', () => invalidateProviderMeta())
  ctx.effect(() => () => {
    disposed = true
    disposeToolRegistrations()
    disposePromptRegistrations()
    disposeHostCommand()
    engine.restore()
  }, 'dsh-proxy: dispatcher lifetime')

  // Expose model-facing proxy_status / proxy_test / proxy_set tools when available.
  ctx.inject(['tools'], (toolsCtx) => {
    const svc = toolsCtx.tools
    toolsService = svc
    syncAgentCapabilities()
    toolsCtx.effect(() => () => {
      disposeToolRegistrations()
      if (toolsService === svc) toolsService = null
    }, 'dsh-proxy: agent tools')
  })

  // Expose live outbound proxy runtime context & tool guidance in Agent conversations.
  ctx.inject(['systemPrompt'], (spCtx) => {
    const svc = spCtx.systemPrompt
    systemPromptService = svc
    syncAgentCapabilities()
    spCtx.effect(() => () => {
      disposePromptRegistrations()
      if (systemPromptService === svc) systemPromptService = null
    }, 'dsh-proxy: systemPrompt awareness')
  })

  // Register human `/proxy` slash command on Host only for CLI/TUI (non-Web) runtimes.
  ctx.inject(['commands'], (cmdCtx) => {
    const svc = cmdCtx.commands
    if (typeof svc?.register !== 'function') return
    commandsService = svc
    syncHostCommandRegistration()
    cmdCtx.effect(() => () => {
      disposeHostCommand()
      if (commandsService === svc) commandsService = null
    }, 'dsh-proxy: /proxy command')
  })

  // The general settings group owns this section's UI, so no automatic page.
  ctx.inject(['settings'], (settingsCtx) => {
    const settings = settingsCtx.settings
    settingsService = settings
    invalidateProviderMeta()
    settingsCtx.effect(() => () => {
      if (settingsService === settings) settingsService = null
      invalidateProviderMeta()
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
    invalidateProviderMeta()
    llmCtx.effect(() => () => {
      if (llmService === llm) llmService = null
      invalidateProviderMeta()
    }, 'dsh-proxy: llm service ref')

    llmCtx.on('llm/stream', (options, next) => engine.wrapProviderStream(options?.provider, next))

    if (typeof llm?.discoverModels === 'function') {
      const hadOwnDiscover = Object.hasOwn(llm, 'discoverModels')
      const originalDiscover = llm.discoverModels
      let discoverHookActive = true
      const wrappedDiscover = function discoverModels(...args) {
        if (!discoverHookActive) return originalDiscover.apply(this, args)
        const request = args[1]
        return engine.runForProvider(
          request?.provider,
          () => originalDiscover.apply(this, args),
        )
      }
      llm.discoverModels = wrappedDiscover
      llmCtx.effect(() => () => {
        discoverHookActive = false
        if (llm.discoverModels === wrappedDiscover) {
          if (hadOwnDiscover) llm.discoverModels = originalDiscover
          else delete llm.discoverModels
        }
      }, 'dsh-proxy: discoverModels hook')
    }
  })

  // Read-only route snapshot (plus discovered providers) and active probe route.
  ctx.inject(['connection'], (connectionCtx) => {
    webSurfaceActive = true
    syncHostCommandRegistration()
    connectionCtx.effect(() => () => {
      webSurfaceActive = Boolean(ctx.get?.('webStartup'))
      syncHostCommandRegistration()
    }, 'dsh-proxy: web surface command handoff')

    const statusCache = {
      false: { etag: '', body: '' },
      true: { etag: '', body: '' },
    }

    const disposeStatus = connectionCtx.connection?.fetch?.register?.({
      path: STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          let forceRefresh = false
          let includeLogs = false
          try {
            const url = new URL(request.url, 'http://localhost')
            forceRefresh = url.searchParams.get('refresh') === '1'
            includeLogs = url.searchParams.get('logs') === '1'
          } catch {
            // Ignore malformed request URLs.
          }
          try {
            await engine.refreshSystemProxyAsync(forceRefresh ? 0 : 5_000)
          } catch {
            // Keep last known snapshot on transient OS proxy read failure.
          }
          const meta = getProviderMeta(forceRefresh)
          const [diskVersion, detectedSystemProxy, health] = await Promise.all([
            readDiskVersionAsync(forceRefresh),
            engine.peekSystemProxyAsync(forceRefresh).catch(() => null),
            // On steady 3s UI polls, allow 4.5s health cache TTL so background liveness
            // watcher serves cached results without spawning extra TCP sockets per poll.
            engine.checkRoutesHealth(forceRefresh, forceRefresh ? 0 : 4_500).catch(() => ({
              proxyReachable: null,
              proxyReachableError: null,
              providers: {},
            })),
          ])
          const baseStatus = engine.getStatus() ?? { ok: false, code: 'uninitialized', providers: {} }
          const effectiveProxyReachable = health.proxyReachable ?? baseStatus.proxyReachable ?? null
          const effectiveProxyReachableError = health.proxyReachable !== null
            ? (health.proxyReachableError ?? null)
            : (baseStatus.proxyReachableError ?? null)
          const provHealthSig = Object.entries(health.providers ?? {})
            .map(([id, ph]) => `${id}:${ph?.reachable ? 1 : 0}:${ph?.error ?? ''}:${baseStatus.providers?.[id]?.fallbackActive ? 1 : 0}`)
            .sort()
            .join(',')
          const logSig = includeLogs
            ? `L${baseStatus.requestLogSeq ?? 0}`
            : `S${baseStatus.requestLogSeq ?? 0}`
          const etagPayload = [
            baseStatus.generation ?? 0,
            baseStatus.fallbackActive ? 1 : 0,
            baseStatus.harnessSync?.state ?? '',
            baseStatus.harnessSync?.via ?? '',
            baseStatus.harnessSync?.verified ? 1 : 0,
            effectiveProxyReachable === null ? 'n' : effectiveProxyReachable ? '1' : '0',
            effectiveProxyReachableError ?? '',
            baseStatus.proxyDegraded?.at ?? '',
            baseStatus.proxyDegraded?.code ?? '',
            detectedSystemProxy?.endpoint ?? '',
            detectedSystemProxy?.source ?? '',
            diskVersion ?? BOOT_VERSION ?? '',
            meta.version,
            provHealthSig,
            logSig,
          ].join('\0')
          const etag = hashWeakEtag(etagPayload)
          const ifNoneMatch = request?.headers?.get?.('if-none-match')
          if (!forceRefresh && ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
            return new Response(null, {
              status: 304,
              headers: { etag, 'cache-control': 'no-store' },
            })
          }
          const cacheSlot = statusCache[includeLogs]
          if (etag === cacheSlot.etag && cacheSlot.body) {
            return new Response(cacheSlot.body, {
              status: 200,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                etag,
                'cache-control': 'no-store',
              },
            })
          }
          const mergedProviders = {}
          for (const [id, entry] of Object.entries(baseStatus.providers ?? {})) {
            const ph = health.providers?.[id]
            mergedProviders[id] = ph
              ? { ...entry, reachable: ph.reachable, reachableError: ph.error ?? null }
              : entry
          }
          const bodyJson = JSON.stringify({
            ...baseStatus,
            providers: mergedProviders,
            proxyReachable: effectiveProxyReachable,
            proxyReachableError: effectiveProxyReachableError,
            availableProviders: meta.availableProviders,
            probeTargets: meta.safeProbeTargets,
            detectedSystemProxy,
            ...(includeLogs ? { recentRequests: engine.getRequestLog(80) } : {}),
            version: BOOT_VERSION,
            diskVersion: diskVersion ?? BOOT_VERSION,
            restartRequired: Boolean(BOOT_VERSION && diskVersion && diskVersion !== BOOT_VERSION),
          })
          cacheSlot.etag = etag
          cacheSlot.body = bodyJson
          return new Response(bodyJson, {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              etag,
              'cache-control': 'no-store',
            },
          })
        } catch (err) {
          ctx?.logger?.warn?.(`dsh-proxy: status route error — ${err?.message ?? String(err)}`)
          return Response.json(
            { ok: false, code: 'status-error', error: err?.message ?? 'Status error' },
            { status: 500, headers: { 'cache-control': 'no-store' } },
          )
        }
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
        const parsedReq = await readJsonBody(request)
        if (!parsedReq.ok) {
          return Response.json(
            { ok: false, code: 'invalid-json', error: parsedReq.error },
            { status: parsedReq.status, headers: { 'cache-control': 'no-store' } },
          )
        }
        const body = parsedReq.body
        const requestedProvider = typeof body?.provider === 'string' ? body.provider.trim() : ''
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
        const useDefaultProvider = Boolean(body?.useDefaultProvider)
        const mode = typeof body?.mode === 'string' ? body.mode.trim() : ''
        const provider = requestedProvider
          || (!mode && useDefaultProvider && !(typeof body?.url === 'string' && body.url.trim())
            ? resolveDefaultProvider(sessionId)
            : '')

        const currentSection = section()
        const isLocalDiagTarget = (diag) => Boolean(
          diag?.ok && (
            diag.decision === 'bypass-loopback'
            || diag.decision === 'bypass-lan'
            || (diag.effectiveRoute === 'direct' && isLocalOrLanProbeHost(diag.hostname, diag.port, currentSection.loopbackRules, currentSection.lanRules))
          ),
        )

        if (mode === 'exit-ip') {
          const reqVia = body?.via === 'direct' || body?.via === 'proxy' ? body.via : ''
          let resolvedVia = reqVia || 'auto'
          if (!reqVia) {
            const rawUrl = typeof body?.url === 'string' ? body.url.trim() : ''
            let diagUrl = ''
            if (rawUrl) {
              const normalized = parseProbeUrl(rawUrl, currentSection)
              if (!normalized) {
                return Response.json(
                  { ok: false, code: 'invalid-url', error: 'Invalid http(s) test URL' },
                  { status: 400, headers: { 'cache-control': 'no-store' } },
                )
              }
              diagUrl = normalized
            } else if (provider) {
              const meta = getProviderMeta(false)
              const savedTestUrl = (currentSection.providers && Object.hasOwn(currentSection.providers, provider))
                ? (currentSection.providers[provider]?.testUrl ?? '')
                : ''
              diagUrl = (meta.probeTargets && Object.hasOwn(meta.probeTargets, provider))
                ? meta.probeTargets[provider].url
                : resolveProviderProbeTarget(llmService, settingsService, provider, savedTestUrl, meta.lookup, currentSection).url
            } else {
              diagUrl = DEFAULT_TEST_URL
            }
            const diag = diagUrl ? engine.diagnoseUrl(diagUrl, provider || undefined) : null
            if (isLocalDiagTarget(diag)) {
              return Response.json(
                { ok: false, skipped: true, code: 'local-target' },
                { headers: { 'cache-control': 'no-store' } },
              )
            }
            if (diag?.ok) {
              resolvedVia = diag.effectiveRoute === 'direct' ? 'direct' : 'proxy'
            }
          }
          const result = await engine.probeExitInfo({
            provider: provider || undefined,
            via: resolvedVia,
            force: Boolean(body?.force),
          })
          const safeResult = result?.target
            ? { ...result, target: redactProbeUrl(result.target) }
            : result
          return Response.json(safeResult, { headers: { 'cache-control': 'no-store' } })
        }

        const rawRequestedUrl = typeof body?.url === 'string' ? body.url.trim() : ''
        const requestedUrl = rawRequestedUrl ? parseProbeUrl(rawRequestedUrl, currentSection) : null
        if (rawRequestedUrl && !requestedUrl) {
          return Response.json(
            { ok: false, code: 'invalid-url', error: 'Invalid http(s) test URL' },
            { status: 400, headers: { 'cache-control': 'no-store' } },
          )
        }
        const includeExit = body?.includeExit !== undefined
          ? Boolean(body.includeExit)
          : currentSection.detectExitIp !== false

        const runUnifiedProbe = async (connOptions, exitProvider) => {
          if (!includeExit) {
            return engine.testConnection(connOptions)
          }
          const diagTarget = connOptions?.url || DEFAULT_TEST_URL
          const diag = engine.diagnoseUrl(diagTarget, exitProvider || undefined)
          if (isLocalDiagTarget(diag)) {
            return engine.testConnection(connOptions)
          }
          const expectedVia = diag?.ok ? (diag.effectiveRoute === 'direct' ? 'direct' : 'proxy') : 'auto'
          const exitAbort = new AbortController()
          const exitPromise = engine.probeExitInfo({
            provider: exitProvider || undefined,
            via: expectedVia,
            signal: exitAbort.signal,
          }).catch(() => null)
          let connResult
          try {
            connResult = await engine.testConnection(connOptions)
          } catch (err) {
            exitAbort.abort()
            throw err
          }
          if (!connResult.ok) {
            exitAbort.abort()
            return connResult
          }
          if (connResult.route === 'direct' && expectedVia === 'proxy') {
            exitAbort.abort()
            const directExit = await engine.probeExitInfo({
              provider: exitProvider || undefined,
              via: 'direct',
              force: true,
            }).catch(() => null)
            return attachExitInfo(connResult, directExit, true)
          }
          if (connResult.route !== 'direct' && expectedVia === 'direct') {
            exitAbort.abort()
            const proxyExit = await engine.probeExitInfo({
              provider: exitProvider || undefined,
              via: 'proxy',
              force: true,
            }).catch(() => null)
            return attachExitInfo(connResult, proxyExit, true)
          }
          const exitResult = await exitPromise
          return attachExitInfo(connResult, exitResult, true)
        }

        if (provider) {
          const savedTestUrl = (currentSection.providers && Object.hasOwn(currentSection.providers, provider))
            ? (currentSection.providers[provider]?.testUrl ?? '')
            : ''
          let resolved
          if (requestedUrl) {
            resolved = { url: requestedUrl, source: 'custom' }
          } else {
            const meta = getProviderMeta(false)
            resolved = (meta.probeTargets && Object.hasOwn(meta.probeTargets, provider))
              ? meta.probeTargets[provider]
              : resolveProviderProbeTarget(llmService, settingsService, provider, savedTestUrl, meta.lookup, currentSection)
          }
          const isDefault204 = resolved.url === DEFAULT_TEST_URL
          const probed = await runUnifiedProbe(
            {
              provider,
              url: resolved.url,
              acceptAnyHttp: !isDefault204,
            },
            provider,
          )
          const safeUrl = redactProbeUrl(probed?.url || resolved.url)
          const safeTarget = probed?.target ? redactProbeUrl(probed.target) : safeUrl
          return Response.json(
            { ...probed, target: safeTarget, url: safeUrl, provider, targetSource: resolved.source },
            { headers: { 'cache-control': 'no-store' } },
          )
        }

        const targetUrl = requestedUrl || undefined
        const isDefault204 = !targetUrl || targetUrl === DEFAULT_TEST_URL
        const probed = await runUnifiedProbe(
          {
            url: targetUrl,
            acceptAnyHttp: !isDefault204,
          },
          '',
        )
        const safeUrl = redactProbeUrl(probed?.url || targetUrl || DEFAULT_TEST_URL)
        const safeTarget = probed?.target ? redactProbeUrl(probed.target) : safeUrl
        return Response.json(
          { ...probed, target: safeTarget, url: safeUrl },
          { headers: { 'cache-control': 'no-store' } },
        )
      },
    })
    if (disposeTest) {
      connectionCtx.effect(
        () => () => { void Promise.resolve(disposeTest()).catch(() => {}) },
        'dsh-proxy: test route',
      )
    }

    const disposeDiagnose = connectionCtx.connection?.fetch?.register?.({
      path: DIAGNOSE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const parsedReq = await readJsonBody(request)
        if (!parsedReq.ok) {
          return Response.json(
            { ok: false, code: 'invalid-json', error: parsedReq.error },
            { status: parsedReq.status, headers: { 'cache-control': 'no-store' } },
          )
        }
        const body = parsedReq.body
        const action = typeof body?.action === 'string' ? body.action.trim() : 'diagnose'
        if (action === 'clear-logs') {
          const cleared = engine.clearRequestLog()
          const st = engine.getStatus()
          return Response.json(
            { ok: true, cleared, seq: st?.requestLogSeq ?? 0, count: 0, entries: [] },
            { headers: { 'cache-control': 'no-store' } },
          )
        }
        if (action === 'logs') {
          const rawLimit = Number(body?.limit)
          const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), 80) : 80
          const st = engine.getStatus()
          return Response.json(
            {
              ok: true,
              seq: st?.requestLogSeq ?? 0,
              count: st?.requestLogCount ?? 0,
              entries: engine.getRequestLog(limit),
            },
            { headers: { 'cache-control': 'no-store' } },
          )
        }
        const rawUrl = typeof body?.url === 'string' ? body.url.trim() : ''
        const provider = typeof body?.provider === 'string' ? body.provider.trim() : ''
        const diag = engine.diagnoseUrl(rawUrl, provider)
        const safeDiag = !diag.ok && diag.error
          ? { ...diag, error: redactAnyUrl(diag.error) }
          : diag
        return Response.json(safeDiag, {
          status: safeDiag.ok ? 200 : 400,
          headers: { 'cache-control': 'no-store' },
        })
      },
    })
    if (disposeDiagnose) {
      connectionCtx.effect(
        () => () => { void Promise.resolve(disposeDiagnose()).catch(() => {}) },
        'dsh-proxy: diagnose route',
      )
    }

    const disposeCommand = connectionCtx.connection?.fetch?.register?.({
      path: COMMAND_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const parsedReq = await readJsonBody(request)
        if (!parsedReq.ok) {
          return Response.json(
            { ok: false, kind: 'error', text: parsedReq.error },
            { status: parsedReq.status, headers: { 'cache-control': 'no-store' } },
          )
        }
        const body = parsedReq.body
        const rawInput = typeof body?.rawInput === 'string'
          ? body.rawInput
          : (typeof body?.args === 'string' ? body.args : '')
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
        let agent = null
        if (sessionId) {
          try {
            const agentsSvc = ctx.get?.('agents')
            agent = agentsSvc?.get?.(sessionId) ?? agentsSvc?.active?.(sessionId) ?? null
          } catch {
            // Ignore when agents service is unavailable.
          }
        }
        try {
          const result = await agentController.command.handler({ rawInput, agent, sessionId })
          return Response.json(
            {
              ok: result?.kind !== 'error',
              kind: result?.kind === 'error' ? 'error' : 'success',
              text: String(result?.text ?? ''),
            },
            { headers: { 'cache-control': 'no-store' } },
          )
        } catch (err) {
          return Response.json(
            {
              ok: false,
              kind: 'error',
              text: `执行失败：${err?.message ?? String(err)}`,
            },
            { headers: { 'cache-control': 'no-store' } },
          )
        }
      },
    })
    if (disposeCommand) {
      connectionCtx.effect(
        () => () => { void Promise.resolve(disposeCommand()).catch(() => {}) },
        'dsh-proxy: command route',
      )
    }
  })
}
