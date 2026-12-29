/**
 * dsh-proxy routing engine.
 *
 * Pure Node/undici logic with no DSH imports, so it can be exercised by the
 * local test harness. The Cordis entry in `index.js` owns the plugin lifetime,
 * the Config schema, and the status route; everything here decides which
 * dispatcher the process uses and which proxy environment children inherit.
 *
 * Mechanics: DSH, pi-ai, and the web tooling issue outbound requests through
 * `globalThis.fetch`, which reads undici's well-known global dispatcher slot
 * (`Symbol.for('undici.globalDispatcher.1')`). Installing a dispatcher there
 * reroutes every in-process request without restarting the Harness.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync } from 'node:child_process'
import {
  Agent,
  Dispatcher,
  EnvHttpProxyAgent,
  Socks5ProxyAgent,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from 'undici'

/** Routing modes the global section accepts. */
export const PROXY_MODES = ['direct', 'system', 'manual']

/** Routing modes each per-provider override accepts. */
export const PROVIDER_MODES = ['inherit', 'direct', 'system', 'manual']

/** Loopback hosts that stay direct unless `bypassLoopback` is turned off. */
export const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1']

/** Env keys that carry the proxy URL (exported to child processes). */
export const PROXY_ONLY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']
/** Env keys that carry the bypass list. */
export const NO_PROXY_ENV_KEYS = ['NO_PROXY', 'no_proxy']
/** Every env key this plugin may read or write (snapshot and restore surface). */
export const PROXY_ENV_KEYS = [...PROXY_ONLY_ENV_KEYS, ...NO_PROXY_ENV_KEYS]

/** Grace period before force-destroying a retired global dispatcher's sockets. */
const RETIRE_DESTROY_MS = 30_000
/** Grace period for retired per-provider dispatchers (long streaming responses). */
const RETIRE_PROVIDER_DESTROY_MS = 10 * 60_000
/** Default interval for polling OS system proxy changes while system mode is active. */
export const SYSTEM_POLL_INTERVAL_MS = 30_000
/** Default lightweight connectivity probe URL for Test Connection. */
export const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204'
/** Default timeout for Test Connection probes. */
const DEFAULT_TEST_TIMEOUT_MS = 8_000

/**
 * Normalize a raw `providers` map into `{ [id]: { mode, proxy } }`.
 * Entries with empty keys or non-object values are skipped.
 */
export function normalizeProviders(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result = {}
  for (const [rawId, entry] of Object.entries(raw)) {
    const id = String(rawId ?? '').trim()
    if (!id || !entry || typeof entry !== 'object') continue
    const rawMode = entry.mode && typeof entry.mode.get === 'function' ? entry.mode.get() : entry.mode
    const rawProxy = entry.proxy && typeof entry.proxy.get === 'function' ? entry.proxy.get() : entry.proxy
    const mode = PROVIDER_MODES.includes(rawMode) ? rawMode : 'inherit'
    if (mode === 'inherit') continue
    result[id] = {
      mode,
      proxy: String(rawProxy ?? '').trim(),
    }
  }
  return result
}

/**
 * Resolve a Config instance or a plain config object into the section the
 * engine consumes. Volatile fields arrive as live references with `get()`.
 * @param config - entry config.
 * @returns `{ mode, proxy, noProxy, exportEnv, bypassLoopback, providers }`.
 */
export function readSection(config) {
  const read = (field, fallback) => {
    const raw = config?.[field]
    const value = raw && typeof raw.get === 'function' ? raw.get() : raw
    return value === undefined ? fallback : value
  }
  const mode = read('mode', 'direct')
  const noProxy = read('noProxy', [])
  const providers = read('providers', {})
  return {
    mode: PROXY_MODES.includes(mode) ? mode : 'direct',
    proxy: String(read('proxy', '') ?? ''),
    noProxy: Array.isArray(noProxy) ? noProxy.map(String) : [],
    exportEnv: read('exportEnv', true) !== false,
    bypassLoopback: read('bypassLoopback', true) !== false,
    providers: normalizeProviders(providers),
  }
}

/** Canonical proxy protocol -> dispatcher factory. */
const PROXY_AGENT_FACTORIES = {
  // `noProxy` is frozen to '': EnvHttpProxyAgent re-reads the live NO_PROXY env
  // on every dispatch and would silently re-apply an operator or exported
  // bypass list on the HTTP leg only, diverging from the SOCKS leg.
  // RoutingDispatcher owns every bypass decision instead.
  http: (url) => new EnvHttpProxyAgent({ httpProxy: url, httpsProxy: url, noProxy: '' }),
  https: (url) => new EnvHttpProxyAgent({ httpProxy: url, httpsProxy: url, noProxy: '' }),
  socks5: (url) => new Socks5ProxyAgent(url),
}

/** URL scheme aliases folded onto a canonical protocol. */
const PROTOCOL_ALIASES = { socks5h: 'socks5', socks: 'socks5' }

/** Bare `[userinfo@]host:port[/]` without an explicit scheme (auto-prefixed as `http://`). */
const BARE_HOST_PORT = /^(?:[^\s@/:]+(?::[^\s@/]*)?@)?(?:\[[^\]]+\]|[^\s/:]+):\d{1,5}\/?$/

/**
 * Normalize a proxy URL for undici: auto-prefix bare `host:port` with `http://`
 * and fold scheme aliases onto canonical protocols.
 * @param raw - configured proxy URL.
 * @returns `{ url, protocol }` with a canonical scheme.
 * @throws when the URL is unparseable or its protocol unsupported.
 */
export function normalizeProxyUrl(raw) {
  let text = String(raw ?? '').trim()
  if (!text) throw new Error('proxy URL is empty')
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) && BARE_HOST_PORT.test(text)) {
    text = `http://${text}`
  }
  const url = new URL(text)
  const rawProtocol = url.protocol.replace(/:$/, '').toLowerCase()
  const protocol = PROTOCOL_ALIASES[rawProtocol] ?? rawProtocol
  if (!Object.hasOwn(PROXY_AGENT_FACTORIES, protocol)) {
    throw new Error(`unsupported proxy protocol "${protocol}" (use http, https, socks5, socks5h)`)
  }
  if (!url.hostname) throw new Error('proxy URL has no hostname')
  url.protocol = `${protocol}:`
  return { url: url.href, protocol }
}

/**
 * Mask userinfo in a proxy URL before logging or returning it.
 * @param proxyUrl - proxy URL.
 * @returns `scheme://host[:port]` with credentials replaced by `***`.
 */
export function redactProxyUrl(proxyUrl) {
  try {
    const url = new URL(String(proxyUrl))
    const userinfo = url.username || url.password ? '***@' : ''
    return `${url.protocol}//${userinfo}${url.host}`
  } catch {
    return '<invalid url>'
  }
}

/**
 * Whether `hostname` is a loopback literal: `localhost`, any 127.0.0.0/8
 * address, `::1`, or the this-host address 0.0.0.0.
 * @param hostname - request host (FQDN or IP literal, brackets tolerated).
 * @returns true when the host is loopback.
 */
export function isLoopbackHostname(hostname) {
  let host = String(hostname ?? '').toLowerCase().replace(/^\[(.+)\]$/, '$1')
  if (!host) return false
  if (host.endsWith('.') && !host.endsWith('..')) host = host.slice(0, -1)
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/**
 * Merge multiple bypass rule lists, trimming and deduplicating while preserving
 * order.
 * @param lists - arrays of raw bypass rules.
 * @returns merged, deduplicated rules.
 */
export function mergeNoProxyRules(...lists) {
  const seen = new Set()
  const merged = []
  for (const list of lists) {
    for (const value of list ?? []) {
      const key = String(value ?? '').trim()
      if (!key || seen.has(key)) continue
      seen.add(key)
      merged.push(key)
    }
  }
  return merged
}

/**
 * Merge user bypass rules with the loopback set, deduplicating trimmed values
 * and preserving user spelling and order.
 * @param rules - user `noProxy` entries.
 * @returns user rules first, default loopback entries appended.
 */
export function mergeLoopbackNoProxy(rules) {
  return mergeNoProxyRules(rules, LOOPBACK_NO_PROXY)
}

/**
 * Split a curl-style `no_proxy` value into rules.
 * @param value - raw `NO_PROXY`/`no_proxy` string.
 * @returns trimmed, non-empty rules.
 */
export function parseNoProxyList(value) {
  if (!value) return []
  return String(value).split(',').map((entry) => entry.trim()).filter(Boolean)
}

/**
 * Whether a request to `hostname`:`port` matches a bypass rule list.
 *
 * Accepted forms: `*` (everything), `<local>` (hosts without a dot), a bare
 * host or `.suffix` (the host and its dot-boundary subdomains), `host:port`
 * pinning a port, and a single `*` wildcard at either end (`127.*`, `*.corp`).
 * @param hostname - request host (lowercase FQDN or IP literal).
 * @param port - effective request port as string, or null when unknown.
 * @param rules - raw bypass rules.
 * @returns true when the request must bypass the proxy.
 */
export function matchesNoProxy(hostname, port, rules) {
  if (!hostname || !rules?.length) return false
  const host = String(hostname).toLowerCase().replace(/^\[(.+)\]$/, '$1')
  const portNumber = port == null ? null : Number(port)
  for (const rawRule of rules) {
    const rule = String(rawRule ?? '').trim().toLowerCase()
    if (!rule) continue
    if (rule === '*') return true
    if (rule === '<local>') {
      if (!host.includes('.')) return true
      continue
    }
    let candidate = rule
    let rulePort = null
    const colon = rule.lastIndexOf(':')
    // A single colon means host:port; several mean an IPv6 literal.
    if (colon !== -1 && rule.indexOf(':') === colon) {
      candidate = rule.slice(0, colon)
      rulePort = rule.slice(colon + 1)
    }
    if (candidate.startsWith('[') && candidate.endsWith(']')) candidate = candidate.slice(1, -1)
    if (candidate.startsWith('*.')) candidate = candidate.slice(2)
    if (candidate.startsWith('.')) candidate = candidate.slice(1)
    if (candidate.endsWith('.')) candidate = candidate.slice(0, -1)
    if (!candidate) continue
    if (rulePort !== null && rulePort !== '*' && Number(rulePort) !== portNumber) continue
    if (candidate.startsWith('*')) {
      if (host.endsWith(candidate.slice(1))) return true
      continue
    }
    if (candidate.endsWith('*')) {
      if (host.startsWith(candidate.slice(0, -1))) return true
      continue
    }
    if (host === candidate || host.endsWith(`.${candidate}`)) return true
  }
  return false
}

/**
 * Split a request origin into hostname and effective port.
 * @param origin - request origin string or URL.
 * @returns `{ hostname, port }`, or null when the origin is unusable.
 */
export function originParts(origin) {
  try {
    const url = typeof origin === 'string' ? new URL(origin) : origin
    if (!url?.hostname) return null
    return {
      hostname: url.hostname.replace(/^\[(.+)\]$/, '$1').toLowerCase(),
      port: url.port || (url.protocol === 'https:' ? '443' : '80'),
    }
  } catch {
    return null
  }
}

/**
 * Dispatcher that sends matching origins direct and everything else through a
 * proxy dispatcher, so HTTP and SOCKS share one bypass implementation.
 */
class RoutingDispatcher extends Dispatcher {
  /** Marker so diagnostics can recognize dsh-proxy dispatchers. */
  static kind = 'dsh-proxy'

  #direct
  #proxied
  #rules
  #bypassLoopback

  constructor(direct, proxied, rules, bypassLoopback) {
    super()
    this.#direct = direct
    this.#proxied = proxied
    this.#rules = rules
    this.#bypassLoopback = bypassLoopback ?? false
  }

  dispatch(options, handler) {
    const parts = originParts(options?.origin)
    const bypass = parts !== null
      && ((this.#bypassLoopback && isLoopbackHostname(parts.hostname))
        || matchesNoProxy(parts.hostname, parts.port, this.#rules))
    return (bypass ? this.#direct : this.#proxied).dispatch(options, handler)
  }

  /** Fan a lifecycle call out to both inner dispatchers. */
  #fan(method) {
    return Promise.allSettled([this.#direct[method](), this.#proxied[method]()]).then(() => {})
  }

  close() {
    return this.#fan('close')
  }

  destroy() {
    return this.#fan('destroy')
  }
}

/** Wrap `proxied` in the routing dispatcher when bypass routing exists. */
function withBypass(proxied, rules, bypassLoopback) {
  return rules?.length || bypassLoopback
    ? new RoutingDispatcher(new Agent(), proxied, rules, bypassLoopback)
    : proxied
}

/**
 * Build the dispatcher for a resolved manual section.
 * @param section - `{ proxy, noProxy, bypassLoopback }`.
 * @returns an undici Dispatcher installing the described routing.
 * @throws when the proxy URL is unparseable or its protocol unsupported.
 */
export function buildDispatcher(section) {
  const { url, protocol } = normalizeProxyUrl(section.proxy)
  return withBypass(
    PROXY_AGENT_FACTORIES[protocol](url),
    section.noProxy ?? [],
    section.bypassLoopback !== false,
  )
}

/**
 * Build the dispatcher for `system` mode from a detected proxy spec.
 * HTTP(S) wins over SOCKS; both legs are pinned so the agent never re-reads
 * environment variables for a missing leg.
 * @param detected - normalized detection result.
 * @param bypassLoopback - honor the section's loopback bypass (default true).
 * @returns an undici Dispatcher following the detected system proxy.
 */
export function buildSystemDispatcher(detected, bypassLoopback = true) {
  const rules = detected?.noProxy ?? []
  if (detected?.httpProxy || detected?.httpsProxy) {
    const http = detected.httpProxy ?? detected.httpsProxy
    const https = detected.httpsProxy ?? detected.httpProxy
    return withBypass(new EnvHttpProxyAgent({ httpProxy: http, httpsProxy: https, noProxy: '' }), rules, bypassLoopback)
  }
  if (detected?.socksProxy) {
    return withBypass(new Socks5ProxyAgent(detected.socksProxy), rules, bypassLoopback)
  }
  return new Agent()
}

/**
 * Parse `scutil --proxy` output (NeXTSTEP plist text) into a normalized spec.
 * Handles explicit HTTP/HTTPS/SOCKS proxies and the `ExceptionsList` bypass
 * list; PAC and auto-discovery are reported through the `pac` flag because a
 * PAC script cannot be executed here.
 * @param text - raw `scutil --proxy` stdout.
 * @returns normalized spec; `noProxy` is always an array.
 */
export function parseScutilProxy(text) {
  const source = String(text ?? '')
  const bool = (key) => new RegExp(`\\b${key}\\s*:\\s*1\\b`).test(source)
  const str = (key) => source.match(new RegExp(`\\b${key}\\s*:\\s*([^\\s\\n]+)`))?.[1]
  const list = (key) => {
    const at = source.indexOf(`${key} : <array>`)
    if (at === -1) return []
    const open = source.indexOf('{', at)
    const close = open === -1 ? -1 : source.indexOf('}', open)
    if (open === -1 || close === -1) return []
    return source
      .slice(open + 1, close)
      .split('\n')
      .map((line) => line.replace(/^\s*\d+\s*:\s*/, '').trim())
      .filter(Boolean)
  }

  const pac = bool('ProxyAutoConfigEnable') || bool('ProxyAutoDiscoveryEnable')
  const httpHost = bool('HTTPEnable') ? str('HTTPProxy') : undefined
  const httpsHost = bool('HTTPSEnable') ? str('HTTPSProxy') : undefined
  const socksHost = bool('SOCKSEnable') ? str('SOCKSProxy') : undefined
  // Read a port only for an enabled protocol, so a stale port never leaks in.
  const httpPort = httpHost ? str('HTTPPort') : undefined
  const httpsPort = httpsHost ? str('HTTPSPort') : undefined
  const socksPort = socksHost ? str('SOCKSPort') : undefined

  return {
    httpProxy: httpHost ? `http://${httpHost}:${httpPort}` : undefined,
    httpsProxy: httpsHost ? `http://${httpsHost}:${httpsPort}` : undefined,
    socksProxy: socksHost ? `socks5://${socksHost}:${socksPort}` : undefined,
    noProxy: list('ExceptionsList'),
    pac,
  }
}

/**
 * Parse `reg query "…\Internet Settings"` output from Windows into a
 * normalized spec. `ProxyServer` accepts one `host:port` or per-scheme
 * `http=…;https=…;socks=…` entries; `ProxyOverride` is the bypass list, where
 * `<local>` keeps dotless hostnames direct.
 * @param text - raw reg.exe stdout.
 * @returns normalized spec; `noProxy` is always an array.
 */
export function parseWindowsProxy(text) {
  const values = new Map()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^\s{2,}(\S+)\s+(REG_[A-Z_]+)\s+(.*)$/.exec(line)
    if (match) values.set(match[1], match[3].trim())
  }

  const rawEnable = values.get('ProxyEnable')
  const enabled = rawEnable === '1' || /^0x0*1$/i.test(rawEnable ?? '')
  const noProxy = (values.get('ProxyOverride') ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const pac = Boolean((values.get('AutoConfigURL') ?? '').trim())
  if (!enabled) return { httpProxy: undefined, httpsProxy: undefined, socksProxy: undefined, noProxy, pac }

  const server = values.get('ProxyServer') ?? ''
  if (!server) return { httpProxy: undefined, httpsProxy: undefined, socksProxy: undefined, noProxy, pac }

  if (!server.includes('=')) {
    const url = `http://${server.replace(/^[a-z]+:\/\//i, '')}`
    return { httpProxy: url, httpsProxy: url, socksProxy: undefined, noProxy, pac }
  }

  let httpProxy
  let httpsProxy
  let socksProxy
  for (const entry of server.split(';')) {
    const [scheme, target] = entry.split('=')
    const key = String(scheme ?? '').trim().toLowerCase()
    const value = String(target ?? '').trim()
    if (!key || !value) continue
    if (key === 'socks' || key === 'socks5' || key === 'socks4') {
      socksProxy = `socks5://${value.replace(/^[a-z0-9]+:\/\//i, '')}`
    } else if (key === 'http') {
      httpProxy = `http://${value.replace(/^[a-z0-9]+:\/\//i, '')}`
    } else if (key === 'https') {
      httpsProxy = `http://${value.replace(/^[a-z0-9]+:\/\//i, '')}`
    }
  }
  return { httpProxy, httpsProxy, socksProxy, noProxy, pac }
}

/**
 * Read the Windows per-user proxy configuration from the registry.
 * @returns normalized spec from {@link parseWindowsProxy}.
 * @throws when reg.exe is unavailable or the key cannot be read.
 */
export function readWindowsProxy() {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  const output = execFileSync('reg', ['query', key], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return parseWindowsProxy(output)
}

/**
 * Read the macOS system proxy configuration through `scutil --proxy`.
 * @returns normalized spec from {@link parseScutilProxy}.
 * @throws when scutil is unavailable.
 */
export function readMacosProxy() {
  const output = execFileSync('scutil', ['--proxy'], {
    encoding: 'utf8',
    timeout: 5000,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return parseScutilProxy(output)
}

/**
 * Build a normalized spec from proxy environment variables.
 * @param env - environment to read (defaults to process.env).
 * @returns spec or null when no usable variable is set.
 */
export function proxyFromEnv(env = process.env) {
  let httpProxy = env?.HTTP_PROXY || env?.http_proxy
  let httpsProxy = env?.HTTPS_PROXY || env?.https_proxy
  const noProxy = parseNoProxyList(env?.NO_PROXY ?? env?.no_proxy)
  let socksProxy

  // curl-style catch-all: honored only when the per-protocol vars are absent.
  const allProxy = env?.ALL_PROXY || env?.all_proxy
  if (allProxy && !httpProxy && !httpsProxy) {
    let scheme = ''
    try {
      scheme = new URL(allProxy).protocol.replace(/:$/, '').toLowerCase()
    } catch {
      scheme = ''
    }
    if (scheme === 'socks' || scheme === 'socks5' || scheme === 'socks5h') {
      socksProxy = normalizeProxyUrl(allProxy).url
    } else {
      httpProxy = allProxy
      httpsProxy = allProxy
    }
  }

  if (!httpProxy && !httpsProxy && !socksProxy) return null
  return { httpProxy, httpsProxy, socksProxy, noProxy, pac: false }
}

/**
 * Detect the proxy outbound traffic should follow: environment variables
 * first, then the platform store (Windows registry, macOS `scutil`).
 * @param options - `platform` and `env` overrides for tests.
 * @returns normalized spec with a `source`, or null when nothing is configured.
 */
export function detectSystemProxy(options = {}) {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env

  try {
    const detected = proxyFromEnv(env)
    if (detected) return { ...detected, source: 'environment' }
  } catch {
    // A malformed ALL_PROXY is not a usable system proxy.
  }

  if (platform === 'win32') {
    try {
      const detected = readWindowsProxy()
      if (detected.httpProxy || detected.httpsProxy || detected.socksProxy || detected.pac) {
        return { ...detected, source: 'windows' }
      }
    } catch {
      // Unreadable registry: fall through to "no system proxy".
    }
  }

  if (platform === 'darwin') {
    try {
      const detected = readMacosProxy()
      if (detected.httpProxy || detected.httpsProxy || detected.socksProxy || detected.pac) {
        return { ...detected, source: 'macos' }
      }
    } catch {
      // scutil unavailable: fall through.
    }
  }

  return null
}

/**
 * Windows environment variables are case-insensitive, so the upper- and
 * lower-case spellings are one variable there. POSIX keeps them distinct, so
 * both spellings are written and cleared together.
 */
const IS_WINDOWS = process.platform === 'win32'

/** Logical proxy variables, independent of spelling. */
const PROXY_ENV_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']
/** Bypass-list variable. */
const NO_PROXY_ENV_NAME = 'NO_PROXY'

/** Read one logical variable whatever spelling the environment uses. */
function readEnv(name) {
  const wanted = name.toLowerCase()
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === wanted) return process.env[key]
  }
  return undefined
}

/** Remove every spelling of one logical variable. */
function clearEnv(name) {
  const wanted = name.toLowerCase()
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === wanted) delete process.env[key]
  }
}

/** Write one logical variable in every spelling its platform keeps apart. */
function writeEnv(name, value) {
  clearEnv(name)
  process.env[name] = value
  if (!IS_WINDOWS) process.env[name.toLowerCase()] = value
}

/**
 * Owns exported proxy environment variables: takes one snapshot before the
 * first write, adopts operator values that appear mid-session, and restores
 * everything on demand.
 * @returns `{ sync(spec), restore() }`, where `spec` is
 * `{ proxy, noProxy, bypassLoopback }` or null to restore.
 */
export function createEnvManager() {
  let snapshot = null
  let exported = {}

  function restore() {
    if (!snapshot) return
    for (const name of [...PROXY_ENV_NAMES, NO_PROXY_ENV_NAME]) {
      const prior = snapshot[name]
      if (prior === null) clearEnv(name)
      else writeEnv(name, prior)
    }
    snapshot = null
    exported = {}
  }

  /** Preserve a value the operator set mid-session instead of clobbering it. */
  function adoptOperatorValue(next, name) {
    const live = readEnv(name)
    if (next[name] === null && live !== undefined && live !== exported[name]) next[name] = live
  }

  /**
   * Export the proxy route, or restore the pre-plugin environment.
   * @param spec - `{ proxy, noProxy, bypassLoopback }`, or null to restore.
   */
  function sync(spec) {
    if (!spec?.proxy) {
      restore()
      return
    }
    const next = snapshot ?? {
      ...Object.fromEntries(PROXY_ENV_NAMES.map((name) => [name, readEnv(name) ?? null])),
      [NO_PROXY_ENV_NAME]: readEnv(NO_PROXY_ENV_NAME) ?? null,
    }
    const noProxy = spec.bypassLoopback === false
      ? (spec.noProxy?.length ? spec.noProxy.join(',') : undefined)
      : mergeLoopbackNoProxy(spec.noProxy).join(',')

    for (const name of PROXY_ENV_NAMES) {
      adoptOperatorValue(next, name)
      if (next[name] !== null) continue
      writeEnv(name, spec.proxy)
      exported[name] = spec.proxy
    }

    adoptOperatorValue(next, NO_PROXY_ENV_NAME)
    if (next[NO_PROXY_ENV_NAME] === null) {
      if (noProxy) {
        writeEnv(NO_PROXY_ENV_NAME, noProxy)
        exported[NO_PROXY_ENV_NAME] = noProxy
      } else {
        clearEnv(NO_PROXY_ENV_NAME)
        delete exported[NO_PROXY_ENV_NAME]
      }
    }
    snapshot = next
  }

  /**
   * Build a shallow copy of `process.env` with our own exported proxy keys
   * stripped, so system-proxy detection never reads back what this plugin wrote
   * (without mutating live `process.env`).
   */
  function getProbeEnv() {
    const copy = { ...process.env }
    if (!snapshot) return copy
    for (const name of [...PROXY_ENV_NAMES, NO_PROXY_ENV_NAME]) {
      if (snapshot[name] !== null || exported[name] === undefined) continue
      const wanted = name.toLowerCase()
      for (const key of Object.keys(copy)) {
        if (key.toLowerCase() === wanted && copy[key] === exported[name]) delete copy[key]
      }
    }
    return copy
  }

  return { sync, restore, getProbeEnv }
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

  dispatch(options, handler) {
    const scoped = this.#storage.getStore()
    return (scoped ?? this.#fallback).dispatch(options, handler)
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

/** Gracefully retire a replaced dispatcher, then force-close leftovers. */
function retire(dispatcher, destroyMs = RETIRE_DESTROY_MS) {
  if (!dispatcher) return
  Promise.resolve(dispatcher.close?.()).catch(() => {})
  const timer = setTimeout(() => {
    Promise.resolve(dispatcher.destroy?.()).catch(() => {})
  }, destroyMs)
  timer.unref?.()
}

/** Stable fingerprint of a system proxy detection result for change tracking. */
function systemProxySignature(sys) {
  if (!sys) return 'none'
  if (sys.error) return `err:${sys.error.message ?? String(sys.error)}`
  const d = sys.detected
  if (!d) return 'empty'
  return JSON.stringify({
    source: d.source ?? null,
    http: d.httpProxy ?? null,
    https: d.httpsProxy ?? null,
    socks: d.socksProxy ?? null,
    noProxy: d.noProxy ?? [],
    pac: Boolean(d.pac),
  })
}

/** Classify a fetch/network failure from `testConnection` into a stable code. */
function classifyProbeError(error) {
  const cause = error?.cause
  const rawCode = String(cause?.code ?? error?.code ?? '')
  const msg = String(cause?.message ?? error?.message ?? 'network error')
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || rawCode === 'UND_ERR_CONNECT_TIMEOUT' || /timeout/i.test(msg)) {
    return { code: 'timeout', error: msg }
  }
  if (rawCode === 'ECONNREFUSED' || /ECONNREFUSED/i.test(msg)) {
    return { code: 'refused', error: msg }
  }
  if (rawCode === 'ENOTFOUND' || rawCode === 'EAI_AGAIN' || /ENOTFOUND|EAI_AGAIN/i.test(msg)) {
    return { code: 'dns', error: msg }
  }
  if (/407|proxy auth/i.test(msg)) {
    return { code: 'proxy-auth', error: msg }
  }
  return { code: 'network-error', error: msg }
}

/**
 * Create the switch engine: applies resolved sections (global + per-provider
 * overrides) to the global dispatcher and the exported environment, restoring
 * the pre-plugin state on dispose.
 * @param logger - Cordis logger, or null in tests.
 * @param options - optional `{ pollIntervalMs, detectSystemProxy }` overrides (useful in tests).
 * @returns `{ apply(section), restore(), getStatus(), refreshSystemProxy(), testConnection(opts), runForProvider(id, fn), wrapProviderStream(id, factory) }`.
 */
export function createEngine(logger, options = {}) {
  const pollIntervalMs = options.pollIntervalMs ?? SYSTEM_POLL_INTERVAL_MS
  const detectSystem = options.detectSystemProxy ?? detectSystemProxy
  let baseline
  let installedGlobal = null
  let installedScoped = null
  const providerStorage = new AsyncLocalStorage()
  let providerRoutes = new Map()
  const env = createEnvManager()
  let generation = 0
  let status = null
  let lastSection = null
  let lastNeedsSystem = false
  let lastSystemSignature = null
  let pollTimer = null
  let activeGlobalNoProxy = []
  let activeBypassLoopback = true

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
      try {
        refreshSystemProxy()
      } catch {
        // Never let a background poll throw uncaught errors.
      }
    }, pollIntervalMs)
    pollTimer.unref?.()
  }

  function publish(effective, code, detected, providerStatuses, combinedSystemNoProxy) {
    const manual = effective.mode === 'manual'
    const routed = code === 'applied'
    const http = manual ? effective.proxy : detected?.httpProxy ?? detected?.httpsProxy ?? detected?.socksProxy
    const https = manual ? effective.proxy : detected?.httpsProxy ?? detected?.httpProxy ?? detected?.socksProxy
    const socks = manual
      ? routed && normalizeProxyUrl(effective.proxy).protocol === 'socks5'
      : !detected?.httpProxy && !detected?.httpsProxy
    const activeNoProxy = manual
      ? effective.noProxy
      : (combinedSystemNoProxy ?? mergeNoProxyRules(detected?.noProxy, effective.noProxy))
    status = Object.freeze({
      ok: true,
      mode: effective.mode,
      code,
      route: routed ? (socks ? 'socks5' : 'http(s)') : 'direct',
      source: manual ? 'manual' : routed ? detected?.source ?? 'none' : 'none',
      httpEndpoint: routed && http ? redactProxyUrl(http) : null,
      httpsEndpoint: routed && https ? redactProxyUrl(https) : null,
      noProxyCount: activeNoProxy.length,
      bypassLoopback: effective.bypassLoopback,
      exportedEnv: Boolean(effective.exportEnv && routed && (manual || detected)),
      pac: Boolean(detected?.pac),
      providers: Object.freeze({ ...providerStatuses }),
      generation: ++generation,
      appliedAt: new Date().toISOString(),
    })
  }

  function retireProviders(routes) {
    for (const entry of routes.values()) retire(entry.dispatcher, RETIRE_PROVIDER_DESTROY_MS)
  }

  function teardown() {
    stopPolling()
    if (installedScoped || installedGlobal) {
      const retiredGlobal = installedGlobal
      installedGlobal = null
      installedScoped = null
      setGlobalDispatcher(baseline)
      retire(retiredGlobal, RETIRE_DESTROY_MS)
    }
    if (providerRoutes.size > 0) {
      const retiredProviders = providerRoutes
      providerRoutes = new Map()
      retireProviders(retiredProviders)
    }
  }

  function buildProviderRoutes(providers, userNoProxy, bypassLoopback, getSystemProxy) {
    const nextRoutes = new Map()
    const statuses = {}
    for (const [id, cfg] of Object.entries(providers)) {
      if (cfg.mode === 'direct') {
        nextRoutes.set(id, { dispatcher: new Agent(), noProxy: [] })
        statuses[id] = Object.freeze({
          mode: 'direct',
          code: 'direct',
          route: 'direct',
          source: 'provider',
          endpoint: null,
        })
        log('info', `dsh-proxy: provider "${id}" → direct`)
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
          const merged = { ...detected, noProxy: mergeNoProxyRules(detected.noProxy, userNoProxy) }
          const dispatcher = buildSystemDispatcher(merged, bypassLoopback)
          const url = detected.httpProxy ?? detected.httpsProxy ?? detected.socksProxy
          const socks = !detected.httpProxy && !detected.httpsProxy
          nextRoutes.set(id, { dispatcher, noProxy: merged.noProxy })
          statuses[id] = Object.freeze({
            mode: 'system',
            code: 'applied',
            route: socks ? 'socks5' : 'http(s)',
            source: detected.source ?? 'none',
            endpoint: url ? redactProxyUrl(url) : null,
          })
          log('info', `dsh-proxy: provider "${id}" → system ${detected.source} (${describe(merged)})`)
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
          const dispatcher = buildDispatcher({ proxy: normalized, noProxy: [], bypassLoopback })
          nextRoutes.set(id, { dispatcher, noProxy: [] })
          statuses[id] = Object.freeze({
            mode: 'manual',
            code: 'applied',
            route: protocol === 'socks5' ? 'socks5' : 'http(s)',
            source: 'manual',
            endpoint: redactProxyUrl(normalized),
          })
          log('info', `dsh-proxy: provider "${id}" → ${redactProxyUrl(normalized)}`)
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
    return { nextRoutes, statuses }
  }

  function probeSystemProxy() {
    try {
      return { detected: detectSystem({ env: env.getProbeEnv() }), error: null }
    } catch (error) {
      return { detected: null, error }
    }
  }

  function apply(section, precomputedSystem = null) {
    const effective = {
      mode: PROXY_MODES.includes(section?.mode) ? section.mode : 'direct',
      proxy: String(section?.proxy ?? '').trim(),
      noProxy: mergeNoProxyRules(section?.noProxy),
      exportEnv: section?.exportEnv !== false,
      bypassLoopback: section?.bypassLoopback !== false,
      providers: normalizeProviders(section?.providers),
    }
    lastSection = effective
    if (baseline === undefined) baseline = getGlobalDispatcher()

    const prevGlobal = installedGlobal
    const prevProviders = providerRoutes
    installedGlobal = null
    installedScoped = null
    providerRoutes = new Map()

    const needsSystem = effective.mode === 'system'
      || Object.values(effective.providers).some((entry) => entry.mode === 'system')
    lastNeedsSystem = needsSystem

    let cachedSystem = precomputedSystem
    const getSystemProxy = () => {
      if (cachedSystem) return cachedSystem
      cachedSystem = probeSystemProxy()
      return cachedSystem
    }

    let nextGlobal = null
    let globalCode = 'direct'
    let globalDetected = null
    let combinedSystemNoProxy = null
    let envSpec = null

    if (effective.mode === 'direct') {
      globalCode = 'direct'
      log('info', 'dsh-proxy: direct')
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
            combinedSystemNoProxy = mergeNoProxyRules(globalDetected.noProxy, effective.noProxy)
            const merged = { ...globalDetected, noProxy: combinedSystemNoProxy }
            nextGlobal = buildSystemDispatcher(merged, effective.bypassLoopback)
            globalCode = 'applied'
            if (effective.exportEnv) {
              envSpec = {
                proxy: globalDetected.httpProxy ?? globalDetected.httpsProxy ?? globalDetected.socksProxy,
                noProxy: combinedSystemNoProxy,
                bypassLoopback: effective.bypassLoopback,
              }
            }
            log('info', `dsh-proxy: following the ${globalDetected.source} proxy (${describe(merged)})`)
          } catch (error) {
            globalCode = 'system-apply-error'
            log('error', `dsh-proxy: cannot follow the system proxy, staying direct — ${error.message}`)
          }
        }
      }
    } else if (!effective.proxy) {
      globalCode = 'manual-missing'
      log('error', 'dsh-proxy: manual mode without a proxy URL — staying direct')
    } else {
      try {
        const { url: normalized } = normalizeProxyUrl(effective.proxy)
        effective.proxy = normalized
        nextGlobal = buildDispatcher(effective)
        globalCode = 'applied'
        if (effective.exportEnv) envSpec = effective
        const rules = effective.noProxy.length ? `, noProxy ${effective.noProxy.length} rule(s)` : ''
        log('info', `dsh-proxy: routing global fetch via ${redactProxyUrl(normalized)}${rules}`)
      } catch (error) {
        globalCode = 'manual-apply-error'
        log('error', `dsh-proxy: invalid configuration, staying direct — ${error.message}`)
      }
    }

    const { nextRoutes, statuses } = buildProviderRoutes(
      effective.providers,
      effective.noProxy,
      effective.bypassLoopback,
      getSystemProxy,
    )

    lastSystemSignature = needsSystem ? systemProxySignature(getSystemProxy()) : null
    ensurePolling(needsSystem)

    providerRoutes = nextRoutes
    installedGlobal = nextGlobal
    activeBypassLoopback = effective.bypassLoopback
    activeGlobalNoProxy = effective.mode === 'system'
      ? (combinedSystemNoProxy ?? effective.noProxy)
      : effective.noProxy

    if (nextGlobal || nextRoutes.size > 0) {
      installedScoped = new ScopedDispatcher(providerStorage, nextGlobal ?? baseline)
      setGlobalDispatcher(installedScoped)
    } else {
      setGlobalDispatcher(baseline)
    }

    if (envSpec) env.sync(envSpec)
    else env.restore()

    retire(prevGlobal, RETIRE_DESTROY_MS)
    retireProviders(prevProviders)

    publish(effective, globalCode, globalDetected, statuses, combinedSystemNoProxy)
  }

  /**
   * Re-read the OS/environment system proxy when system mode is active and
   * re-apply routing only if the detected settings changed.
   */
  function refreshSystemProxy() {
    if (!lastSection || !lastNeedsSystem) return { changed: false, status: getStatus() }
    const nextSys = probeSystemProxy()
    const nextSig = systemProxySignature(nextSys)
    if (nextSig === lastSystemSignature) return { changed: false, status: getStatus() }
    log('info', 'dsh-proxy: detected system proxy change, re-applying route')
    apply(lastSection, nextSys)
    return { changed: true, status: getStatus() }
  }

  /**
   * Probe outbound connectivity through either the global route or a specific
   * provider's active override.
   * @param probeOptions - `{ provider, url, method, acceptAnyHttp, timeoutMs }`.
   */
  async function testConnection(probeOptions = {}) {
    const providerId = probeOptions.provider ? String(probeOptions.provider).trim() : ''
    const targetUrl = String(probeOptions.url || DEFAULT_TEST_URL)
    const method = probeOptions.method || (probeOptions.acceptAnyHttp ? 'HEAD' : 'GET')
    const acceptAnyHttp = Boolean(probeOptions.acceptAnyHttp)
    const timeoutMs = Number(probeOptions.timeoutMs) > 0 ? Number(probeOptions.timeoutMs) : DEFAULT_TEST_TIMEOUT_MS

    const providerStat = providerId ? status?.providers?.[providerId] : null
    const providerEntry = providerId ? providerRoutes.get(providerId) : undefined
    const usingProviderOverride = Boolean(providerEntry)
    let route = usingProviderOverride ? (providerStat?.route ?? 'direct') : (status?.route ?? 'direct')
    let endpoint = usingProviderOverride
      ? (providerStat?.endpoint ?? null)
      : (status?.httpEndpoint ?? status?.httpsEndpoint ?? null)
    let bypassed = false

    if (route !== 'direct') {
      const parts = originParts(targetUrl)
      const rules = usingProviderOverride ? (providerEntry?.noProxy ?? []) : activeGlobalNoProxy
      if (parts !== null && ((activeBypassLoopback && isLoopbackHostname(parts.hostname)) || matchesNoProxy(parts.hostname, parts.port, rules))) {
        route = 'direct'
        endpoint = null
        bypassed = true
      }
    }

    const started = Date.now()
    try {
      const exec = () => fetch(targetUrl, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })
      const response = usingProviderOverride ? await runForProvider(providerId, exec) : await exec()
      const latencyMs = Date.now() - started
      try {
        await response.body?.cancel?.()
      } catch {
        // Ignore body cancellation errors.
      }
      if (response.status === 407) {
        return {
          ok: false,
          code: 'proxy-auth',
          status: 407,
          latencyMs,
          target: targetUrl,
          route,
          endpoint,
          bypassed,
          error: 'HTTP 407 Proxy Authentication Required',
        }
      }
      const ok = acceptAnyHttp ? response.status > 0 : (response.status >= 200 && response.status < 400)
      return {
        ok,
        code: ok ? 'ok' : 'http-error',
        status: response.status,
        latencyMs,
        target: targetUrl,
        route,
        endpoint,
        bypassed,
        error: ok ? null : `HTTP ${response.status}`,
      }
    } catch (error) {
      const latencyMs = Date.now() - started
      const classified = classifyProbeError(error)
      return {
        ok: false,
        code: classified.code,
        status: classified.code === 'proxy-auth' ? 407 : null,
        latencyMs,
        target: targetUrl,
        route,
        endpoint,
        bypassed,
        error: classified.error,
      }
    }
  }

  /** Run a sync or async callback under a provider's override dispatcher (if any). */
  function runForProvider(providerId, fn) {
    const entry = providerId ? providerRoutes.get(String(providerId)) : undefined
    if (!entry) return fn()
    return providerStorage.run(entry.dispatcher, fn)
  }

  /** Wrap an AsyncIterable stream factory under a provider's override dispatcher (if any). */
  function wrapProviderStream(providerId, factory) {
    const entry = providerId ? providerRoutes.get(String(providerId)) : undefined
    if (!entry) return factory()
    const { dispatcher } = entry
    return {
      [Symbol.asyncIterator]() {
        let iterator
        const ensure = () => {
          if (!iterator) iterator = providerStorage.run(dispatcher, () => factory()[Symbol.asyncIterator]())
          return iterator
        }
        return {
          next: (...args) => providerStorage.run(dispatcher, () => ensure().next(...args)),
          return: (value) => providerStorage.run(dispatcher, async () => {
            if (!iterator?.return) return { done: true, value }
            return await iterator.return(value)
          }),
          throw: (error) => providerStorage.run(dispatcher, async () => {
            if (!iterator?.throw) throw error
            return await iterator.throw(error)
          }),
        }
      },
    }
  }

  function getStatus() {
    return status ? { ...status, providers: { ...status.providers } } : null
  }

  function restore() {
    lastSection = null
    lastNeedsSystem = false
    lastSystemSignature = null
    teardown()
    env.restore()
  }

  return {
    apply,
    restore,
    getStatus,
    refreshSystemProxy,
    testConnection,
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