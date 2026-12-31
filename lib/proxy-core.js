/**
 * dsh-proxy routing engine.
 *
 * Pure Node/undici logic with no DSH imports, so it can be exercised by the
 * local test harness. The Cordis entry in `index.js` owns the plugin lifetime,
 * the Config schema, and the status route; everything here decides which
 * dispatcher the process uses and which proxy environment children inherit.
 *
 * Pure URL/CIDR/bypass rules live in `./rules.js`, and OS proxy detection,
 * EnvManager, TCP reachability, and exit-IP parsers live in `./os-proxy.js`;
 * both are re-exported here for full API compatibility.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import dc from 'node:diagnostics_channel'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  Agent,
  Dispatcher,
  EnvHttpProxyAgent,
  ProxyAgent,
  Socks5ProxyAgent,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from 'undici'
import {
  DEFAULT_LAN_RULES,
  DEFAULT_LOOPBACK_RULES,
  EXIT_PROBE_ENDPOINTS,
  LAN_NO_PROXY,
  LOOPBACK_NO_PROXY,
  PROVIDER_MODES,
  PROXY_MODES,
  ROUTING_POLICIES,
  compileNoProxyRules,
  filterSystemNoProxy,
  isLanHostname,
  isLocalOrLanProbeHost,
  isLoopbackHostname,
  matchCompiledNoProxyRule,
  matchesCompiledNoProxy,
  matchesIpv4Cidr,
  matchesIpv6Cidr,
  matchesNoProxy,
  mergeLoopbackNoProxy,
  mergeNoProxyRules,
  normalizeExitProbes,
  normalizePresets,
  normalizeProbeUrl,
  normalizeProviders,
  normalizeProxyUrl,
  originParts,
  parseIpv4,
  parseIpv6,
  parseNoProxyList,
  readSection,
  redactProxyUrl,
  resolveExitEndpoints,
} from './rules.js'
import {
  NO_PROXY_ENV_KEYS,
  PROXY_ENV_KEYS,
  PROXY_ONLY_ENV_KEYS,
  PROXY_UNREACHABLE_CODES,
  checkProxyEndpointReachable,
  classifyProbeError,
  createEnvManager,
  detectSystemProxy,
  detectSystemProxyAsync,
  extractNetworkErrorCode,
  parseCloudflareTrace,
  parseGenericExitResponse,
  parseGnomeProxy,
  parseIpinfoResponse,
  parseIpsbResponse,
  parseKdeProxy,
  parseScutilProxy,
  parseWindowsProxy,
  proxyFromEnv,
  readLinuxProxy,
  readMacosProxy,
  readWindowsProxy,
  systemProxySignature,
} from './os-proxy.js'

export * from './rules.js'
export * from './os-proxy.js'

/** Grace period before force-destroying a retired global dispatcher's sockets. */
const RETIRE_DESTROY_MS = 30_000
/** Grace period for retired per-provider dispatchers (long streaming responses). */
const RETIRE_PROVIDER_DESTROY_MS = 10 * 60_000
/** Default interval for polling OS system proxy changes while system mode is active. */
export const SYSTEM_POLL_INTERVAL_MS = 5_000
/** Default interval for proactive local TCP liveness checks while a proxy endpoint is configured. */
export const LIVENESS_POLL_INTERVAL_MS = 2_500
/** Maximum outbound request route records retained in the in-memory ring buffer. */
export const MAX_REQUEST_LOG_ENTRIES = 80
/** Default lightweight connectivity probe URL for Test Connection. */
export const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204'
/** Default timeout for Test Connection probes. */
const DEFAULT_TEST_TIMEOUT_MS = 8_000

/** Canonical proxy protocol -> dispatcher factory. */
const PROXY_AGENT_FACTORIES = {
  // Use ProxyAgent directly for single-URL HTTP/HTTPS proxies: unlike
  // EnvHttpProxyAgent it allocates 1 pool instead of 3 dispatchers and skips
  // per-request URL/NO_PROXY re-parsing (RoutingDispatcher owns all bypasses).
  http: (url) => new ProxyAgent(url),
  https: (url) => new ProxyAgent(url),
  socks5: (url) => new Socks5ProxyAgent(url),
}

/** Maximum cached origin bypass decisions per RoutingDispatcher. */
const ROUTE_DECISION_CACHE_MAX = 256

/** Whether `options.body` is still unconsumed/unlocked at failover time. */
function isBodyStillReplayable(body) {
  if (body == null || typeof body === 'string' || ArrayBuffer.isView(body) || body instanceof ArrayBuffer) return true
  if (typeof body === 'object') {
    if (body.locked === true || body.destroyed === true || body.readableEnded === true) return false
  }
  return true
}

/** Tracks a single fail-open dispatch + transparent direct retry so request logs coalesce cleanly. */
const dispatchAttemptStorage = new AsyncLocalStorage()

/** Return a stable error code when an error means the proxy endpoint itself is unreachable. */
function isProxyUnreachableError(err) {
  const code = extractNetworkErrorCode(err)
  return PROXY_UNREACHABLE_CODES.has(code) ? code : null
}

/** Shared state for one fail-open dispatch + transparent direct retry. */
class FailoverState {
  constructor(direct, options, handler, fb, attemptToken) {
    this.direct = direct
    this.options = options
    this.handler = handler
    this.fb = fb
    this.attemptToken = attemptToken
    this.responseStarted = false
    this.bodySent = false
    this.started = false
    this.retried = false
    this.aborted = false
    this.abortReason = undefined
    this.paused = false
    this.proxyController = null
    this.directController = null
    this.legacyProxyAbort = null
    this.legacyDirectAbort = null
    const state = this
    this.facadeController = {
      abort(reason) {
        state.aborted = true
        state.abortReason = reason
        ;(state.directController ?? state.proxyController)?.abort?.(reason)
      },
      pause() {
        state.paused = true
        ;(state.directController ?? state.proxyController)?.pause?.()
      },
      resume() {
        state.paused = false
        ;(state.directController ?? state.proxyController)?.resume?.()
      },
      get paused() {
        const ctrl = state.directController ?? state.proxyController
        return ctrl && 'paused' in ctrl ? Boolean(ctrl.paused) : state.paused
      },
      get aborted() {
        return Boolean(state.aborted || (state.directController ?? state.proxyController)?.aborted)
      },
      get reason() {
        return state.aborted ? state.abortReason : (state.directController ?? state.proxyController)?.reason
      },
      get rawHeaders() {
        return (state.directController ?? state.proxyController)?.rawHeaders
      },
      get rawTrailers() {
        return (state.directController ?? state.proxyController)?.rawTrailers
      },
    }
  }

  tryFailover(err, legacy) {
    if (this.responseStarted || this.retried || this.aborted) return false
    const code = isProxyUnreachableError(err)
    if (!code) return false
    this.fb.onUnreachable(code)
    if (this.bodySent || !isBodyStillReplayable(this.options?.body)) return false
    const prevProxyController = this.proxyController
    const prevLegacyProxyAbort = this.legacyProxyAbort
    this.proxyController = null
    this.legacyProxyAbort = null
    this.retried = true
    this.attemptToken.failoverCode = code
    const retryHandler = this.started
      ? (legacy ? new LegacyRetryHandler(this) : new ModernRetryHandler(this))
      : this.handler
    // NOTE: `Dispatcher.dispatch()` returns a backpressure boolean (`false` on
    // cold TLS/TCP sockets while connecting), NOT whether dispatch succeeded.
    try {
      dispatchAttemptStorage.run(this.attemptToken, () => {
        this.direct.dispatch(this.options, retryHandler)
      })
    } catch {
      this.proxyController = prevProxyController
      this.legacyProxyAbort = prevLegacyProxyAbort
      this.retried = false
      this.attemptToken.failoverCode = null
      return false
    }
    return true
  }
}

/** Monomorphic undici v7/v8 modern handler wrapper (zero ES Proxy/Map/bind overhead per chunk). */
class ModernFailoverHandler {
  constructor(state) {
    this.state = state
    this.handler = state.handler
    this.facade = state.facadeController
  }

  onRequestStart(ctrl, context) {
    this.state.started = true
    this.state.proxyController = ctrl
    return this.handler.onRequestStart(this.facade, context)
  }

  onRequestUpgrade(ctrl, statusCode, headers, socket) {
    this.state.responseStarted = true
    return this.handler.onRequestUpgrade?.(this.facade, statusCode, headers, socket)
  }

  onRequestSent() {
    return this.handler.onRequestSent?.()
  }

  onResponseStarted(...args) {
    this.state.responseStarted = true
    return this.handler.onResponseStarted?.(...args)
  }

  onResponseStart(ctrl, statusCode, headers, statusMessage) {
    this.state.responseStarted = true
    return this.handler.onResponseStart?.(this.facade, statusCode, headers, statusMessage)
  }

  onResponseData(ctrl, chunk) {
    return this.handler.onResponseData?.(this.facade, chunk)
  }

  onResponseEnd(ctrl, trailers) {
    return this.handler.onResponseEnd?.(this.facade, trailers)
  }

  onResponseError(ctrl, err) {
    if (!this.state.proxyController && ctrl) this.state.proxyController = ctrl
    if (!ctrl?.aborted && this.state.tryFailover(err, false)) return
    return this.handler.onResponseError?.(this.facade, err)
  }

  onBodySent(chunk) {
    this.state.bodySent = true
    return this.handler.onBodySent?.(chunk)
  }
}

/** Monomorphic retry handler for modern undici handlers after `onRequestStart` was already delivered. */
class ModernRetryHandler {
  constructor(state) {
    this.state = state
    this.handler = state.handler
    this.facade = state.facadeController
  }

  onRequestStart(ctrl) {
    this.state.directController = ctrl
    if (this.state.aborted) ctrl?.abort?.(this.state.abortReason)
    else if (this.state.paused) ctrl?.pause?.()
  }

  onRequestUpgrade(ctrl, statusCode, headers, socket) {
    return this.handler.onRequestUpgrade?.(this.facade, statusCode, headers, socket)
  }

  onRequestSent() {
    return this.handler.onRequestSent?.()
  }

  onResponseStarted(...args) {
    return this.handler.onResponseStarted?.(...args)
  }

  onResponseStart(ctrl, statusCode, headers, statusMessage) {
    return this.handler.onResponseStart?.(this.facade, statusCode, headers, statusMessage)
  }

  onResponseData(ctrl, chunk) {
    return this.handler.onResponseData?.(this.facade, chunk)
  }

  onResponseEnd(ctrl, trailers) {
    return this.handler.onResponseEnd?.(this.facade, trailers)
  }

  onResponseError(ctrl, err) {
    if (!this.state.directController && ctrl) this.state.directController = ctrl
    return this.handler.onResponseError?.(this.facade, err)
  }

  onBodySent(chunk) {
    return this.handler.onBodySent?.(chunk)
  }
}

/** Monomorphic legacy undici handler wrapper (`onConnect` / `onHeaders` / `onData` / `onComplete` / `onError`). */
class LegacyFailoverHandler {
  constructor(state) {
    this.state = state
    this.handler = state.handler
  }

  onConnect(abort, context) {
    this.state.started = true
    this.state.legacyProxyAbort = abort
    const facadeAbort = (err) => {
      this.state.aborted = true
      this.state.abortReason = err
      ;(this.state.legacyDirectAbort ?? this.state.legacyProxyAbort)?.(err)
    }
    return this.handler.onConnect?.(facadeAbort, context)
  }

  onUpgrade(statusCode, headers, socket) {
    this.state.responseStarted = true
    return this.handler.onUpgrade?.(statusCode, headers, socket)
  }

  onRequestSent() {
    return this.handler.onRequestSent?.()
  }

  onHeaders(statusCode, headers, resume, statusText) {
    this.state.responseStarted = true
    return this.handler.onHeaders?.(statusCode, headers, resume, statusText)
  }

  onData(chunk) {
    return this.handler.onData?.(chunk)
  }

  onComplete(trailers) {
    return this.handler.onComplete?.(trailers)
  }

  onBodySent(chunk) {
    this.state.bodySent = true
    return this.handler.onBodySent?.(chunk)
  }

  onError(err) {
    if (this.state.tryFailover(err, true)) return
    return this.handler.onError?.(err)
  }
}

/** Monomorphic retry handler for legacy undici handlers after `onConnect` was already delivered. */
class LegacyRetryHandler {
  constructor(state) {
    this.state = state
    this.handler = state.handler
  }

  onConnect(abort) {
    this.state.legacyDirectAbort = abort
    if (this.state.aborted) abort?.(this.state.abortReason)
  }

  onUpgrade(statusCode, headers, socket) {
    return this.handler.onUpgrade?.(statusCode, headers, socket)
  }

  onRequestSent() {
    return this.handler.onRequestSent?.()
  }

  onHeaders(statusCode, headers, resume, statusText) {
    return this.handler.onHeaders?.(statusCode, headers, resume, statusText)
  }

  onData(chunk) {
    return this.handler.onData?.(chunk)
  }

  onComplete(trailers) {
    return this.handler.onComplete?.(trailers)
  }

  onBodySent(chunk) {
    return this.handler.onBodySent?.(chunk)
  }

  onError(err) {
    return this.handler.onError?.(err)
  }
}

/**
 * Dispatcher that sends matching origins direct and everything else through a
 * proxy dispatcher, so HTTP and SOCKS share one bypass implementation.
 * Rules are pre-compiled once and per-origin decisions are memoized in a
 * bounded cache for O(1) hot-path dispatch.
 *
 * When a `fallback` controller is attached and enabled, proxy-connect refusal
 * (`ECONNREFUSED` / `EHOSTUNREACH` / `ENETUNREACH`) before any response starts
 * immediately flips the route to direct and transparently retries replayable
 * requests on the direct dispatcher so even the first request after a proxy
 * exits does not fail.
 */
class RoutingDispatcher extends Dispatcher {
  /** Marker so diagnostics can recognize dsh-proxy dispatchers. */
  static kind = 'dsh-proxy'

  #direct
  #proxied
  #ownDirect
  #compiledRules
  #routingPolicy
  #compiledProxyHosts
  #bypassLoopback
  #bypassLan
  #compiledLoopback
  #compiledLan
  #fallback
  #decisionCache = new Map()

  constructor(direct, proxied, rules, bypassLoopback, bypassLan = false, loopbackRules = [], lanRules = [], ownDirect = true, fallback = null, routingPolicy = 'bypass', proxyHosts = []) {
    super()
    this.#direct = direct
    this.#proxied = proxied
    this.#ownDirect = ownDirect
    this.#compiledRules = compileNoProxyRules(rules)
    this.#routingPolicy = routingPolicy === 'only' ? 'only' : 'bypass'
    this.#compiledProxyHosts = compileNoProxyRules(proxyHosts)
    this.#bypassLoopback = bypassLoopback ?? false
    this.#bypassLan = bypassLan ?? false
    this.#compiledLoopback = compileNoProxyRules(loopbackRules)
    this.#compiledLan = compileNoProxyRules(lanRules)
    this.#fallback = fallback
  }

  get proxiedDispatcher() {
    return this.#proxied
  }

  /** Update bypass/allowlist rules in place without tearing down the underlying proxy pool. */
  updateRules(rules, bypassLoopback, bypassLan = false, loopbackRules = [], lanRules = [], routingPolicy = 'bypass', proxyHosts = []) {
    this.#compiledRules = compileNoProxyRules(rules)
    this.#routingPolicy = routingPolicy === 'only' ? 'only' : 'bypass'
    this.#compiledProxyHosts = compileNoProxyRules(proxyHosts)
    this.#bypassLoopback = bypassLoopback ?? false
    this.#bypassLan = bypassLan ?? false
    this.#compiledLoopback = compileNoProxyRules(loopbackRules)
    this.#compiledLan = compileNoProxyRules(lanRules)
    this.#decisionCache.clear()
  }

  #computeBypass(origin) {
    const parts = originParts(origin)
    if (parts === null) return false
    const { hostname } = parts
    const portNumber = parts.port == null ? null : Number(parts.port)
    if (this.#bypassLoopback) {
      const hit = this.#compiledLoopback
        ? matchesCompiledNoProxy(hostname, portNumber, this.#compiledLoopback)
        : isLoopbackHostname(hostname)
      if (hit) return true
    }
    if (this.#bypassLan) {
      const hit = this.#compiledLan
        ? matchesCompiledNoProxy(hostname, portNumber, this.#compiledLan)
        : isLanHostname(hostname)
      if (hit) return true
    }
    if (this.#routingPolicy === 'only') {
      return !matchesCompiledNoProxy(hostname, portNumber, this.#compiledProxyHosts)
    }
    return matchesCompiledNoProxy(hostname, portNumber, this.#compiledRules)
  }

  #dispatchWithFallback(options, handler) {
    const fb = this.#fallback
    if (fb.isActive()) return this.#direct.dispatch(options, handler)
    if (!fb.isEnabled()) return this.#proxied.dispatch(options, handler)

    const attemptToken = { entry: null, firstReq: null, failoverCode: null, coalesced: false }
    const state = new FailoverState(this.#direct, options, handler, fb, attemptToken)
    const wrapped = typeof handler?.onRequestStart === 'function'
      ? new ModernFailoverHandler(state)
      : new LegacyFailoverHandler(state)
    return dispatchAttemptStorage.run(attemptToken, () => this.#proxied.dispatch(options, wrapped))
  }

  dispatch(options, handler) {
    const origin = options?.origin
    const cacheKey = typeof origin === 'string' ? origin : (origin?.origin ?? origin?.href ?? null)
    let bypass
    if (cacheKey !== null) {
      const cached = this.#decisionCache.get(cacheKey)
      if (cached !== undefined) {
        bypass = cached
      } else {
        bypass = this.#computeBypass(origin)
        if (this.#decisionCache.size >= ROUTE_DECISION_CACHE_MAX) {
          const oldest = this.#decisionCache.keys().next().value
          if (oldest !== undefined) this.#decisionCache.delete(oldest)
        }
        this.#decisionCache.set(cacheKey, bypass)
      }
    } else {
      bypass = this.#computeBypass(origin)
    }
    if (bypass) return this.#direct.dispatch(options, handler)
    if (this.#fallback) return this.#dispatchWithFallback(options, handler)
    return this.#proxied.dispatch(options, handler)
  }

  /** Fan a lifecycle call out to owned inner dispatchers. */
  #fan(method) {
    const targets = this.#ownDirect ? [this.#direct[method](), this.#proxied[method]()] : [this.#proxied[method]()]
    return Promise.allSettled(targets).then(() => {})
  }

  close() {
    this.#decisionCache.clear()
    return this.#fan('close')
  }

  destroy() {
    this.#decisionCache.clear()
    return this.#fan('destroy')
  }
}

/** Wrap `proxied` in the routing dispatcher when bypass/allowlist routing or fail-open exists. */
function withBypass(proxied, rules, bypassLoopback, bypassLan = false, loopbackRules = [], lanRules = [], sharedDirect = null, fallback = null, routingPolicy = 'bypass', proxyHosts = []) {
  if (!(rules?.length || bypassLoopback || bypassLan || fallback || routingPolicy === 'only')) return proxied
  const direct = sharedDirect ?? new Agent()
  return new RoutingDispatcher(direct, proxied, rules, bypassLoopback, bypassLan, loopbackRules, lanRules, !sharedDirect, fallback, routingPolicy, proxyHosts)
}

/**
 * Build the dispatcher for a resolved manual section.
 * @param section - `{ proxy, noProxy, routingPolicy, proxyHosts, bypassLoopback, bypassLan, loopbackRules, lanRules }`.
 * @param sharedDirect - optional shared direct Agent (not closed when this dispatcher retires).
 * @param fallback - optional fail-open controller `{ isEnabled, isActive, onUnreachable }`.
 * @returns an undici Dispatcher installing the described routing.
 * @throws when the proxy URL is unparseable or its protocol unsupported.
 */
export function buildDispatcher(section, sharedDirect = null, fallback = null) {
  const { url, protocol } = normalizeProxyUrl(section.proxy)
  return withBypass(
    PROXY_AGENT_FACTORIES[protocol](url),
    section.noProxy ?? [],
    section.bypassLoopback !== false,
    section.bypassLan === true,
    section.loopbackRules ?? [],
    section.lanRules ?? [],
    sharedDirect,
    fallback,
    section.routingPolicy === 'only' ? 'only' : 'bypass',
    section.proxyHosts ?? [],
  )
}

/**
 * Build the dispatcher for `system` mode from a detected proxy spec.
 * HTTP(S) wins over SOCKS; both legs are pinned so the agent never re-reads
 * environment variables for a missing leg.
 * @param detected - normalized detection result.
 * @param bypassLoopback - honor the section's loopback bypass (default true).
 * @param bypassLan - honor the section's LAN bypass (default false).
 * @param loopbackRules - optional custom loopback rules (empty = built-in defaults).
 * @param lanRules - optional custom LAN rules (empty = built-in defaults).
 * @param sharedDirect - optional shared direct Agent (not closed when this dispatcher retires).
 * @param fallback - optional fail-open controller `{ isEnabled, isActive, onUnreachable }`.
 * @param routingPolicy - `'bypass'` (default) or `'only'` (allowlist).
 * @param proxyHosts - allowlist rules used when `routingPolicy === 'only'`.
 * @returns an undici Dispatcher following the detected system proxy.
 */
export function buildSystemDispatcher(detected, bypassLoopback = true, bypassLan = false, loopbackRules = [], lanRules = [], sharedDirect = null, fallback = null, routingPolicy = 'bypass', proxyHosts = []) {
  const rules = detected?.noProxy ?? []
  if (detected?.httpProxy || detected?.httpsProxy) {
    const http = detected.httpProxy ?? detected.httpsProxy
    const https = detected.httpsProxy ?? detected.httpProxy
    const agent = http === https
      ? new ProxyAgent(http)
      : new EnvHttpProxyAgent({ httpProxy: http, httpsProxy: https, noProxy: '' })
    return withBypass(
      agent,
      rules,
      bypassLoopback,
      bypassLan,
      loopbackRules,
      lanRules,
      sharedDirect,
      fallback,
      routingPolicy,
      proxyHosts,
    )
  }
  if (detected?.socksProxy) {
    return withBypass(new Socks5ProxyAgent(detected.socksProxy), rules, bypassLoopback, bypassLan, loopbackRules, lanRules, sharedDirect, fallback, routingPolicy, proxyHosts)
  }
  return sharedDirect ?? new Agent()
}

/**
 * Top-level dispatcher that routes requests inside an active provider
 * `AsyncLocalStorage` scope to that provider's dispatcher, and delegates
 * everything else to the global fallback dispatcher (proxy or baseline).
 */
class ScopedDispatcher extends Dispatcher {
  /** Marker so diagnostics can recognize dsh-proxy dispatchers. */
  static kind = 'dsh-proxy'

  #storage
  #fallback

  constructor(storage, fallback) {
    super()
    this.#storage = storage
    this.#fallback = fallback
  }

  setFallback(nextFallback) {
    this.#fallback = nextFallback
  }

  dispatch(options, handler) {
    const scoped = this.#storage.getStore()
    const target = (scoped && typeof scoped === 'object' ? scoped.dispatcher : scoped) ?? this.#fallback
    return target.dispatch(options, handler)
  }

  // Owned dispatchers (global proxy & provider routes) are retired explicitly
  // by the engine; closing this router must never close `baseline`.
  close() {
    return Promise.resolve()
  }

  destroy() {
    return Promise.resolve()
  }
}

/** Gracefully retire a replaced dispatcher, then force-close leftovers (releasing timer on close). */
function retire(dispatcher, destroyMs = RETIRE_DESTROY_MS) {
  if (!dispatcher) return
  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    Promise.resolve(dispatcher.destroy?.()).catch(() => {})
  }, destroyMs)
  timer.unref?.()
  Promise.resolve(dispatcher.close?.())
    .catch(() => {})
    .finally(() => {
      if (settled) return
      settled = true
      clearTimeout(timer)
    })
}

/** Package name for DSH's internal HTTP proxy policy module (used by `web_fetch`). */
const HARNESS_PROXY_PKG = '@deepseek-ai/dsh-http-proxy'
const HARNESS_PROXY_SUBPATH = join('node_modules', '@deepseek-ai', 'dsh-http-proxy', 'lib', 'index.js')

function looksLikeHarnessProxyModule(mod) {
  return Boolean(mod && typeof mod.installProxyFromEnvironment === 'function' && typeof mod.proxyRouteFor === 'function')
}

/**
 * Resolve and dynamically import the exact `@deepseek-ai/dsh-http-proxy` ESM
 * instance loaded by the running DSH Host process (Electron desktop asar,
 * standalone CLI argv[1], or shared node_modules). Returns `{ mod: null }`
 * cleanly when running outside DSH or on hosts without that package.
 */
export async function loadHarnessProxyModule() {
  const attempts = []
  const rp = typeof process.resourcesPath === 'string' && process.resourcesPath ? process.resourcesPath : ''
  if (rp) {
    for (const [via, pkgDir] of [['asar-unpacked', 'app.asar.unpacked'], ['asar', 'app.asar']]) {
      const file = join(rp, pkgDir, HARNESS_PROXY_SUBPATH)
      try {
        const mod = await import(pathToFileURL(file).href)
        if (looksLikeHarnessProxyModule(mod)) return { mod, via }
        attempts.push(`${via}: missing installProxyFromEnvironment/proxyRouteFor`)
      } catch (err) {
        attempts.push(`${via}: ${err?.message ?? String(err)}`)
      }
    }
  }
  const argv1 = process.argv?.[1]
  if (argv1 && isAbsolute(argv1)) {
    try {
      const resolved = createRequire(argv1).resolve(HARNESS_PROXY_PKG)
      const mod = await import(pathToFileURL(resolved).href)
      if (looksLikeHarnessProxyModule(mod)) return { mod, via: 'argv' }
      attempts.push('argv: missing installProxyFromEnvironment/proxyRouteFor')
    } catch (err) {
      attempts.push(`argv: ${err?.message ?? String(err)}`)
    }
  }
  try {
    const mod = await import(HARNESS_PROXY_PKG)
    if (looksLikeHarnessProxyModule(mod)) return { mod, via: 'bare' }
    attempts.push('bare: missing installProxyFromEnvironment/proxyRouteFor')
  } catch (err) {
    attempts.push(`bare: ${err?.message ?? String(err)}`)
  }
  return { mod: null, via: null, attempts }
}

function isHttpProxyUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Build the `Map<string, { value: string }>` snapshot expected by
 * `@deepseek-ai/dsh-http-proxy`'s `installProxyFromEnvironment()`.
 * Direct and SOCKS5-only specs return an empty Map so stale HTTP policies are
 * cleared cleanly to direct.
 */
export function buildHarnessProxyEnv(spec) {
  const envMap = new Map()
  if (!spec || spec.kind !== 'http') return envMap
  const httpProxy = isHttpProxyUrl(spec.httpProxy) ? spec.httpProxy.trim() : null
  const httpsProxy = isHttpProxyUrl(spec.httpsProxy) ? spec.httpsProxy.trim() : null
  if (!httpProxy && !httpsProxy) return envMap
  if (httpProxy) envMap.set('http_proxy', { value: httpProxy })
  if (httpsProxy) envMap.set('https_proxy', { value: httpsProxy })
  const loopbackExport = spec.bypassLoopback === false
    ? []
    : (spec.loopbackRules?.length ? spec.loopbackRules : LOOPBACK_NO_PROXY)
  const lanExport = spec.bypassLan === true
    ? (spec.lanRules?.length ? spec.lanRules : LAN_NO_PROXY)
    : []
  const bypassRules = mergeNoProxyRules(spec.noProxy, loopbackExport, lanExport)
    .filter((entry) => !/^<local>$/i.test(entry))
  if (bypassRules.length > 0) {
    envMap.set('no_proxy', { value: bypassRules.join(',') })
  }
  return envMap
}

/**
 * Create the switch engine: applies resolved sections (global + per-provider
 * overrides) to the global dispatcher, `@deepseek-ai/dsh-http-proxy`, and the
 * exported environment, restoring the pre-plugin state on dispose.
 * @param logger - Cordis logger, or null in tests.
 * @param options - optional `{ pollIntervalMs, detectSystemProxy, checkProxyEndpointReachable, loadHarnessProxy, fallbackRecoveryIntervalMs }` overrides (useful in tests).
 * @returns `{ apply(section), restore(), getStatus(), flushHarnessSync(), refreshSystemProxy(), testConnection(opts), runForProvider(id, fn), wrapProviderStream(id, factory) }`.
 */
export function createEngine(logger, options = {}) {
  const pollIntervalMs = options.pollIntervalMs ?? SYSTEM_POLL_INTERVAL_MS
  const hasCustomDetect = typeof options.detectSystemProxy === 'function'
  const detectSystem = options.detectSystemProxy ?? detectSystemProxy
  const checkReachable = options.checkProxyEndpointReachable ?? checkProxyEndpointReachable
  const loadHarness = options.loadHarnessProxy ?? loadHarnessProxyModule
  const livenessIntervalMs = options.livenessIntervalMs
    ?? options.fallbackRecoveryIntervalMs
    ?? (options.pollIntervalMs === 0 ? 0 : LIVENESS_POLL_INTERVAL_MS)
  let baseline
  let lastBaseline
  let sharedDirectAgent = null
  let installedGlobal = null
  let installedGlobalKey = 'direct'
  let installedGlobalTransportKey = 'direct'
  let installedScoped = null
  const providerStorage = new AsyncLocalStorage()
  let providerRoutes = new Map()
  const env = createEnvManager()
  let activeEnvSpec = null
  let envEpoch = 0
  let engineActive = false
  let engineEpoch = 0
  let generation = 0
  let status = null
  let lastSection = null
  let lastPublishArgs = null
  let lastExitProbesKey = ''
  let lastNeedsSystem = false
  let activeFallbackDirect = true
  let configuredGlobalSpec = null
  let globalFallbackActive = false
  let globalFallbackReason = null
  const providerFallbacks = new Map()
  let fallbackRecoveryTimer = null
  let fallbackRecoveryInFlight = false
  let pendingImmediateHealthProbe = false
  let harnessLoaded = null
  let harnessDispose = null
  let harnessAppliedKey = null
  let harnessPendingSpec = undefined
  let harnessSyncPromise = null
  let harnessEpoch = 0
  let harnessSyncStatus = { state: 'idle', via: null, verified: false }

  function getSharedDirectAgent() {
    if (!sharedDirectAgent) sharedDirectAgent = new Agent()
    return sharedDirectAgent
  }

  /** Re-assert our own ScopedDispatcher or baseline after dsh-http-proxy mutates globalDispatcher. */
  function reassertGlobalDispatcher() {
    if (!engineActive) return
    if (installedScoped) setGlobalDispatcher(installedScoped)
    else if (baseline !== undefined) setGlobalDispatcher(baseline)
  }

  /** Re-assert our own exportEnv policy after dsh-http-proxy mutates process.env. */
  function reassertEnv() {
    envEpoch += 1
    if (activeEnvSpec) env.sync(activeEnvSpec)
    else env.restore()
  }

  function harnessSpecKey(spec) {
    if (!spec || spec.kind === 'direct') return 'direct'
    if (spec.kind === 'socks5') return 'socks5'
    const envMap = buildHarnessProxyEnv(spec)
    return `http|${envMap.get('http_proxy')?.value ?? ''}|${envMap.get('https_proxy')?.value ?? ''}|${envMap.get('no_proxy')?.value ?? ''}`
  }

  /** Snapshot all proxy env keys on process.env so dsh-http-proxy never leaks vars when exportEnv=false. */
  function snapshotRawProxyEnv() {
    const snap = {}
    for (const key of PROXY_ENV_KEYS) {
      snap[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined
    }
    return snap
  }

  function restoreRawProxyEnv(snap) {
    for (const key of PROXY_ENV_KEYS) {
      if (snap[key] === undefined) delete process.env[key]
      else process.env[key] = snap[key]
    }
  }

  async function detachHarnessDisposeAsync(expectedHarnessEpoch) {
    if (!harnessDispose) return
    const prev = harnessDispose
    harnessDispose = null
    const epochBefore = envEpoch
    const envSnap = snapshotRawProxyEnv()
    try {
      await Promise.resolve(prev())
    } catch {
      // Ignore disposer errors during teardown.
    }
    if (harnessEpoch !== expectedHarnessEpoch) return
    if (envEpoch === epochBefore) restoreRawProxyEnv(envSnap)
    reassertGlobalDispatcher()
    reassertEnv()
  }

  function restoreLeakedHarnessEnv(envMap, envBeforeInstall) {
    if (!envMap || envMap.size === 0) return
    for (const [key, entry] of envMap.entries()) {
      const val = entry?.value
      if (val === undefined) continue
      for (const spelling of [key, key.toUpperCase()]) {
        if (process.env[spelling] === val && envBeforeInstall[spelling] !== val) {
          if (envBeforeInstall[spelling] === undefined) delete process.env[spelling]
          else process.env[spelling] = envBeforeInstall[spelling]
        }
      }
    }
  }

  function detachHarnessDispose(teardownBaseline = undefined) {
    if (!harnessDispose) return
    const prev = harnessDispose
    harnessDispose = null
    const expectedEpoch = harnessEpoch
    const epochBefore = envEpoch
    const envSnap = snapshotRawProxyEnv()
    try {
      const res = prev()
      if (res && typeof res.then === 'function') {
        void res.catch(() => {}).finally(() => {
          if (harnessEpoch !== expectedEpoch) return
          if (envEpoch === epochBefore) restoreRawProxyEnv(envSnap)
          if (engineActive) {
            reassertGlobalDispatcher()
            reassertEnv()
          } else {
            const targetBase = teardownBaseline !== undefined ? teardownBaseline : lastBaseline
            if (targetBase !== undefined && getGlobalDispatcher()?.constructor?.kind === 'dsh-proxy') {
              setGlobalDispatcher(targetBase)
            }
          }
        })
      }
    } catch {
      // Ignore disposer errors during teardown.
    }
    if (envEpoch === epochBefore) restoreRawProxyEnv(envSnap)
    reassertGlobalDispatcher()
    reassertEnv()
  }

  async function applyHarnessSpecOnce(spec, expectedHarnessEpoch) {
    const key = harnessSpecKey(spec)
    if (harnessAppliedKey === key && harnessSyncStatus.state !== 'error' && harnessSyncStatus.state !== 'idle') {
      return
    }
    if (!harnessLoaded || !harnessLoaded.mod) {
      harnessLoaded = await loadHarness()
    }
    if (!engineActive || harnessEpoch !== expectedHarnessEpoch) return
    const mod = harnessLoaded?.mod
    const via = harnessLoaded?.via ?? null
    if (!mod) {
      harnessAppliedKey = null
      harnessSyncStatus = { state: 'unavailable', via: null, verified: false }
      return
    }
    // Never leave an old dsh-http-proxy policy active while installing the new one.
    await detachHarnessDisposeAsync(expectedHarnessEpoch)
    if (!engineActive || harnessEpoch !== expectedHarnessEpoch) return

    const envMap = buildHarnessProxyEnv(spec)
    const warnings = []
    const epochBefore = envEpoch
    const envBeforeInstall = snapshotRawProxyEnv()
    const restoreAfterInstall = () => {
      if (envEpoch === epochBefore) {
        restoreRawProxyEnv(envBeforeInstall)
      } else if (!activeEnvSpec) {
        restoreLeakedHarnessEnv(envMap, envBeforeInstall)
      }
      if (!engineActive || harnessEpoch !== expectedHarnessEpoch) return
      reassertGlobalDispatcher()
      reassertEnv()
    }
    try {
      const dispose = await mod.installProxyFromEnvironment(envMap, (msg) => {
        if (msg) warnings.push(String(msg))
      })
      if (!engineActive || harnessEpoch !== expectedHarnessEpoch) {
        try { await Promise.resolve(dispose?.()) } catch {}
        if (envEpoch === epochBefore) restoreRawProxyEnv(envBeforeInstall)
        else if (!activeEnvSpec) restoreLeakedHarnessEnv(envMap, envBeforeInstall)
        if (!engineActive && lastBaseline !== undefined && getGlobalDispatcher()?.constructor?.kind === 'dsh-proxy') {
          setGlobalDispatcher(lastBaseline)
        } else if (engineActive) {
          reassertGlobalDispatcher()
          reassertEnv()
        }
        return
      }
      harnessDispose = typeof dispose === 'function' ? dispose : null
      // Restore our ScopedDispatcher & exportEnv immediately so per-provider
      // overrides, SOCKS5, IPv6 CIDR, and exportEnv=false are never clobbered.
      restoreAfterInstall()
      harnessAppliedKey = key

      let verified = false
      try {
        const probe = mod.proxyRouteFor('https://example.com')
        if (spec?.kind === 'http') verified = Boolean(probe && (typeof probe === 'string' || probe.proxy || probe.url))
        else verified = !probe || (typeof probe === 'object' && !probe.proxy && !probe.url)
      } catch {
        verified = false
      }

      if (spec?.kind === 'socks5') {
        harnessSyncStatus = { state: 'unsupported-socks', via, verified: false }
      } else if (spec?.kind === 'http') {
        harnessSyncStatus = { state: 'synced', via, verified }
      } else {
        harnessSyncStatus = { state: 'direct', via, verified }
      }
      if (warnings.length) {
        log('warn', `dsh-proxy: dsh-http-proxy notice — ${warnings.join('; ')}`)
      }
    } catch (err) {
      restoreAfterInstall()
      harnessAppliedKey = null
      harnessSyncStatus = { state: 'error', via, verified: false }
      log('warn', `dsh-proxy: failed to sync @deepseek-ai/dsh-http-proxy — ${err?.message ?? String(err)}`)
    }
  }

  function syncHarnessProxy(spec) {
    const startHarnessEpoch = harnessEpoch
    harnessPendingSpec = spec ?? { kind: 'direct' }
    if (harnessSyncPromise) return harnessSyncPromise
    const drain = (async () => {
      while (engineActive && harnessEpoch === startHarnessEpoch && harnessPendingSpec !== undefined) {
        const nextSpec = harnessPendingSpec
        harnessPendingSpec = undefined
        await applyHarnessSpecOnce(nextSpec, startHarnessEpoch)
      }
    })().finally(() => {
      if (harnessSyncPromise === drain) harnessSyncPromise = null
    })
    harnessSyncPromise = drain
    return drain
  }

  function flushHarnessSync() {
    return harnessSyncPromise ?? Promise.resolve()
  }

  function stopLivenessWatcher() {
    if (fallbackRecoveryTimer) {
      clearInterval(fallbackRecoveryTimer)
      fallbackRecoveryTimer = null
    }
    fallbackRecoveryInFlight = false
  }

  function hasAnyFallbackActive() {
    if (globalFallbackActive) return true
    for (const entry of providerFallbacks.values()) {
      if (entry?.active) return true
    }
    return false
  }

  function hasAnyConfiguredProxyEndpoint() {
    if (!engineActive) return false
    if (configuredGlobalSpec?.endpoint) return true
    for (const [id] of providerRoutes) {
      const prov = status?.providers?.[id]
      if (prov?.code === 'applied' && (prov?.configuredEndpoint ?? prov?.endpoint)) return true
    }
    return false
  }

  function shouldWatchLiveness() {
    if (!engineActive || !(livenessIntervalMs > 0)) return false
    return hasAnyConfiguredProxyEndpoint() || hasAnyFallbackActive()
  }

  function currentLivenessCadenceMs() {
    // Respect explicit custom intervals passed by callers/unit tests verbatim.
    if (options.livenessIntervalMs !== undefined || options.fallbackRecoveryIntervalMs !== undefined) {
      return livenessIntervalMs
    }
    // Adaptive cadence: fast 2s recovery while degraded/in-fallback, relaxed 3.5s while healthy.
    if (hasAnyFallbackActive() || lastGlobalHealth?.reachable === false) return 2_000
    return 3_500
  }

  let activeLivenessCadenceMs = 0

  function runLivenessTick() {
    if (!shouldWatchLiveness()) {
      stopLivenessWatcher()
      activeLivenessCadenceMs = 0
      return
    }
    if (fallbackRecoveryInFlight) return
    fallbackRecoveryInFlight = true
    const startEpoch = engineEpoch
    void (async () => {
      const prevFallback = globalFallbackActive
      const prevReachable = lastGlobalHealth?.reachable ?? null
      const res = await checkRoutesHealth(true)
      if (!engineActive || engineEpoch !== startEpoch) return
      // Re-read OS proxy settings immediately only on reachability/fallback state
      // transition so normal client exit (`ProxyEnable=0`) transitions in ~2s
      // without spawning reg.exe/scutil/gsettings every 2s indefinitely.
      const nextReachable = res.proxyReachable ?? null
      if (
        lastNeedsSystem
        && !hasCustomDetect
        && (globalFallbackActive !== prevFallback || nextReachable !== prevReachable)
      ) {
        await refreshSystemProxyAsync(0).catch(() => null)
      }
      if (!engineActive || engineEpoch !== startEpoch) return
      if (nextReachable !== prevReachable) {
        syncLivenessWatcher(false)
      }
    })()
      .catch(() => null)
      .finally(() => {
        if (engineEpoch !== startEpoch) return
        fallbackRecoveryInFlight = false
        if (pendingImmediateHealthProbe && engineActive && shouldWatchLiveness()) {
          pendingImmediateHealthProbe = false
          runLivenessTick()
        }
      })
  }

  function syncLivenessWatcher(immediateProbe = false) {
    if (!shouldWatchLiveness()) {
      stopLivenessWatcher()
      pendingImmediateHealthProbe = false
      activeLivenessCadenceMs = 0
      return
    }
    const desiredMs = currentLivenessCadenceMs()
    if (fallbackRecoveryTimer && activeLivenessCadenceMs !== desiredMs) {
      clearInterval(fallbackRecoveryTimer)
      fallbackRecoveryTimer = null
    }
    if (!fallbackRecoveryTimer) {
      activeLivenessCadenceMs = desiredMs
      fallbackRecoveryTimer = setInterval(runLivenessTick, desiredMs)
      fallbackRecoveryTimer.unref?.()
    }
    if (immediateProbe) {
      if (fallbackRecoveryInFlight) pendingImmediateHealthProbe = true
      else runLivenessTick()
    }
  }

  function republishCurrentStatus() {
    if (!lastPublishArgs) return
    publish(
      lastPublishArgs.effective,
      lastPublishArgs.code,
      lastPublishArgs.detected,
      lastPublishArgs.providerStatuses,
      lastPublishArgs.combinedSystemNoProxy,
    )
  }

  function setGlobalFallback(active, reason = null) {
    if (!configuredGlobalSpec) return false
    if (active && !activeFallbackDirect) return false
    const nextActive = Boolean(active)
    const nextReason = nextActive ? (reason || 'UNREACHABLE') : null
    if (globalFallbackActive === nextActive && globalFallbackReason === nextReason) return false
    const flipped = globalFallbackActive !== nextActive
    globalFallbackActive = nextActive
    globalFallbackReason = nextReason
    if (flipped) {
      const eps = configuredGlobalSpec.endpoints?.length
        ? configuredGlobalSpec.endpoints
        : (configuredGlobalSpec.endpoint ? [configuredGlobalSpec.endpoint] : [])
      for (const ep of eps) healthCache.delete(ep)
      lastGlobalHealth = { reachable: !nextActive, code: nextActive ? nextReason : null, latencyMs: 0 }
      exitProbeCache.clear()
      if (nextActive) {
        activeEnvSpec = null
        reassertEnv()
        syncHarnessProxy({ kind: 'direct' })
        syncLivenessWatcher()
        log('warn', `dsh-proxy: proxy ${configuredGlobalSpec.endpoint} unreachable (${nextReason}), falling back to direct`)
      } else {
        activeEnvSpec = configuredGlobalSpec.envSpec ?? null
        reassertEnv()
        syncHarnessProxy(configuredGlobalSpec.harnessSpec ?? { kind: 'direct' })
        clearDegraded()
        syncLivenessWatcher()
        log('info', `dsh-proxy: proxy ${configuredGlobalSpec.endpoint} reachable again, resuming proxy route`)
      }
      republishCurrentStatus()
    }
    return flipped
  }

  function setProviderFallback(id, active, reason = null) {
    if (!id || !providerRoutes.has(id)) return false
    if (active && !activeFallbackDirect) return false
    const prev = providerFallbacks.get(id)
    const nextActive = Boolean(active)
    const nextReason = nextActive ? (reason || 'UNREACHABLE') : null
    if (Boolean(prev?.active) === nextActive && (prev?.reason ?? null) === nextReason) return false
    const flipped = Boolean(prev?.active) !== nextActive
    if (flipped) {
      const provStat = status?.providers?.[id]
      if (provStat?.configuredEndpoint) healthCache.delete(provStat.configuredEndpoint)
      if (provStat?.endpoint) healthCache.delete(provStat.endpoint)
    }
    if (nextActive) {
      providerFallbacks.set(id, { active: true, reason: nextReason })
      if (flipped) {
        exitProbeCache.clear()
        syncLivenessWatcher()
        log('warn', `dsh-proxy: provider "${id}" proxy unreachable (${nextReason}), falling back to direct`)
      }
    } else {
      providerFallbacks.delete(id)
      if (flipped) {
        exitProbeCache.clear()
        syncLivenessWatcher()
        log('info', `dsh-proxy: provider "${id}" proxy reachable again, resuming proxy route`)
      }
    }
    if (flipped) republishCurrentStatus()
    return flipped
  }

  const globalFallbackController = {
    isEnabled: () => activeFallbackDirect,
    isActive: () => globalFallbackActive,
    onUnreachable: (code) => setGlobalFallback(true, code),
  }

  function makeProviderFallbackController(id) {
    return {
      isEnabled: () => activeFallbackDirect,
      isActive: () => Boolean(providerFallbacks.get(id)?.active),
      onUnreachable: (code) => setProviderFallback(id, true, code),
    }
  }
  let lastSystemSignature = null
  let lastSystemProbeResult = null
  let lastSystemCheckAt = 0
  let systemRefreshInFlight = null
  let pollTimer = null
  let activeGlobalNoProxy = []
  let activeCompiledGlobalNoProxy = null
  let activeRoutingPolicy = 'bypass'
  let activeProxyHosts = []
  let activeCompiledProxyHosts = null
  let activeBypassLoopback = true
  let activeBypassLan = true
  let activeLoopbackRules = []
  let activeCompiledLoopbackRules = null
  let activeLanRules = []
  let activeCompiledLanRules = null
  const requestLogBuf = new Array(MAX_REQUEST_LOG_ENTRIES)
  let requestLogHead = 0
  let requestLogSize = 0
  let requestLogSeq = 0
  let nextRequestLogId = 0
  const reqToLogEntry = new WeakMap()
  const classifyCache = new Map()
  const CLASSIFY_CACHE_MAX = 256
  let dcSubscribed = false

  function pushRequestLog(entry) {
    requestLogBuf[requestLogHead] = entry
    requestLogHead = (requestLogHead + 1) % MAX_REQUEST_LOG_ENTRIES
    if (requestLogSize < MAX_REQUEST_LOG_ENTRIES) requestLogSize += 1
  }

  function resetRequestLog() {
    const prevSize = requestLogSize
    requestLogBuf.fill(undefined)
    requestLogHead = 0
    requestLogSize = 0
    return prevSize
  }

  function stripQueryAndHash(rawPath, maxLen = 96) {
    const s = typeof rawPath === 'string' && rawPath ? rawPath : '/'
    let cut = s.length
    const q = s.indexOf('?')
    if (q !== -1 && q < cut) cut = q
    const h = s.indexOf('#')
    if (h !== -1 && h < cut) cut = h
    const clean = s.slice(0, cut) || '/'
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
  }

  function redactAuthorityOnly(rawUrl) {
    const text = String(rawUrl ?? '')
    const schemeIdx = text.indexOf('://')
    const afterScheme = schemeIdx === -1 ? 0 : schemeIdx + 3
    let authorityEnd = text.length
    for (const sep of ['/', '?', '#', '\\']) {
      const idx = text.indexOf(sep, afterScheme)
      if (idx !== -1 && idx < authorityEnd) authorityEnd = idx
    }
    const atIdx = text.lastIndexOf('@', authorityEnd - 1)
    if (atIdx < afterScheme) return text
    return `${text.slice(0, afterScheme)}***@${text.slice(atIdx + 1)}`
  }

  function sanitizeRequestLogTarget(rawOrigin, rawPath) {
    if (
      typeof rawPath === 'string'
      && (rawPath.startsWith('http://') || rawPath.startsWith('https://') || rawPath.startsWith('HTTP://') || rawPath.startsWith('HTTPS://'))
    ) {
      // Redact credentials BEFORE truncating so long user:pass@ cannot leak past maxLen.
      const redacted = redactAuthorityOnly(rawPath)
      const stripped = stripQueryAndHash(redacted, 140)
      const parts = originParts(stripped)
      if (!parts) return null
      return {
        url: stripped,
        host: parts.hostname,
        parts,
      }
    }
    const originStr = typeof rawOrigin === 'string'
      ? rawOrigin
      : (rawOrigin?.origin ?? String(rawOrigin ?? ''))
    if (!originStr) return null
    const parts = originParts(originStr)
    if (!parts) return null
    const safeOrigin = redactAuthorityOnly(originStr).replace(/\/$/, '')
    const cleanPath = stripQueryAndHash(rawPath, 96)
    return {
      url: `${safeOrigin}${cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`}`,
      host: parts.hostname,
      parts,
    }
  }

  /** Fast O(1)/pre-compiled route attribution shared by `diagnoseUrl` and request logging. */
  function classifyRouteParts(parts, cleanProvider = '') {
    const providerEntry = cleanProvider ? providerRoutes.get(cleanProvider) : undefined
    const providerStat = cleanProvider ? status?.providers?.[cleanProvider] : null
    const usingProviderOverride = Boolean(providerEntry && providerStat)

    const configuredRoute = usingProviderOverride
      ? (providerStat.configuredRoute ?? providerStat.route ?? 'direct')
      : (status?.configuredRoute ?? status?.route ?? 'direct')
    const configuredEndpoint = usingProviderOverride
      ? (providerStat.configuredEndpoint ?? providerStat.endpoint ?? null)
      : (status?.configuredEndpoint ?? status?.httpEndpoint ?? status?.httpsEndpoint ?? null)
    const fallbackActive = usingProviderOverride
      ? Boolean(providerStat.fallbackActive)
      : Boolean(status?.fallbackActive)
    const fallbackReason = usingProviderOverride
      ? (providerStat.fallbackReason ?? null)
      : (status?.fallbackReason ?? null)
    const compiledRules = usingProviderOverride
      ? (providerEntry.compiledNoProxy ?? null)
      : activeCompiledGlobalNoProxy

    const portNumber = parts.port == null ? null : Number(parts.port)

    if (configuredRoute === 'direct') {
      const decision = usingProviderOverride
        ? 'provider-direct'
        : (status?.mode === 'system' && status?.code === 'system-unavailable' ? 'system-direct' : 'direct-mode')
      return {
        usingProviderOverride,
        effectiveRoute: 'direct',
        endpoint: null,
        configuredRoute,
        configuredEndpoint,
        decision,
        matchedRule: null,
        fallbackActive: false,
        fallbackReason: null,
      }
    }

    if (activeBypassLoopback) {
      if (activeCompiledLoopbackRules) {
        const hit = matchCompiledNoProxyRule(parts.hostname, portNumber, activeCompiledLoopbackRules)
        if (hit !== null) {
          return {
            usingProviderOverride,
            effectiveRoute: 'direct',
            endpoint: null,
            configuredRoute,
            configuredEndpoint,
            decision: 'bypass-loopback',
            matchedRule: hit,
            fallbackActive: false,
            fallbackReason: null,
          }
        }
      } else if (isLoopbackHostname(parts.hostname)) {
        return {
          usingProviderOverride,
          effectiveRoute: 'direct',
          endpoint: null,
          configuredRoute,
          configuredEndpoint,
          decision: 'bypass-loopback',
          matchedRule: 'loopback (default)',
          fallbackActive: false,
          fallbackReason: null,
        }
      }
    }

    if (activeBypassLan) {
      if (activeCompiledLanRules) {
        const hit = matchCompiledNoProxyRule(parts.hostname, portNumber, activeCompiledLanRules)
        if (hit !== null) {
          return {
            usingProviderOverride,
            effectiveRoute: 'direct',
            endpoint: null,
            configuredRoute,
            configuredEndpoint,
            decision: 'bypass-lan',
            matchedRule: hit,
            fallbackActive: false,
            fallbackReason: null,
          }
        }
      } else if (isLanHostname(parts.hostname)) {
        return {
          usingProviderOverride,
          effectiveRoute: 'direct',
          endpoint: null,
          configuredRoute,
          configuredEndpoint,
          decision: 'bypass-lan',
          matchedRule: 'LAN (default)',
          fallbackActive: false,
          fallbackReason: null,
        }
      }
    }

    if (!usingProviderOverride && activeRoutingPolicy === 'only') {
      const matchedAllow = matchCompiledNoProxyRule(parts.hostname, portNumber, activeCompiledProxyHosts)
      if (matchedAllow === null) {
        return {
          usingProviderOverride,
          effectiveRoute: 'direct',
          endpoint: null,
          configuredRoute,
          configuredEndpoint,
          decision: 'only-direct',
          matchedRule: null,
          fallbackActive: false,
          fallbackReason: null,
        }
      }
      if (fallbackActive) {
        return {
          usingProviderOverride,
          effectiveRoute: 'direct',
          endpoint: null,
          configuredRoute,
          configuredEndpoint,
          decision: 'fallback-direct',
          matchedRule: matchedAllow,
          fallbackActive: true,
          fallbackReason,
        }
      }
      return {
        usingProviderOverride,
        effectiveRoute: configuredRoute,
        endpoint: configuredEndpoint,
        configuredRoute,
        configuredEndpoint,
        decision: 'proxied',
        matchedRule: matchedAllow,
        fallbackActive: false,
        fallbackReason: null,
      }
    }

    if (compiledRules) {
      const matchedNoProxy = matchCompiledNoProxyRule(parts.hostname, portNumber, compiledRules)
      if (matchedNoProxy !== null) {
        return {
          usingProviderOverride,
          effectiveRoute: 'direct',
          endpoint: null,
          configuredRoute,
          configuredEndpoint,
          decision: 'bypass-noproxy',
          matchedRule: matchedNoProxy,
          fallbackActive: false,
          fallbackReason: null,
        }
      }
    }

    if (fallbackActive) {
      return {
        usingProviderOverride,
        effectiveRoute: 'direct',
        endpoint: null,
        configuredRoute,
        configuredEndpoint,
        decision: 'fallback-direct',
        matchedRule: null,
        fallbackActive: true,
        fallbackReason,
      }
    }

    return {
      usingProviderOverride,
      effectiveRoute: configuredRoute,
      endpoint: configuredEndpoint,
      configuredRoute,
      configuredEndpoint,
      decision: 'proxied',
      matchedRule: null,
      fallbackActive: false,
      fallbackReason: null,
    }
  }

  function classifyRoutePartsCached(parts, cleanProvider = '') {
    const key = `${cleanProvider}\0${parts.hostname}\0${parts.port ?? ''}`
    let attr = classifyCache.get(key)
    if (attr === undefined) {
      attr = classifyRouteParts(parts, cleanProvider)
      if (classifyCache.size >= CLASSIFY_CACHE_MAX) {
        const oldest = classifyCache.keys().next().value
        if (oldest !== undefined) classifyCache.delete(oldest)
      }
      classifyCache.set(key, attr)
    }
    return attr
  }

  function onUndiciRequestCreate(message) {
    if (!status) return
    const req = message?.request
    if (!req || req.method === 'CONNECT') return
    const target = sanitizeRequestLogTarget(req.origin, req.path)
    if (!target) return

    const attemptToken = dispatchAttemptStorage.getStore()
    if (attemptToken && attemptToken.failoverCode && attemptToken.entry && !attemptToken.coalesced) {
      attemptToken.coalesced = true
      if (attemptToken.firstReq) reqToLogEntry.delete(attemptToken.firstReq)
      const existing = attemptToken.entry
      existing.route = 'direct'
      existing.endpoint = null
      existing.decision = 'fallback-direct'
      existing.fallbackReason = attemptToken.failoverCode || globalFallbackReason || 'UNREACHABLE'
      existing.error = null
      existing.ok = null
      reqToLogEntry.set(req, existing)
      requestLogSeq += 1
      return
    }

    const scoped = providerStorage.getStore()
    const provId = scoped && typeof scoped === 'object' ? (scoped.id || '') : ''
    const attr = scoped && typeof scoped === 'object' && scoped.forcedRoute
      ? {
          effectiveRoute: scoped.forcedRoute,
          endpoint: scoped.forcedEndpoint ?? null,
          configuredEndpoint: scoped.forcedEndpoint ?? null,
          decision: scoped.forcedDecision ?? (scoped.forcedRoute === 'direct' ? 'direct-mode' : 'proxied'),
          matchedRule: null,
          fallbackReason: null,
        }
      : classifyRoutePartsCached(target.parts, provId)
    const entry = {
      id: ++nextRequestLogId,
      at: Date.now(),
      method: String(req.method || 'GET').toUpperCase(),
      url: target.url,
      host: target.host,
      port: target.parts.port,
      provider: provId || null,
      route: attr.effectiveRoute,
      endpoint: attr.endpoint,
      configuredEndpoint: attr.configuredEndpoint,
      decision: attr.decision,
      matchedRule: attr.matchedRule,
      fallbackReason: attr.fallbackReason,
      status: null,
      ok: null,
      error: null,
      latencyMs: null,
    }
    pushRequestLog(entry)
    reqToLogEntry.set(req, entry)
    if (attemptToken) {
      attemptToken.entry = entry
      attemptToken.firstReq = req
    }
    requestLogSeq += 1
  }

  function onUndiciRequestHeaders(message) {
    const req = message?.request
    if (!req) return
    const entry = reqToLogEntry.get(req)
    if (!entry) return
    const code = Number(message?.response?.statusCode ?? 0) || null
    entry.status = code
    entry.latencyMs = Math.max(0, Date.now() - entry.at)
    entry.ok = code !== null ? (code > 0 && code < 400) : true
    entry.error = code === 407 ? 'HTTP 407' : null
    requestLogSeq += 1
  }

  function onUndiciRequestError(message) {
    const req = message?.request
    if (!req) return
    const entry = reqToLogEntry.get(req)
    if (!entry) return
    const err = message?.error
    const errMsg = String(err?.cause?.message || err?.message || '')
    const tunnelMatch = /Proxy response \((\d{3})\) !== 200/i.exec(errMsg)
      || (/Proxy Authentication Required \(407\)/i.test(errMsg) ? [null, '407'] : null)
    entry.latencyMs = Math.max(0, Date.now() - entry.at)
    entry.ok = false
    if (tunnelMatch && tunnelMatch[1]) {
      entry.status = Number(tunnelMatch[1])
      entry.error = `HTTP ${tunnelMatch[1]}`
    } else {
      const code = extractNetworkErrorCode(err) || err?.name || 'NETWORK_ERROR'
      entry.error = String(code)
    }
    requestLogSeq += 1
  }

  function ensureRequestObserver(enable) {
    if (enable && !dcSubscribed) {
      dc.subscribe('undici:request:create', onUndiciRequestCreate)
      dc.subscribe('undici:request:headers', onUndiciRequestHeaders)
      dc.subscribe('undici:request:error', onUndiciRequestError)
      dcSubscribed = true
    } else if (!enable && dcSubscribed) {
      try { dc.unsubscribe('undici:request:create', onUndiciRequestCreate) } catch {}
      try { dc.unsubscribe('undici:request:headers', onUndiciRequestHeaders) } catch {}
      try { dc.unsubscribe('undici:request:error', onUndiciRequestError) } catch {}
      dcSubscribed = false
    }
  }
  let peekCache = null
  let peekCached = false
  let peekCacheAt = 0
  let peekInFlight = null
  const PEEK_TTL_MS = 15_000
  const HEALTH_CACHE_TTL_MS = 2_000
  const healthCache = new Map()
  const healthInFlight = new Map()
  let lastGlobalHealth = null
  const EXIT_PROBE_CACHE_TTL_MS = 5_000
  const EXIT_HEDGE_DELAY_MS = 450
  const exitProbeCache = new Map()
  const exitProbeInFlight = new Map()
  const exitProbeWinners = new Map()
  const RECOVERY_POLL_MS = 3_000
  const MAX_RECOVERY_ATTEMPTS = 60
  let globalProbeDegraded = null
  let recoveryTimer = null
  let recoveryInFlight = false
  let recoveryAttempts = 0

  function stopRecovery() {
    if (recoveryTimer) {
      clearInterval(recoveryTimer)
      recoveryTimer = null
    }
    recoveryInFlight = false
    recoveryAttempts = 0
  }

  function clearDegraded() {
    globalProbeDegraded = null
    stopRecovery()
  }

  function scheduleRecovery() {
    if (!engineActive || options.enableAutoRecovery === false) return
    if (recoveryTimer || !status || status.route === 'direct') return
    recoveryAttempts = 0
    recoveryTimer = setInterval(() => {
      if (!engineActive || !globalProbeDegraded || !status || status.route === 'direct') {
        stopRecovery()
        return
      }
      if (recoveryInFlight) return
      recoveryAttempts += 1
      if (recoveryAttempts > MAX_RECOVERY_ATTEMPTS) {
        stopRecovery()
        return
      }
      recoveryInFlight = true
      const startEpoch = engineEpoch
      void testConnection({ url: DEFAULT_TEST_URL, timeoutMs: 2_500, _recovery: true, _forceProxy: true })
        .catch(() => null)
        .finally(() => {
          if (engineEpoch === startEpoch) recoveryInFlight = false
        })
    }, RECOVERY_POLL_MS)
    recoveryTimer.unref?.()
  }

  function log(level, message) {
    logger?.[level]?.(message)
  }

  function stopPolling() {
    if (!pollTimer) return
    clearInterval(pollTimer)
    pollTimer = null
  }

  function ensurePolling(active) {
    if (!active || !(pollIntervalMs > 0)) {
      stopPolling()
      return
    }
    if (pollTimer) return
    pollTimer = setInterval(() => {
      if (hasCustomDetect) {
        try {
          refreshSystemProxy()
        } catch {
          // Never let a background poll throw uncaught errors.
        }
        return
      }
      void refreshSystemProxyAsync(0).catch(() => {})
    }, pollIntervalMs)
    pollTimer.unref?.()
  }

  function publish(effective, code, detected, providerStatuses, combinedSystemNoProxy) {
    classifyCache.clear()
    lastPublishArgs = { effective, code, detected, providerStatuses, combinedSystemNoProxy }
    const manual = effective.mode === 'manual'
    const configuredRouted = code === 'applied'
    const fallbackActive = Boolean(configuredRouted && globalFallbackActive)
    const routed = configuredRouted && !fallbackActive
    const http = manual ? effective.proxy : detected?.httpProxy ?? detected?.httpsProxy ?? detected?.socksProxy
    const https = manual ? effective.proxy : detected?.httpsProxy ?? detected?.httpProxy ?? detected?.socksProxy
    const socks = manual
      ? configuredRouted && normalizeProxyUrl(effective.proxy).protocol === 'socks5'
      : !detected?.httpProxy && !detected?.httpsProxy
    const configuredRoute = configuredRouted ? (socks ? 'socks5' : 'http(s)') : 'direct'
    const configuredEndpoint = configuredRouted && (http || https) ? redactProxyUrl(http || https) : null
    const hasCustomLoopback = effective.loopbackRules.length > 0
    const hasCustomLan = effective.lanRules.length > 0
    const systemNoProxy = !manual && configuredRouted
      ? filterSystemNoProxy(detected?.noProxy, effective.bypassLoopback, effective.bypassLan, hasCustomLoopback, hasCustomLan)
      : []
    const activeNoProxy = manual
      ? effective.noProxy
      : (combinedSystemNoProxy ?? mergeNoProxyRules(systemNoProxy, effective.noProxy))
    const activeLoopbackList = effective.bypassLoopback && hasCustomLoopback ? effective.loopbackRules : []
    const activeLanList = effective.bypassLan && hasCustomLan ? effective.lanRules : []
    const decoratedProviders = {}
    for (const [id, st] of Object.entries(providerStatuses ?? {})) {
      const fb = st?.code === 'applied' ? providerFallbacks.get(id) : null
      const provFallbackActive = Boolean(fb?.active)
      decoratedProviders[id] = Object.freeze({
        ...st,
        route: provFallbackActive ? 'direct' : st.route,
        configuredRoute: st.route,
        configuredEndpoint: st.endpoint ?? null,
        fallbackActive: provFallbackActive,
        fallbackReason: provFallbackActive ? (fb.reason ?? null) : null,
      })
    }
    status = Object.freeze({
      ok: true,
      mode: effective.mode,
      code,
      route: routed ? configuredRoute : 'direct',
      configuredRoute,
      source: manual ? 'manual' : configuredRouted ? detected?.source ?? 'none' : 'none',
      httpEndpoint: routed && http ? redactProxyUrl(http) : null,
      httpsEndpoint: routed && https ? redactProxyUrl(https) : null,
      configuredEndpoint,
      fallbackDirect: effective.fallbackDirect,
      fallbackActive,
      fallbackReason: fallbackActive ? globalFallbackReason : null,
      noProxyCount: activeNoProxy.length,
      noProxy: Object.freeze([...activeNoProxy]),
      routingPolicy: effective.routingPolicy,
      proxyHostsCount: effective.proxyHosts.length,
      proxyHosts: Object.freeze([...effective.proxyHosts]),
      systemNoProxy: Object.freeze([...systemNoProxy]),
      activeLoopbackRules: Object.freeze([...activeLoopbackList]),
      activeLanRules: Object.freeze([...activeLanList]),
      bypassLoopback: effective.bypassLoopback,
      bypassLan: effective.bypassLan,
      customLoopbackCount: effective.loopbackRules.length,
      customLanCount: effective.lanRules.length,
      exportedEnv: Boolean(effective.exportEnv && effective.routingPolicy !== 'only' && routed && (manual || detected)),
      pac: Boolean(detected?.pac),
      providers: Object.freeze(decoratedProviders),
      generation: ++generation,
      appliedAt: new Date().toISOString(),
    })
  }

  function retireProviders(routes, skipIds = null) {
    for (const [id, entry] of routes.entries()) {
      if (skipIds?.has(id)) continue
      if (entry?.ownDispatcher === false) continue
      retire(entry.dispatcher, RETIRE_PROVIDER_DESTROY_MS)
    }
  }

  function teardown() {
    stopPolling()
    if (installedScoped || installedGlobal) {
      const retiredGlobal = installedGlobal
      installedGlobal = null
      installedGlobalKey = 'direct'
      installedGlobalTransportKey = 'direct'
      installedScoped = null
      if (baseline !== undefined) setGlobalDispatcher(baseline)
      retire(retiredGlobal, RETIRE_DESTROY_MS)
    }
    if (providerRoutes.size > 0) {
      const retiredProviders = providerRoutes
      providerRoutes = new Map()
      retireProviders(retiredProviders)
    }
    if (sharedDirectAgent) {
      const retiredDirect = sharedDirectAgent
      sharedDirectAgent = null
      retire(retiredDirect, RETIRE_DESTROY_MS)
    }
  }

  function transportKeySystem(detected) {
    return JSON.stringify([
      'system',
      detected?.httpProxy ?? null,
      detected?.httpsProxy ?? null,
      detected?.socksProxy ?? null,
    ])
  }

  function transportKeyManual(proxy) {
    return `manual|${proxy}`
  }

  function routeKeySystem(merged, bypassLoopback, bypassLan, loopbackRules, lanRules, routingPolicy = 'bypass', proxyHosts = []) {
    return JSON.stringify([
      'system',
      merged.httpProxy ?? null,
      merged.httpsProxy ?? null,
      merged.socksProxy ?? null,
      merged.noProxy ?? [],
      bypassLoopback,
      bypassLan,
      loopbackRules,
      lanRules,
      routingPolicy,
      routingPolicy === 'only' ? proxyHosts : [],
    ])
  }

  function routeKeyManual(proxy, noProxy, bypassLoopback, bypassLan, loopbackRules, lanRules, routingPolicy = 'bypass', proxyHosts = []) {
    return JSON.stringify([
      'manual',
      proxy,
      noProxy,
      bypassLoopback,
      bypassLan,
      loopbackRules,
      lanRules,
      routingPolicy,
      routingPolicy === 'only' ? proxyHosts : [],
    ])
  }

  function buildProviderRoutes(providers, userNoProxy, bypassLoopback, bypassLan, loopbackRules, lanRules, getSystemProxy, prevRoutes) {
    const nextRoutes = new Map()
    const reusedIds = new Set()
    const statuses = {}
    let changed = false

    for (const [id, cfg] of Object.entries(providers)) {
      if (cfg.mode === 'inherit') continue
      const prev = prevRoutes.get(id)
      if (cfg.mode === 'direct') {
        const key = 'direct'
        if (prev && prev.key === key) {
          nextRoutes.set(id, prev)
          reusedIds.add(id)
        } else {
          nextRoutes.set(id, { dispatcher: getSharedDirectAgent(), noProxy: [], key, ownDispatcher: false })
          changed = true
          log('info', `dsh-proxy: provider "${id}" → direct`)
        }
        statuses[id] = Object.freeze({
          mode: 'direct',
          code: 'direct',
          route: 'direct',
          source: 'provider',
          endpoint: null,
        })
        continue
      }
      if (cfg.mode === 'system') {
        const sys = getSystemProxy()
        if (sys.error) {
          statuses[id] = Object.freeze({
            mode: 'system',
            code: 'system-detection-error',
            route: 'inherit',
            source: 'none',
            endpoint: null,
          })
          log('error', `dsh-proxy: provider "${id}" cannot read system proxy, falling back to global — ${sys.error.message}`)
          continue
        }
        const detected = sys.detected
        if (!detected || (!detected.httpProxy && !detected.httpsProxy && !detected.socksProxy)) {
          const code = detected?.pac ? 'system-pac-only' : 'system-unavailable'
          statuses[id] = Object.freeze({
            mode: 'system',
            code,
            route: 'inherit',
            source: 'none',
            endpoint: null,
          })
          log('info', `dsh-proxy: provider "${id}" has no usable system proxy (${code}), falling back to global`)
          continue
        }
        try {
          const filteredSysNoProxy = filterSystemNoProxy(
            detected.noProxy,
            bypassLoopback,
            bypassLan,
            loopbackRules.length > 0,
            lanRules.length > 0,
          )
          const merged = { ...detected, noProxy: mergeNoProxyRules(filteredSysNoProxy, userNoProxy) }
          const key = routeKeySystem(merged, bypassLoopback, bypassLan, loopbackRules, lanRules)
          const transportKey = transportKeySystem(merged)
          const url = detected.httpProxy ?? detected.httpsProxy ?? detected.socksProxy
          const socks = !detected.httpProxy && !detected.httpsProxy
          if (prev && prev.key === key) {
            nextRoutes.set(id, prev)
            reusedIds.add(id)
          } else if (prev && prev.transportKey === transportKey && prev.dispatcher instanceof RoutingDispatcher) {
            prev.dispatcher.updateRules(merged.noProxy, bypassLoopback, bypassLan, loopbackRules, lanRules, 'bypass', [])
            nextRoutes.set(id, {
              ...prev,
              noProxy: merged.noProxy,
              compiledNoProxy: compileNoProxyRules(merged.noProxy),
              key,
            })
            reusedIds.add(id)
            changed = true
          } else {
            const dispatcher = buildSystemDispatcher(
              merged,
              bypassLoopback,
              bypassLan,
              loopbackRules,
              lanRules,
              getSharedDirectAgent(),
              makeProviderFallbackController(id),
            )
            nextRoutes.set(id, {
              dispatcher,
              noProxy: merged.noProxy,
              compiledNoProxy: compileNoProxyRules(merged.noProxy),
              key,
              transportKey,
              ownDispatcher: true,
            })
            changed = true
            log('info', `dsh-proxy: provider "${id}" → system ${detected.source} (${describe(merged)})`)
          }
          statuses[id] = Object.freeze({
            mode: 'system',
            code: 'applied',
            route: socks ? 'socks5' : 'http(s)',
            source: detected.source ?? 'none',
            endpoint: url ? redactProxyUrl(url) : null,
          })
        } catch (error) {
          statuses[id] = Object.freeze({
            mode: 'system',
            code: 'system-apply-error',
            route: 'inherit',
            source: 'none',
            endpoint: null,
          })
          log('error', `dsh-proxy: provider "${id}" cannot apply system proxy, falling back to global — ${error.message}`)
        }
        continue
      }
      if (cfg.mode === 'manual') {
        if (!cfg.proxy) {
          statuses[id] = Object.freeze({
            mode: 'manual',
            code: 'manual-missing',
            route: 'inherit',
            source: 'manual',
            endpoint: null,
          })
          log('error', `dsh-proxy: provider "${id}" manual mode without a proxy URL, falling back to global`)
          continue
        }
        try {
          const { url: normalized, protocol } = normalizeProxyUrl(cfg.proxy)
          const key = routeKeyManual(normalized, [], bypassLoopback, bypassLan, loopbackRules, lanRules)
          const transportKey = transportKeyManual(normalized)
          if (prev && prev.key === key) {
            nextRoutes.set(id, prev)
            reusedIds.add(id)
          } else if (prev && prev.transportKey === transportKey && prev.dispatcher instanceof RoutingDispatcher) {
            prev.dispatcher.updateRules([], bypassLoopback, bypassLan, loopbackRules, lanRules, 'bypass', [])
            nextRoutes.set(id, { ...prev, key })
            reusedIds.add(id)
            changed = true
          } else {
            const dispatcher = buildDispatcher({
              proxy: normalized,
              noProxy: [],
              bypassLoopback,
              bypassLan,
              loopbackRules,
              lanRules,
            }, getSharedDirectAgent(), makeProviderFallbackController(id))
            nextRoutes.set(id, { dispatcher, noProxy: [], key, transportKey, ownDispatcher: true })
            changed = true
            log('info', `dsh-proxy: provider "${id}" → ${redactProxyUrl(normalized)}`)
          }
          statuses[id] = Object.freeze({
            mode: 'manual',
            code: 'applied',
            route: protocol === 'socks5' ? 'socks5' : 'http(s)',
            source: 'manual',
            endpoint: redactProxyUrl(normalized),
          })
        } catch (error) {
          statuses[id] = Object.freeze({
            mode: 'manual',
            code: 'manual-apply-error',
            route: 'inherit',
            source: 'manual',
            endpoint: null,
          })
          log('error', `dsh-proxy: provider "${id}" invalid proxy, falling back to global — ${error.message}`)
        }
      }
    }

    if (prevRoutes.size !== reusedIds.size) changed = true
    return { nextRoutes, reusedIds, statuses, changed }
  }

  function probeSystemProxy() {
    try {
      return { detected: detectSystem({ env: env.getProbeEnv() }), error: null }
    } catch (error) {
      return { detected: null, error }
    }
  }

  async function probeSystemProxyAsync() {
    if (hasCustomDetect) return probeSystemProxy()
    try {
      return { detected: await detectSystemProxyAsync({ env: env.getProbeEnv() }), error: null }
    } catch (error) {
      return { detected: null, error }
    }
  }

  function apply(section, precomputedSystem = null) {
    engineActive = true
    engineEpoch += 1
    const effective = {
      mode: PROXY_MODES.includes(section?.mode) ? section.mode : 'direct',
      proxy: String(section?.proxy ?? '').trim(),
      noProxy: mergeNoProxyRules(section?.noProxy),
      routingPolicy: ROUTING_POLICIES.includes(section?.routingPolicy) ? section.routingPolicy : 'bypass',
      proxyHosts: mergeNoProxyRules(section?.proxyHosts),
      exportEnv: section?.exportEnv !== false,
      fallbackDirect: section?.fallbackDirect !== false,
      bypassLoopback: section?.bypassLoopback !== false,
      loopbackRules: mergeNoProxyRules(section?.loopbackRules),
      bypassLan: section?.bypassLan !== false,
      lanRules: mergeNoProxyRules(section?.lanRules),
      detectExitIp: section?.detectExitIp !== false,
      exitProbes: normalizeExitProbes(section?.exitProbes),
      providers: normalizeProviders(section?.providers),
    }
    const hadPriorSection = lastSection !== null
    const prevFallbackDirect = activeFallbackDirect
    lastSection = effective
    activeFallbackDirect = effective.fallbackDirect
    const fallbackToggledOn = hadPriorSection && !prevFallbackDirect && effective.fallbackDirect
    const fallbackToggledOff = hadPriorSection && prevFallbackDirect && !effective.fallbackDirect
    if (baseline === undefined) {
      baseline = getGlobalDispatcher()
      lastBaseline = baseline
    }

    const prevGlobal = installedGlobal
    const prevGlobalKey = installedGlobalKey
    const prevGlobalTransportKey = installedGlobalTransportKey
    const prevScoped = installedScoped
    const prevProviders = providerRoutes

    const wasNeedsSystem = lastNeedsSystem
    const needsSystem = effective.mode === 'system'
      || Object.values(effective.providers).some((entry) => entry.mode === 'system')
    lastNeedsSystem = needsSystem

    let cachedSystem = precomputedSystem
    let reusedCachedSystem = false
    if (
      !cachedSystem
      && needsSystem
      && wasNeedsSystem
      && !hasCustomDetect
      && lastSystemProbeResult
      && (Date.now() - lastSystemCheckAt) < SYSTEM_POLL_INTERVAL_MS
    ) {
      cachedSystem = lastSystemProbeResult
      reusedCachedSystem = true
    }
    const getSystemProxy = () => {
      if (cachedSystem) return cachedSystem
      cachedSystem = probeSystemProxy()
      return cachedSystem
    }

    let nextGlobal = null
    let nextGlobalKey = 'direct'
    let nextGlobalTransportKey = 'direct'
    let globalCode = 'direct'
    let globalDetected = null
    let combinedSystemNoProxy = null
    let envSpec = null
    let nextConfiguredGlobalSpec = null

    if (effective.mode === 'direct') {
      globalCode = 'direct'
      if (prevGlobalKey !== 'direct' || !status) log('info', 'dsh-proxy: direct')
    } else if (effective.mode === 'system') {
      const sys = getSystemProxy()
      if (sys.error) {
        globalCode = 'system-detection-error'
        log('error', `dsh-proxy: cannot read the system proxy, staying direct — ${sys.error.message}`)
      } else {
        globalDetected = sys.detected
        if (!globalDetected || (!globalDetected.httpProxy && !globalDetected.httpsProxy && !globalDetected.socksProxy)) {
          globalCode = globalDetected?.pac ? 'system-pac-only' : 'system-unavailable'
          log('info', globalDetected?.pac
            ? 'dsh-proxy: the system proxy is a PAC script, which cannot be followed — staying direct'
            : 'dsh-proxy: no usable system proxy — staying direct')
        } else {
          try {
            const filteredSysNoProxy = filterSystemNoProxy(
              globalDetected.noProxy,
              effective.bypassLoopback,
              effective.bypassLan,
              effective.loopbackRules.length > 0,
              effective.lanRules.length > 0,
            )
            combinedSystemNoProxy = mergeNoProxyRules(filteredSysNoProxy, effective.noProxy)
            const merged = { ...globalDetected, noProxy: combinedSystemNoProxy }
            nextGlobalKey = routeKeySystem(
              merged,
              effective.bypassLoopback,
              effective.bypassLan,
              effective.loopbackRules,
              effective.lanRules,
              effective.routingPolicy,
              effective.proxyHosts,
            )
            nextGlobalTransportKey = transportKeySystem(merged)
            if (prevGlobal && prevGlobalKey === nextGlobalKey) {
              nextGlobal = prevGlobal
            } else if (prevGlobal instanceof RoutingDispatcher && prevGlobalTransportKey === nextGlobalTransportKey) {
              prevGlobal.updateRules(
                combinedSystemNoProxy,
                effective.bypassLoopback,
                effective.bypassLan,
                effective.loopbackRules,
                effective.lanRules,
                effective.routingPolicy,
                effective.proxyHosts,
              )
              nextGlobal = prevGlobal
            } else {
              nextGlobal = buildSystemDispatcher(
                merged,
                effective.bypassLoopback,
                effective.bypassLan,
                effective.loopbackRules,
                effective.lanRules,
                getSharedDirectAgent(),
                globalFallbackController,
                effective.routingPolicy,
                effective.proxyHosts,
              )
              log('info', `dsh-proxy: following the ${globalDetected.source} proxy (${describe(merged)})`)
            }
            globalCode = 'applied'
            const isSocksOnly = !globalDetected.httpProxy && !globalDetected.httpsProxy
            const rawPrimary = globalDetected.httpProxy ?? globalDetected.httpsProxy ?? globalDetected.socksProxy
            const isAllowlistOnly = effective.routingPolicy === 'only'
            if (effective.exportEnv && !isAllowlistOnly) {
              envSpec = {
                proxy: rawPrimary,
                httpProxy: globalDetected.httpProxy ?? globalDetected.httpsProxy ?? rawPrimary,
                httpsProxy: globalDetected.httpsProxy ?? globalDetected.httpProxy ?? rawPrimary,
                noProxy: combinedSystemNoProxy,
                bypassLoopback: effective.bypassLoopback,
                loopbackRules: effective.loopbackRules,
                bypassLan: effective.bypassLan,
                lanRules: effective.lanRules,
              }
            }
            const globalEndpoints = [...new Set([
              globalDetected.httpProxy ? redactProxyUrl(globalDetected.httpProxy) : null,
              globalDetected.httpsProxy ? redactProxyUrl(globalDetected.httpsProxy) : null,
              isSocksOnly && globalDetected.socksProxy ? redactProxyUrl(globalDetected.socksProxy) : null,
            ].filter(Boolean))]
            nextConfiguredGlobalSpec = {
              route: isSocksOnly ? 'socks5' : 'http(s)',
              endpoint: rawPrimary ? redactProxyUrl(rawPrimary) : null,
              endpoints: globalEndpoints,
              envSpec,
              harnessSpec: isAllowlistOnly
                ? { kind: 'direct' }
                : isSocksOnly
                  ? { kind: 'socks5' }
                  : {
                      kind: 'http',
                      httpProxy: globalDetected.httpProxy ?? globalDetected.httpsProxy,
                      httpsProxy: globalDetected.httpsProxy ?? globalDetected.httpProxy,
                      noProxy: combinedSystemNoProxy,
                      bypassLoopback: effective.bypassLoopback,
                      loopbackRules: effective.loopbackRules,
                      bypassLan: effective.bypassLan,
                      lanRules: effective.lanRules,
                    },
            }
          } catch (error) {
            globalCode = 'system-apply-error'
            nextGlobalKey = 'direct'
            log('error', `dsh-proxy: cannot follow the system proxy, staying direct — ${error.message}`)
          }
        }
      }
    } else if (!effective.proxy) {
      globalCode = 'manual-missing'
      log('error', 'dsh-proxy: manual mode without a proxy URL — staying direct')
    } else {
      try {
        const { url: normalized, protocol } = normalizeProxyUrl(effective.proxy)
        effective.proxy = normalized
        nextGlobalKey = routeKeyManual(
          normalized,
          effective.noProxy,
          effective.bypassLoopback,
          effective.bypassLan,
          effective.loopbackRules,
          effective.lanRules,
          effective.routingPolicy,
          effective.proxyHosts,
        )
        nextGlobalTransportKey = transportKeyManual(normalized)
        if (prevGlobal && prevGlobalKey === nextGlobalKey) {
          nextGlobal = prevGlobal
        } else if (prevGlobal instanceof RoutingDispatcher && prevGlobalTransportKey === nextGlobalTransportKey) {
          prevGlobal.updateRules(
            effective.noProxy,
            effective.bypassLoopback,
            effective.bypassLan,
            effective.loopbackRules,
            effective.lanRules,
            effective.routingPolicy,
            effective.proxyHosts,
          )
          nextGlobal = prevGlobal
        } else {
          nextGlobal = buildDispatcher(effective, getSharedDirectAgent(), globalFallbackController)
          const rules = effective.routingPolicy === 'only'
            ? `, only ${effective.proxyHosts.length} host rule(s)`
            : (effective.noProxy.length ? `, noProxy ${effective.noProxy.length} rule(s)` : '')
          log('info', `dsh-proxy: routing global fetch via ${redactProxyUrl(normalized)}${rules}`)
        }
        globalCode = 'applied'
        const isAllowlistOnly = effective.routingPolicy === 'only'
        if (effective.exportEnv && !isAllowlistOnly) envSpec = effective
        const isSocks = protocol === 'socks5'
        const redactedManual = redactProxyUrl(normalized)
        nextConfiguredGlobalSpec = {
          route: isSocks ? 'socks5' : 'http(s)',
          endpoint: redactedManual,
          endpoints: [redactedManual],
          envSpec,
          harnessSpec: isAllowlistOnly
            ? { kind: 'direct' }
            : isSocks
              ? { kind: 'socks5' }
              : {
                  kind: 'http',
                  httpProxy: normalized,
                  httpsProxy: normalized,
                  noProxy: effective.noProxy,
                  bypassLoopback: effective.bypassLoopback,
                  loopbackRules: effective.loopbackRules,
                  bypassLan: effective.bypassLan,
                  lanRules: effective.lanRules,
                },
        }
      } catch (error) {
        globalCode = 'manual-apply-error'
        nextGlobalKey = 'direct'
        log('error', `dsh-proxy: invalid configuration, staying direct — ${error.message}`)
      }
    }

    const { nextRoutes, reusedIds, statuses, changed: providersChanged } = buildProviderRoutes(
      effective.providers,
      effective.noProxy,
      effective.bypassLoopback,
      effective.bypassLan,
      effective.loopbackRules,
      effective.lanRules,
      getSystemProxy,
      prevProviders,
    )

    const transportChanged = nextGlobal !== prevGlobal || nextGlobalTransportKey !== prevGlobalTransportKey
    const globalChanged = transportChanged || nextGlobalKey !== prevGlobalKey
    const nextExitProbesKey = effective.exitProbes.join('|')
    const exitProbesChanged = nextExitProbesKey !== lastExitProbesKey
    lastExitProbesKey = nextExitProbesKey

    configuredGlobalSpec = nextConfiguredGlobalSpec
    if (transportChanged || !effective.fallbackDirect || globalCode !== 'applied') {
      globalFallbackActive = false
      globalFallbackReason = null
    } else if (fallbackToggledOn && lastGlobalHealth && lastGlobalHealth.reachable === false) {
      globalFallbackActive = true
      globalFallbackReason = lastGlobalHealth.code || 'UNREACHABLE'
    }
    if (!effective.fallbackDirect) {
      providerFallbacks.clear()
    } else {
      for (const id of [...providerFallbacks.keys()]) {
        if (!reusedIds.has(id) || !nextRoutes.has(id)) {
          providerFallbacks.delete(id)
        }
      }
      if (fallbackToggledOn) {
        const nowTs = Date.now()
        for (const [id, st] of Object.entries(statuses)) {
          if (st?.code === 'applied' && st.endpoint && !providerFallbacks.has(id)) {
            const cachedHealth = healthCache.get(st.endpoint)
            if (cachedHealth && nowTs - cachedHealth.at < HEALTH_CACHE_TTL_MS && cachedHealth.result?.reachable === false) {
              providerFallbacks.set(id, { active: true, reason: cachedHealth.result.code || 'UNREACHABLE' })
            }
          }
        }
      }
    }

    if (needsSystem) {
      const sysSnap = getSystemProxy()
      lastSystemProbeResult = sysSnap
      lastSystemSignature = systemProxySignature(sysSnap)
      if (!reusedCachedSystem) lastSystemCheckAt = Date.now()
    } else {
      lastSystemSignature = null
    }
    ensurePolling(needsSystem)
    if (reusedCachedSystem && Date.now() - lastSystemCheckAt >= 1_000) {
      void refreshSystemProxyAsync(1_000).catch(() => {})
    }

    providerRoutes = nextRoutes
    installedGlobal = nextGlobal
    installedGlobalKey = nextGlobalKey
    installedGlobalTransportKey = nextGlobalTransportKey
    classifyCache.clear()
    activeBypassLoopback = effective.bypassLoopback
    activeBypassLan = effective.bypassLan
    activeLoopbackRules = effective.loopbackRules
    activeCompiledLoopbackRules = compileNoProxyRules(effective.loopbackRules)
    activeLanRules = effective.lanRules
    activeCompiledLanRules = compileNoProxyRules(effective.lanRules)
    activeGlobalNoProxy = effective.mode === 'system'
      ? (combinedSystemNoProxy ?? effective.noProxy)
      : effective.noProxy
    activeCompiledGlobalNoProxy = compileNoProxyRules(activeGlobalNoProxy)
    activeRoutingPolicy = effective.routingPolicy
    activeProxyHosts = effective.proxyHosts
    activeCompiledProxyHosts = compileNoProxyRules(effective.proxyHosts)

    if (nextGlobal || nextRoutes.size > 0) {
      if (prevScoped) {
        prevScoped.setFallback(nextGlobal ?? baseline)
        installedScoped = prevScoped
      } else {
        installedScoped = new ScopedDispatcher(providerStorage, nextGlobal ?? baseline)
        setGlobalDispatcher(installedScoped)
      }
    } else {
      installedScoped = null
      if (prevScoped) setGlobalDispatcher(baseline)
    }

    activeEnvSpec = configuredGlobalSpec && !globalFallbackActive ? configuredGlobalSpec.envSpec : null
    reassertEnv()
    syncHarnessProxy(
      configuredGlobalSpec && !globalFallbackActive
        ? configuredGlobalSpec.harnessSpec
        : { kind: 'direct' },
    )

    if (prevGlobal && prevGlobal !== nextGlobal) {
      retire(prevGlobal, RETIRE_DESTROY_MS)
    }
    retireProviders(prevProviders, reusedIds)

    if (globalChanged || providersChanged || exitProbesChanged || fallbackToggledOn || fallbackToggledOff) {
      exitProbeCache.clear()
      if (exitProbesChanged) exitProbeWinners.clear()
    }
    if (transportChanged || providersChanged) {
      healthCache.clear()
    }
    if (transportChanged) {
      lastGlobalHealth = null
      clearDegraded()
    }

    if (needsSystem) {
      const d = getSystemProxy()?.detected
      const u = d?.httpProxy ?? d?.httpsProxy ?? d?.socksProxy ?? null
      peekCache = u ? { endpoint: redactProxyUrl(u), source: d.source ?? 'none' } : null
      peekCached = true
      peekCacheAt = lastSystemCheckAt
    }

    ensureRequestObserver(true)
    publish(effective, globalCode, globalDetected, statuses, combinedSystemNoProxy)
    syncLivenessWatcher(
      Boolean((transportChanged || providersChanged || fallbackToggledOn || fallbackToggledOff) && options.immediateHealthCheck !== false),
    )
  }

  /**
   * Lightweight, short-cached peek at the current OS/environment proxy so the
   * settings UI can offer a one-click "Use system proxy" button even when the
   * global mode is `direct` or `manual`.
   */
  function peekSystemProxy(force = false) {
    const now = Date.now()
    if (lastNeedsSystem && peekCached && now - lastSystemCheckAt < 1_500) {
      return peekCache
    }
    if (!force && lastNeedsSystem && status && status.mode === 'system') {
      const ep = status.configuredEndpoint ?? status.httpEndpoint ?? status.httpsEndpoint ?? null
      return ep ? { endpoint: ep, source: status.source ?? 'none' } : null
    }
    if (!force && peekCached && now - peekCacheAt < PEEK_TTL_MS) return peekCache
    const sys = probeSystemProxy()
    const d = sys.detected
    const url = d?.httpProxy ?? d?.httpsProxy ?? d?.socksProxy ?? null
    peekCache = url ? { endpoint: redactProxyUrl(url), source: d.source ?? 'none' } : null
    peekCached = true
    peekCacheAt = now
    return peekCache
  }

  /** Non-blocking counterpart to {@link peekSystemProxy} for HTTP routes (coalesces concurrent peeks & avoids duplicate reg.exe after refresh). */
  async function peekSystemProxyAsync(force = false) {
    const now = Date.now()
    if (lastNeedsSystem && peekCached && now - lastSystemCheckAt < 1_500) {
      return peekCache
    }
    if (!force && lastNeedsSystem && status && status.mode === 'system') {
      const ep = status.configuredEndpoint ?? status.httpEndpoint ?? status.httpsEndpoint ?? null
      return ep ? { endpoint: ep, source: status.source ?? 'none' } : null
    }
    if (!force && peekCached && now - peekCacheAt < PEEK_TTL_MS) return peekCache
    if (peekInFlight) return peekInFlight
    const startEpoch = engineEpoch
    const run = probeSystemProxyAsync()
      .then((sys) => {
        const d = sys.detected
        const url = d?.httpProxy ?? d?.httpsProxy ?? d?.socksProxy ?? null
        const res = url ? { endpoint: redactProxyUrl(url), source: d.source ?? 'none' } : null
        if (engineActive && engineEpoch === startEpoch) {
          peekCache = res
          peekCached = true
          peekCacheAt = Date.now()
        }
        return res
      })
      .finally(() => {
        if (peekInFlight === run) peekInFlight = null
      })
    peekInFlight = run
    return run
  }

  /**
   * Re-read the OS/environment system proxy when system mode is active and
   * re-apply routing only if the detected settings changed.
   */
  function refreshSystemProxy() {
    peekCache = null
    peekCached = false
    peekCacheAt = 0
    if (!lastSection || !lastNeedsSystem) return { changed: false, status: getStatus() }
    const nextSys = probeSystemProxy()
    lastSystemProbeResult = nextSys
    lastSystemCheckAt = Date.now()
    const d = nextSys.detected
    const u = d?.httpProxy ?? d?.httpsProxy ?? d?.socksProxy ?? null
    peekCache = u ? { endpoint: redactProxyUrl(u), source: d.source ?? 'none' } : null
    peekCached = true
    peekCacheAt = lastSystemCheckAt
    const nextSig = systemProxySignature(nextSys)
    if (nextSig === lastSystemSignature) return { changed: false, status: getStatus() }
    log('info', 'dsh-proxy: detected system proxy change, re-applying route')
    apply(lastSection, nextSys)
    return { changed: true, status: getStatus() }
  }

  /**
   * Non-blocking system proxy re-check with optional throttle (`minIntervalMs`)
   * and in-flight coalescing so status polling reacts within ~1-2s without
   * blocking the event loop or spawning duplicate `reg query` calls.
   */
  async function refreshSystemProxyAsync(minIntervalMs = 0) {
    if (minIntervalMs <= 0) {
      peekCache = null
      peekCached = false
      peekCacheAt = 0
    }
    if (!lastSection || !lastNeedsSystem) return { changed: false, status: getStatus() }
    if (minIntervalMs > 0 && Date.now() - lastSystemCheckAt < minIntervalMs) {
      return { changed: false, status: getStatus() }
    }
    if (systemRefreshInFlight) return systemRefreshInFlight
    const sectionSnapshot = lastSection
    const startEpoch = engineEpoch
    const run = (async () => {
      const nextSys = await probeSystemProxyAsync()
      if (!engineActive || engineEpoch !== startEpoch || lastSection !== sectionSnapshot || !lastNeedsSystem) {
        return { changed: false, status: getStatus() }
      }
      lastSystemProbeResult = nextSys
      lastSystemCheckAt = Date.now()
      const d = nextSys.detected
      const u = d?.httpProxy ?? d?.httpsProxy ?? d?.socksProxy ?? null
      peekCache = u ? { endpoint: redactProxyUrl(u), source: d.source ?? 'none' } : null
      peekCached = true
      peekCacheAt = lastSystemCheckAt
      const nextSig = systemProxySignature(nextSys)
      if (nextSig === lastSystemSignature) return { changed: false, status: getStatus() }
      log('info', 'dsh-proxy: detected system proxy change, re-applying route')
      apply(lastSection, nextSys)
      return { changed: true, status: getStatus() }
    })().finally(() => {
      if (systemRefreshInFlight === run) systemRefreshInFlight = null
    })
    systemRefreshInFlight = run
    return run
  }

  /**
   * Deduplicated fast TCP reachability check across the active global proxy
   * endpoint and any active per-provider proxy endpoints (cached ~2s, with
   * in-flight coalescing per endpoint).
   */
  async function checkRoutesHealth(force = false, maxAgeMs = HEALTH_CACHE_TTL_MS) {
    if (!engineActive || !status) return { proxyReachable: null, proxyReachableError: null, providers: {} }
    const startEpoch = engineEpoch
    const now = Date.now()
    const effectiveTtl = Number(maxAgeMs) > 0 ? Number(maxAgeMs) : HEALTH_CACHE_TTL_MS
    const endpointsToCheck = new Set()
    const globalEps = configuredGlobalSpec?.endpoints?.length
      ? configuredGlobalSpec.endpoints
      : (configuredGlobalSpec?.endpoint
          ? [configuredGlobalSpec.endpoint]
          : (status.route !== 'direct' ? [status.httpEndpoint ?? status.httpsEndpoint].filter(Boolean) : []))
    const globalEp = globalEps[0] ?? null
    for (const ep of globalEps) endpointsToCheck.add(ep)
    for (const prov of Object.values(status.providers ?? {})) {
      const ep = prov?.configuredEndpoint ?? prov?.endpoint ?? null
      if (prov?.code === 'applied' && ep) endpointsToCheck.add(ep)
    }

    const resultsByEndpoint = new Map()
    await Promise.all([...endpointsToCheck].map(async (ep) => {
      if (!force) {
        const cached = healthCache.get(ep)
        if (cached && now - cached.at < effectiveTtl) {
          resultsByEndpoint.set(ep, cached.result)
          return
        }
      }
      let pending = healthInFlight.get(ep)
      if (!pending) {
        pending = checkReachable(ep, 600)
          .then((res) => {
            if (engineActive && engineEpoch === startEpoch) {
              healthCache.set(ep, { at: Date.now(), result: res })
            }
            return res
          })
          .finally(() => {
            if (healthInFlight.get(ep) === pending) healthInFlight.delete(ep)
          })
        healthInFlight.set(ep, pending)
      }
      resultsByEndpoint.set(ep, await pending)
    }))

    if (!engineActive || engineEpoch !== startEpoch) {
      return { proxyReachable: null, proxyReachableError: null, providers: {} }
    }

    let globalHealth = null
    if (globalEps.length > 0) {
      const failed = globalEps.map((ep) => resultsByEndpoint.get(ep)).find((r) => r && !r.reachable)
      globalHealth = failed ?? resultsByEndpoint.get(globalEp) ?? null
    }
    const prevReachable = lastGlobalHealth?.reachable ?? null
    if ((configuredGlobalSpec?.endpoint ?? null) === globalEp) {
      lastGlobalHealth = globalHealth ?? null
    }
    if (globalHealth && activeFallbackDirect && configuredGlobalSpec && configuredGlobalSpec.endpoint === globalEp) {
      if (!globalHealth.reachable && !globalFallbackActive) {
        setGlobalFallback(true, globalHealth.code)
      } else if (globalHealth.reachable && globalFallbackActive) {
        setGlobalFallback(false, null)
      }
    } else if (!activeFallbackDirect && globalHealth?.reachable && prevReachable === false && globalProbeDegraded) {
      if (globalProbeDegraded.code === 'refused') clearDegraded()
      else scheduleRecovery()
    }

    const provHealth = {}
    for (const [id, prov] of Object.entries(status.providers ?? {})) {
      const ep = prov?.configuredEndpoint ?? prov?.endpoint ?? null
      if (prov?.code === 'applied' && ep) {
        const res = resultsByEndpoint.get(ep)
        if (res) {
          provHealth[id] = { reachable: res.reachable, error: res.code }
          if (activeFallbackDirect) {
            if (!res.reachable && !providerFallbacks.get(id)?.active) {
              setProviderFallback(id, true, res.code)
            } else if (res.reachable && providerFallbacks.get(id)?.active) {
              setProviderFallback(id, false, null)
            }
          }
        }
      }
    }
    return {
      proxyReachable: globalHealth ? globalHealth.reachable : null,
      proxyReachableError: globalHealth ? globalHealth.code : null,
      providers: provHealth,
    }
  }

  /**
   * Probe outbound connectivity through either the global route or a specific
   * provider's active override.
   * @param probeOptions - `{ provider, url, method, acceptAnyHttp, timeoutMs }`.
   */
  async function testConnection(probeOptions = {}) {
    const startEpoch = engineEpoch
    const providerId = probeOptions.provider ? String(probeOptions.provider).trim() : ''
    const targetUrl = String(probeOptions.url || DEFAULT_TEST_URL)
    const method = probeOptions.method || (probeOptions.acceptAnyHttp ? 'HEAD' : 'GET')
    const acceptAnyHttp = Boolean(probeOptions.acceptAnyHttp)
    const timeoutMs = Number(probeOptions.timeoutMs) > 0 ? Number(probeOptions.timeoutMs) : DEFAULT_TEST_TIMEOUT_MS

    const providerEntry = providerId ? providerRoutes.get(providerId) : undefined
    const usingProviderOverride = Boolean(providerEntry)

    // If fail-open is currently active, do a fast ~1ms TCP check first so
    // an explicit Test Connection recovers immediately when the proxy returns.
    if (activeFallbackDirect) {
      if (usingProviderOverride && providerFallbacks.get(providerId)?.active) {
        const provEp = status?.providers?.[providerId]?.configuredEndpoint ?? null
        if (provEp) {
          const probe = await checkReachable(provEp, 400).catch(() => null)
          if (engineActive && engineEpoch === startEpoch && probe) {
            if (probe.reachable) setProviderFallback(providerId, false, null)
            healthCache.set(provEp, { at: Date.now(), result: probe })
          }
        }
      } else if (!usingProviderOverride && globalFallbackActive && configuredGlobalSpec?.endpoint) {
        const eps = configuredGlobalSpec.endpoints?.length ? configuredGlobalSpec.endpoints : [configuredGlobalSpec.endpoint]
        const probes = await Promise.all(eps.map((ep) => checkReachable(ep, 400).catch(() => null)))
        if (engineActive && engineEpoch === startEpoch) {
          const nowTs = Date.now()
          if (probes.every((p) => p?.reachable)) {
            setGlobalFallback(false, null)
          }
          for (let i = 0; i < eps.length; i += 1) {
            if (probes[i]) healthCache.set(eps[i], { at: nowTs, result: probes[i] })
          }
          const failedProbe = probes.find((p) => p && !p.reachable)
          if (failedProbe || probes[0]) {
            lastGlobalHealth = failedProbe ?? probes[0]
          }
        }
      }
    }

    const providerStat = providerId ? status?.providers?.[providerId] : null
    let route = usingProviderOverride ? (providerStat?.route ?? 'direct') : (status?.route ?? 'direct')
    let endpoint = usingProviderOverride
      ? (providerStat?.fallbackActive ? null : (providerStat?.endpoint ?? null))
      : (status?.httpEndpoint ?? status?.httpsEndpoint ?? null)
    let fallbackActive = usingProviderOverride
      ? Boolean(providerStat?.fallbackActive)
      : Boolean(status?.fallbackActive)
    let fallbackReason = usingProviderOverride
      ? (providerStat?.fallbackReason ?? null)
      : (status?.fallbackReason ?? null)
    let bypassed = false

    const syncFallbackAfterAttempt = () => {
      if (bypassed) return
      const nowFallback = usingProviderOverride
        ? Boolean(providerFallbacks.get(providerId)?.active)
        : globalFallbackActive
      if (nowFallback) {
        route = 'direct'
        endpoint = null
        fallbackActive = true
        fallbackReason = usingProviderOverride
          ? (providerFallbacks.get(providerId)?.reason ?? null)
          : globalFallbackReason
      }
    }

    const forceGlobalProxy = Boolean(
      probeOptions._forceProxy && !usingProviderOverride && installedScoped && installedGlobal && route !== 'direct',
    )
    if (route !== 'direct' && !forceGlobalProxy) {
      const parts = originParts(targetUrl)
      if (parts !== null) {
        const attr = classifyRouteParts(parts, providerId)
        if (attr.effectiveRoute === 'direct' && !attr.fallbackActive) {
          route = 'direct'
          endpoint = null
          bypassed = true
        }
      }
    }

    const started = Date.now()
    try {
      const exec = () => fetch(targetUrl, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })
      const response = forceGlobalProxy
        ? await providerStorage.run({
            id: '',
            dispatcher: installedGlobal.proxiedDispatcher ?? installedGlobal,
            forcedRoute: route,
            forcedEndpoint: endpoint,
            forcedDecision: 'proxied',
          }, exec)
        : (providerId ? await runForProvider(providerId, exec) : await exec())
      const latencyMs = Date.now() - started
      syncFallbackAfterAttempt()
      try {
        await response.body?.cancel?.()
      } catch {
        // Ignore body cancellation errors.
      }
      if (response.status === 407) {
        if (engineActive && engineEpoch === startEpoch && !usingProviderOverride && !bypassed && status?.route !== 'direct') {
          globalProbeDegraded = { code: 'proxy-auth', error: 'HTTP 407 Proxy Authentication Required', at: new Date().toISOString() }
          if (!probeOptions._recovery) scheduleRecovery()
        }
        return {
          ok: false,
          code: 'proxy-auth',
          status: 407,
          latencyMs,
          target: targetUrl,
          route,
          endpoint,
          bypassed,
          fallbackActive,
          fallbackReason,
          error: 'HTTP 407 Proxy Authentication Required',
        }
      }
      const ok = acceptAnyHttp ? response.status > 0 : (response.status >= 200 && response.status < 400)
      if (engineActive && engineEpoch === startEpoch && !usingProviderOverride && !bypassed) {
        if (ok) clearDegraded()
        else if (targetUrl === DEFAULT_TEST_URL && status?.route !== 'direct') {
          globalProbeDegraded = { code: 'http-error', error: `HTTP ${response.status}`, at: new Date().toISOString() }
          if (!probeOptions._recovery) scheduleRecovery()
        }
      }
      return {
        ok,
        code: ok ? 'ok' : 'http-error',
        status: response.status,
        latencyMs,
        target: targetUrl,
        route,
        endpoint,
        bypassed,
        fallbackActive,
        fallbackReason,
        error: ok ? null : `HTTP ${response.status}`,
      }
    } catch (error) {
      const latencyMs = Date.now() - started
      syncFallbackAfterAttempt()
      const classified = classifyProbeError(error)
      if (engineActive && engineEpoch === startEpoch && !usingProviderOverride && !bypassed && status?.route !== 'direct') {
        const isProxyLevel = targetUrl === DEFAULT_TEST_URL
          || classified.code === 'refused'
          || classified.code === 'proxy-auth'
          || classified.code === 'reset'
        if (isProxyLevel) {
          globalProbeDegraded = { code: classified.code, error: classified.error, at: new Date().toISOString() }
          if (!probeOptions._recovery) scheduleRecovery()
        }
      }
      return {
        ok: false,
        code: classified.code,
        status: classified.code === 'proxy-auth' ? 407 : null,
        latencyMs,
        target: targetUrl,
        route,
        endpoint,
        bypassed,
        fallbackActive,
        fallbackReason,
        error: classified.error,
      }
    }
  }

  /**
   * Detect the real egress IP, country/region, city, and ASN/ISP seen by remote
   * servers through the active global route or a provider's override route.
   * Races all configured endpoints in parallel and aborts slower/hung endpoints
   * immediately as soon as the first valid response arrives (or on 407/refused).
   * @param probeOptions - `{ provider, timeoutMs, endpoints, force }`.
   */
  async function probeExitInfo(probeOptions = {}) {
    const providerId = probeOptions.provider ? String(probeOptions.provider).trim() : ''
    const timeoutMs = Number(probeOptions.timeoutMs) > 0 ? Number(probeOptions.timeoutMs) : 3_000
    const externalSignal = probeOptions.signal ?? null
    const hasCustomEndpoints = Array.isArray(probeOptions.endpoints) && probeOptions.endpoints.length > 0
    const endpoints = hasCustomEndpoints
      ? probeOptions.endpoints
      : resolveExitEndpoints(lastSection?.exitProbes)

    const providerStat = providerId ? status?.providers?.[providerId] : null
    const providerEntry = providerId ? providerRoutes.get(providerId) : undefined
    const usingProviderOverride = Boolean(providerEntry)
    const via = probeOptions.via === 'direct' || probeOptions.via === 'proxy' ? probeOptions.via : 'auto'
    const baseRoute = usingProviderOverride ? (providerStat?.route ?? 'direct') : (status?.route ?? 'direct')
    const baseEndpoint = usingProviderOverride
      ? (providerStat?.fallbackActive ? null : (providerStat?.endpoint ?? null))
      : (status?.httpEndpoint ?? status?.httpsEndpoint ?? null)
    const effectiveBaseRoute = via === 'direct' ? 'direct' : baseRoute
    const effectiveBaseEndpoint = via === 'direct' ? null : baseEndpoint
    const rules = usingProviderOverride ? (providerEntry?.noProxy ?? []) : activeGlobalNoProxy

    const startEpoch = engineEpoch
    const useCache = !hasCustomEndpoints && !probeOptions.force
    const epSig = endpoints.map((e) => e.url).join('|')
    const winnerRouteKey = `${effectiveBaseRoute}:${effectiveBaseEndpoint ?? 'direct'}`
    // Deduplicate by effective route + rules + timeout rather than providerId so
    // "Test all" across N providers sharing the same route fires only 1 exit-IP probe.
    const rulesKey = effectiveBaseRoute === 'direct' || via === 'proxy'
      ? ''
      : (!usingProviderOverride && activeRoutingPolicy === 'only'
          ? `only:${activeProxyHosts.join(',')}`
          : rules.join(','))
    const cacheKey = `${generation}:${winnerRouteKey}:${via}:${timeoutMs}:${rulesKey}:${epSig}`
    const makeAbortedResult = () => ({
      ok: false,
      kind: 'exit-ip',
      code: 'timeout',
      status: null,
      latencyMs: 0,
      target: null,
      route: effectiveBaseRoute,
      endpoint: effectiveBaseEndpoint,
      bypassed: false,
      attempts: 0,
      error: 'Aborted',
    })
    const attachCallerSignal = (flight) => {
      if (!externalSignal) {
        flight.waiters += 1
        return flight.promise.finally(() => {
          flight.waiters = Math.max(0, flight.waiters - 1)
        })
      }
      if (externalSignal.aborted) {
        return Promise.resolve(makeAbortedResult())
      }
      flight.waiters += 1
      let detached = false
      const detach = () => {
        if (detached) return
        detached = true
        flight.waiters = Math.max(0, flight.waiters - 1)
        if (flight.waiters === 0) {
          flight.controller.abort(externalSignal.reason ?? new DOMException('Aborted', 'AbortError'))
        }
      }
      return new Promise((resolve) => {
        const onAbort = () => {
          detach()
          resolve(makeAbortedResult())
        }
        externalSignal.addEventListener('abort', onAbort, { once: true })
        flight.promise.then(
          (res) => {
            externalSignal.removeEventListener('abort', onAbort)
            if (!detached) {
              detached = true
              flight.waiters = Math.max(0, flight.waiters - 1)
            }
            resolve(res)
          },
          () => {
            externalSignal.removeEventListener('abort', onAbort)
            onAbort()
          },
        )
      })
    }

    if (externalSignal?.aborted) return makeAbortedResult()

    if (useCache) {
      const cached = exitProbeCache.get(cacheKey)
      if (cached && Date.now() - cached.at < EXIT_PROBE_CACHE_TTL_MS) {
        return cached.result
      }
      const inFlight = exitProbeInFlight.get(cacheKey)
      if (inFlight) return attachCallerSignal(inFlight)
    }

    const computeEffectiveRoute = (targetUrl) => {
      if (via === 'direct' || effectiveBaseRoute === 'direct') {
        return { route: 'direct', endpoint: null, bypassed: false }
      }
      if (via === 'proxy') {
        return { route: effectiveBaseRoute, endpoint: effectiveBaseEndpoint, bypassed: false }
      }
      const parts = originParts(targetUrl)
      if (parts !== null) {
        const attr = classifyRouteParts(parts, providerId)
        if (attr.effectiveRoute === 'direct' && !attr.fallbackActive) {
          return { route: 'direct', endpoint: null, bypassed: true }
        }
      }
      return { route: effectiveBaseRoute, endpoint: effectiveBaseEndpoint, bypassed: false }
    }

    const parseByFormat = (format, text) => {
      if (format === 'cloudflare') return parseCloudflareTrace(text)
      if (format === 'ipinfo' || format === 'ipsb') {
        try {
          const json = JSON.parse(text)
          const parsed = format === 'ipsb' ? parseIpsbResponse(json) : parseIpinfoResponse(json)
          if (parsed) return parsed
        } catch {
          // Fall through to generic plain-text/trace parser (e.g. ipinfo.io/ip).
        }
      }
      return parseGenericExitResponse(text)
    }

    const runProbe = async (bindExternalSignal, sharedController = null) => {
      if (!endpoints.length) {
        return {
          ok: false,
          kind: 'exit-ip',
          code: 'network-error',
          status: null,
          latencyMs: 0,
          target: null,
          route: baseRoute,
          endpoint: baseEndpoint,
          bypassed: false,
          attempts: 0,
          error: 'No exit-IP endpoints configured',
        }
      }

      const controller = sharedController ?? new AbortController()
      const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs)
      timer.unref?.()
      const onExternalAbort = () => controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'))
      if (bindExternalSignal && externalSignal) {
        if (externalSignal.aborted) onExternalAbort()
        else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }

      let completedAttempts = 0
      const probeOne = async (ep) => {
        let { route, endpoint, bypassed } = computeEffectiveRoute(ep.url)
        let fallbackActive = !bypassed && Boolean(
          usingProviderOverride ? providerFallbacks.get(providerId)?.active : globalFallbackActive,
        )
        const syncProbeRouteAfterAttempt = () => {
          if (bypassed) return
          const nowFallback = Boolean(
            usingProviderOverride ? providerFallbacks.get(providerId)?.active : globalFallbackActive,
          )
          if (nowFallback) {
            route = 'direct'
            endpoint = null
            fallbackActive = true
          }
        }
        const started = Date.now()
        try {
          const exec = () => fetch(ep.url, {
            method: 'GET',
            redirect: 'follow',
            headers: {
              accept: ep.format === 'cloudflare' ? 'text/plain' : 'application/json, text/plain;q=0.8',
              'user-agent': 'dsh-proxy',
            },
            signal: controller.signal,
          })
          const response = via === 'direct'
            ? (installedScoped
                ? await providerStorage.run({
                    id: providerId || '',
                    dispatcher: getSharedDirectAgent(),
                    forcedRoute: 'direct',
                    forcedEndpoint: null,
                    forcedDecision: 'direct-mode',
                  }, exec)
                : await exec())
            : (via === 'proxy' && installedScoped && baseRoute !== 'direct'
                ? (usingProviderOverride && providerEntry?.dispatcher
                    ? await providerStorage.run({
                        id: providerId || '',
                        dispatcher: providerEntry.dispatcher.proxiedDispatcher ?? providerEntry.dispatcher,
                        forcedRoute: baseRoute,
                        forcedEndpoint: baseEndpoint,
                        forcedDecision: 'proxied',
                      }, exec)
                    : (installedGlobal
                        ? await providerStorage.run({
                            id: providerId || '',
                            dispatcher: installedGlobal.proxiedDispatcher ?? installedGlobal,
                            forcedRoute: baseRoute,
                            forcedEndpoint: baseEndpoint,
                            forcedDecision: 'proxied',
                          }, exec)
                        : await exec()))
                : (providerId ? await runForProvider(providerId, exec) : await exec()))
          const latencyMs = Date.now() - started
          syncProbeRouteAfterAttempt()
          completedAttempts += 1
          if (response.status === 407) {
            try { await response.body?.cancel?.() } catch {}
            return {
              fatal: true,
              ok: false,
              kind: 'exit-ip',
              code: 'proxy-auth',
              status: 407,
              latencyMs,
              target: ep.url,
              route,
              endpoint,
              bypassed,
              fallbackActive,
              error: 'HTTP 407 Proxy Authentication Required',
            }
          }
          if (!response.ok) {
            try { await response.body?.cancel?.() } catch {}
            return {
              ok: false,
              kind: 'exit-ip',
              code: 'http-error',
              status: response.status,
              latencyMs,
              target: ep.url,
              route,
              endpoint,
              bypassed,
              fallbackActive,
              error: `HTTP ${response.status}`,
            }
          }
          const text = await response.text()
          const parsed = parseByFormat(ep.format, text)
          if (!parsed) {
            return {
              ok: false,
              kind: 'exit-ip',
              code: 'parse-error',
              status: response.status,
              latencyMs,
              target: ep.url,
              route,
              endpoint,
              bypassed,
              fallbackActive,
              error: 'Unexpected exit-IP response',
            }
          }
          return {
            ok: true,
            kind: 'exit-ip',
            code: 'ok',
            status: response.status,
            latencyMs,
            source: ep.id,
            target: ep.url,
            route,
            endpoint,
            bypassed,
            fallbackActive,
            ...parsed,
            error: null,
          }
        } catch (error) {
          const latencyMs = Date.now() - started
          syncProbeRouteAfterAttempt()
          completedAttempts += 1
          const classified = classifyProbeError(error)
          return {
            fatal: classified.code === 'refused' || classified.code === 'proxy-auth',
            ok: false,
            kind: 'exit-ip',
            code: classified.code,
            status: classified.code === 'proxy-auth' ? 407 : null,
            latencyMs,
            target: ep.url,
            route,
            endpoint,
            bypassed,
            fallbackActive,
            error: classified.error,
          }
        }
      }

      return new Promise((resolve) => {
        let settled = false
        let remaining = endpoints.length
        let lastFailure = null
        let hedgeTimer = null
        let fallbacksStarted = false

        const finish = (value) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (hedgeTimer) clearTimeout(hedgeTimer)
          if (bindExternalSignal && externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
          controller.abort()
          if (value.ok && value.target && !hasCustomEndpoints && engineActive && engineEpoch === startEpoch) {
            if (exitProbeWinners.size >= 64) {
              const oldest = exitProbeWinners.keys().next().value
              if (oldest !== undefined) exitProbeWinners.delete(oldest)
            }
            exitProbeWinners.set(winnerRouteKey, value.target)
          }
          const { fatal: _fatal, ...clean } = value
          resolve({ ...clean, attempts: Math.max(1, completedAttempts) })
        }

        const launch = (ep) => {
          probeOne(ep).then((res) => {
            if (settled) return
            if (res.ok || res.fatal || controller.signal.aborted) {
              finish(res)
              return
            }
            lastFailure = res
            remaining -= 1
            if (remaining === 0) {
              finish(lastFailure)
              return
            }
            // If preferred winner failed before hedge delay, launch fallbacks immediately.
            if (!fallbacksStarted) launchFallbacks()
          })
        }

        const preferredUrl = !hasCustomEndpoints ? exitProbeWinners.get(winnerRouteKey) : null
        const preferred = preferredUrl && endpoints.length > 1
          ? endpoints.find((ep) => ep.url === preferredUrl)
          : null
        const fallbacks = preferred ? endpoints.filter((ep) => ep !== preferred) : []

        const launchFallbacks = () => {
          if (settled || fallbacksStarted) return
          fallbacksStarted = true
          if (hedgeTimer) {
            clearTimeout(hedgeTimer)
            hedgeTimer = null
          }
          for (const ep of fallbacks) launch(ep)
        }

        if (preferred) {
          launch(preferred)
          hedgeTimer = setTimeout(launchFallbacks, EXIT_HEDGE_DELAY_MS)
          hedgeTimer.unref?.()
        } else {
          fallbacksStarted = true
          for (const ep of endpoints) launch(ep)
        }
      })
    }

    if (!useCache) return runProbe(true)
    const flightController = new AbortController()
    const flight = {
      controller: flightController,
      waiters: 0,
      promise: null,
    }
    flight.promise = runProbe(false, flightController)
      .then((result) => {
        if (result.ok && engineActive && engineEpoch === startEpoch) {
          const nowTs = Date.now()
          if (exitProbeCache.size >= 64) {
            for (const [k, v] of exitProbeCache.entries()) {
              if (nowTs - v.at >= EXIT_PROBE_CACHE_TTL_MS) exitProbeCache.delete(k)
            }
            if (exitProbeCache.size >= 64) {
              const oldest = exitProbeCache.keys().next().value
              if (oldest !== undefined) exitProbeCache.delete(oldest)
            }
          }
          exitProbeCache.set(cacheKey, { at: nowTs, result })
        }
        return result
      })
      .finally(() => {
        if (exitProbeInFlight.get(cacheKey) === flight) exitProbeInFlight.delete(cacheKey)
      })
    exitProbeInFlight.set(cacheKey, flight)
    return attachCallerSignal(flight)
  }

  /** Run a sync or async callback under a provider's override dispatcher (if any) and tag request logs with `providerId`. */
  function runForProvider(providerId, fn) {
    const cleanId = providerId ? String(providerId).trim() : ''
    if (!cleanId) return fn()
    const entry = providerRoutes.get(cleanId)
    return providerStorage.run({ id: cleanId, dispatcher: entry?.dispatcher ?? null }, fn)
  }

  /** Wrap an AsyncIterable stream factory under a provider's override dispatcher (if any) and tag request logs with `providerId`. */
  function wrapProviderStream(providerId, factory) {
    const cleanId = providerId ? String(providerId).trim() : ''
    if (!cleanId) return factory()
    return {
      [Symbol.asyncIterator]() {
        const entry = providerRoutes.get(cleanId)
        const scope = { id: cleanId, dispatcher: entry?.dispatcher ?? null }
        let iterator
        const ensure = () => {
          if (!iterator) iterator = providerStorage.run(scope, () => factory()[Symbol.asyncIterator]())
          return iterator
        }
        return {
          next: (...args) => providerStorage.run(scope, () => ensure().next(...args)),
          return: (value) => providerStorage.run(scope, async () => {
            if (!iterator?.return) return { done: true, value }
            return await iterator.return(value)
          }),
          throw: (error) => providerStorage.run(scope, async () => {
            if (!iterator?.throw) throw error
            return await iterator.throw(error)
          }),
        }
      },
    }
  }

  /**
   * Synchronously inspect how the engine currently routes `rawUrl` (either
   * globally or for a specific model `providerId`), including which bypass rule
   * or fail-open state caused a direct decision.
   */
  function diagnoseUrl(rawUrl, providerId = '') {
    const text = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    if (!text) return { ok: false, error: 'URL is empty' }
    const normalized = normalizeProbeUrl(text, {
      loopbackRules: activeLoopbackRules,
      lanRules: activeLanRules,
    })
    if (!normalized) return { ok: false, error: `Invalid URL: ${redactAuthorityOnly(text)}` }
    const parsed = new URL(normalized)
    const parts = originParts(parsed)
    if (!parts) return { ok: false, error: `Unsupported URL: ${redactAuthorityOnly(text)}` }

    const cleanProvider = providerId ? String(providerId).trim() : ''
    const attr = classifyRouteParts(parts, cleanProvider)
    const cleanUrl = parsed.username || parsed.password ? redactProxyUrl(parsed.href) : parsed.href
    return {
      ok: true,
      url: cleanUrl,
      hostname: parts.hostname,
      port: parts.port,
      provider: cleanProvider || null,
      ...attr,
    }
  }

  /** Return recent outbound request route records (newest first, detached plain objects). */
  function getRequestLog(limit = MAX_REQUEST_LOG_ENTRIES) {
    const cap = Number(limit) > 0 ? Math.min(Math.floor(Number(limit)), requestLogSize) : requestLogSize
    const out = new Array(cap)
    for (let i = 0; i < cap; i += 1) {
      const idx = (requestLogHead - 1 - i + MAX_REQUEST_LOG_ENTRIES) % MAX_REQUEST_LOG_ENTRIES
      out[i] = { ...requestLogBuf[idx] }
    }
    return out
  }

  /** Clear all retained outbound request route records. */
  function clearRequestLog() {
    const cleared = resetRequestLog()
    requestLogSeq += 1
    return cleared
  }

  function getStatus() {
    return status
      ? {
          ...status,
          providers: { ...status.providers },
          proxyReachable: lastGlobalHealth ? lastGlobalHealth.reachable : null,
          proxyReachableError: lastGlobalHealth ? (lastGlobalHealth.code ?? null) : null,
          proxyDegraded: globalProbeDegraded ? { ...globalProbeDegraded } : null,
          harnessSync: { ...harnessSyncStatus },
          requestLogCount: requestLogSize,
          requestLogSeq,
        }
      : null
  }

  function restore() {
    engineActive = false
    engineEpoch += 1
    envEpoch += 1
    harnessEpoch += 1
    ensureRequestObserver(false)
    resetRequestLog()
    requestLogSeq = 0
    classifyCache.clear()
    harnessPendingSpec = undefined
    harnessAppliedKey = null
    harnessSyncStatus = { state: 'idle', via: harnessLoaded?.via ?? null, verified: false }
    status = null
    lastSection = null
    lastPublishArgs = null
    lastExitProbesKey = ''
    lastNeedsSystem = false
    lastSystemSignature = null
    lastSystemProbeResult = null
    activeFallbackDirect = true
    activeGlobalNoProxy = []
    activeCompiledGlobalNoProxy = null
    activeRoutingPolicy = 'bypass'
    activeProxyHosts = []
    activeCompiledProxyHosts = null
    activeBypassLoopback = true
    activeBypassLan = true
    activeLoopbackRules = []
    activeCompiledLoopbackRules = null
    activeLanRules = []
    activeCompiledLanRules = null
    configuredGlobalSpec = null
    globalFallbackActive = false
    globalFallbackReason = null
    providerFallbacks.clear()
    stopLivenessWatcher()
    pendingImmediateHealthProbe = false
    activeLivenessCadenceMs = 0
    peekCache = null
    peekCached = false
    peekCacheAt = 0
    peekInFlight = null
    lastSystemCheckAt = 0
    systemRefreshInFlight = null
    healthCache.clear()
    healthInFlight.clear()
    lastGlobalHealth = null
    exitProbeCache.clear()
    exitProbeInFlight.clear()
    exitProbeWinners.clear()
    clearDegraded()
    activeEnvSpec = null
    const savedBaseline = baseline
    detachHarnessDispose(savedBaseline)
    teardown()
    baseline = undefined
    env.restore()
  }

  return {
    apply,
    restore,
    getStatus,
    diagnoseUrl,
    getRequestLog,
    clearRequestLog,
    flushHarnessSync,
    peekSystemProxy,
    peekSystemProxyAsync,
    refreshSystemProxy,
    refreshSystemProxyAsync,
    checkRoutesHealth,
    testConnection,
    probeExitInfo,
    runForProvider,
    wrapProviderStream,
  }
}

/** Human-readable summary of a detected proxy for the switch log. */
function describe(detected) {
  const url = detected?.httpProxy ?? detected?.httpsProxy ?? detected?.socksProxy
  const parts = [url ? redactProxyUrl(url) : 'direct']
  if (detected?.noProxy?.length) parts.push(`noProxy ${detected.noProxy.length} rule(s)`)
  return parts.join(', ')
}
