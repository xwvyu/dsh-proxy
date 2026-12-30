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
import { execFile, execFileSync } from 'node:child_process'
import dc from 'node:diagnostics_channel'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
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

/** Routing policies for global proxied traffic: `bypass` (default) or `only` (allowlist). */
export const ROUTING_POLICIES = ['bypass', 'only']

/** Loopback hosts exported to NO_PROXY by default when `bypassLoopback` is on. */
export const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1']

/** Default loopback rules used for routing when `loopbackRules` is empty. */
export const DEFAULT_LOOPBACK_RULES = ['localhost', '127.0.0.0/8', '::1', '0.0.0.0']

/** Private LAN ranges and mDNS suffix exported to NO_PROXY by default when `bypassLan` is on. */
export const LAN_NO_PROXY = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '*.local']

/** Default LAN / link-local rules used for routing when `lanRules` is empty. */
export const DEFAULT_LAN_RULES = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  'fc00::/7',
  'fe80::/10',
  '*.local',
]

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
export const SYSTEM_POLL_INTERVAL_MS = 5_000
/** Default interval for proactive local TCP liveness checks while a proxy endpoint is configured. */
export const LIVENESS_POLL_INTERVAL_MS = 2_500
/** Maximum outbound request route records retained in the in-memory ring buffer. */
export const MAX_REQUEST_LOG_ENTRIES = 80
/** Default lightweight connectivity probe URL for Test Connection. */
export const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204'
/** Default timeout for Test Connection probes. */
const DEFAULT_TEST_TIMEOUT_MS = 8_000

/**
 * Multi-tier exit IP & geolocation probe endpoints (zero API keys):
 * 1. ipinfo.io/json — fast, returns country + city + ASN/org
 * 2. api.ip.sb/geoip — rich fallback if ipinfo rate-limits (429)
 * 3. cloudflare.com/cdn-cgi/trace — ultra-reliable global anycast fallback
 */
export const EXIT_PROBE_ENDPOINTS = [
  { id: 'ipinfo', url: 'https://ipinfo.io/json', format: 'ipinfo' },
  { id: 'ipsb', url: 'https://api.ip.sb/geoip', format: 'ipsb' },
  { id: 'cloudflare', url: 'https://www.cloudflare.com/cdn-cgi/trace', format: 'cloudflare' },
]

/**
 * Normalize a raw `providers` map into `{ [id]: { mode, proxy, testUrl } }`.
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
    const rawTestUrl = entry.testUrl && typeof entry.testUrl.get === 'function' ? entry.testUrl.get() : entry.testUrl
    const mode = PROVIDER_MODES.includes(rawMode) ? rawMode : 'inherit'
    const testUrl = String(rawTestUrl ?? '').trim()
    if (mode === 'inherit' && !testUrl) continue
    result[id] = {
      mode,
      proxy: String(rawProxy ?? '').trim(),
      ...(testUrl ? { testUrl } : {}),
    }
  }
  return result
}

/**
 * Normalize a raw `presets` list into unique, trimmed proxy URL strings.
 */
export function normalizePresets(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const result = []
  for (const item of raw) {
    const text = String(item ?? '').trim()
    if (!text) continue
    let normalized = text
    try {
      normalized = normalizeProxyUrl(text).url
    } catch {
      continue
    }
    if (seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
  }
  return result
}

/**
 * Normalize a raw `exitProbes` list into unique http(s) URL strings.
 * Bare host/paths are auto-prefixed with `https://`.
 */
export function normalizeExitProbes(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const result = []
  for (const item of raw) {
    let text = String(item ?? '').trim()
    if (!text) continue
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `https://${text}`
    let parsed
    try {
      parsed = new URL(text)
    } catch {
      continue
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) continue
    const href = parsed.href
    if (seen.has(href)) continue
    seen.add(href)
    result.push(href)
  }
  return result
}

/** Map a list of custom exit-IP probe URLs into endpoint specs (empty = built-in defaults). */
export function resolveExitEndpoints(customUrls) {
  const normalized = normalizeExitProbes(customUrls)
  if (normalized.length === 0) return EXIT_PROBE_ENDPOINTS
  return normalized.map((url) => {
    const builtin = EXIT_PROBE_ENDPOINTS.find((ep) => ep.url === url)
    if (builtin) return builtin
    let host = url
    try { host = new URL(url).hostname } catch {}
    const format = url.includes('/cdn-cgi/trace')
      ? 'cloudflare'
      : (host === 'ipinfo.io' && !url.endsWith('/ip'))
        ? 'ipinfo'
        : host === 'api.ip.sb'
          ? 'ipsb'
          : 'auto'
    return { id: host, url, format }
  })
}

/**
 * Resolve a Config instance or a plain config object into the section the
 * engine consumes. Volatile fields arrive as live references with `get()`.
 * @param config - entry config.
 * @returns `{ mode, proxy, noProxy, exportEnv, bypassLoopback, bypassLan, detectExitIp, exitProbes, presets, providers }`.
 */
export function readSection(config) {
  const read = (field, fallback) => {
    const raw = config?.[field]
    const value = raw && typeof raw.get === 'function' ? raw.get() : raw
    return value === undefined ? fallback : value
  }
  const mode = read('mode', 'direct')
  const noProxy = read('noProxy', [])
  const routingPolicy = read('routingPolicy', 'bypass')
  const proxyHosts = read('proxyHosts', [])
  const loopbackRules = read('loopbackRules', [])
  const lanRules = read('lanRules', [])
  const exitProbes = read('exitProbes', [])
  const providers = read('providers', {})
  const presets = read('presets', [])
  return {
    mode: PROXY_MODES.includes(mode) ? mode : 'direct',
    proxy: String(read('proxy', '') ?? ''),
    noProxy: Array.isArray(noProxy) ? noProxy.map(String) : [],
    routingPolicy: ROUTING_POLICIES.includes(routingPolicy) ? routingPolicy : 'bypass',
    proxyHosts: mergeNoProxyRules(Array.isArray(proxyHosts) ? proxyHosts : []),
    exportEnv: read('exportEnv', true) !== false,
    fallbackDirect: read('fallbackDirect', true) !== false,
    agentTools: read('agentTools', true) !== false,
    bypassLoopback: read('bypassLoopback', true) !== false,
    loopbackRules: mergeNoProxyRules(Array.isArray(loopbackRules) ? loopbackRules : []),
    bypassLan: read('bypassLan', true) !== false,
    lanRules: mergeNoProxyRules(Array.isArray(lanRules) ? lanRules : []),
    detectExitIp: read('detectExitIp', true) !== false,
    exitProbes: normalizeExitProbes(exitProbes),
    presets: normalizePresets(presets),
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
 * Parse a strict IPv4 dotted-quad into an unsigned 32-bit integer, or null.
 * @param host - hostname or IPv4 string.
 * @returns uint32 or null.
 */
export function parseIpv4(host) {
  const text = String(host ?? '').trim()
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) return null
  const parts = text.split('.')
  let value = 0
  for (const part of parts) {
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    value = ((value << 8) | octet) >>> 0
  }
  return value
}

/**
 * Parse an IPv6 address (with optional `::` compression, brackets, or trailing
 * IPv4-mapped quad) into an unsigned 128-bit BigInt, or null.
 * @param host - hostname or IPv6 literal.
 * @returns uint128 BigInt or null.
 */
export function parseIpv6(host) {
  let text = String(host ?? '').trim().toLowerCase().replace(/^\[(.+)\]$/, '$1')
  const zone = text.indexOf('%')
  if (zone !== -1) text = text.slice(0, zone)
  if (!text || !text.includes(':')) return null

  const parts = text.split('::')
  if (parts.length > 2) return null

  const expand = (segment, allowIpv4Tail) => {
    if (!segment) return []
    const items = segment.split(':')
    const out = []
    for (let i = 0; i < items.length; i += 1) {
      const token = items[i]
      if (token.includes('.')) {
        if (!allowIpv4Tail || i !== items.length - 1) return null
        const v4 = parseIpv4(token)
        if (v4 === null) return null
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }

  const head = expand(parts[0], parts.length === 1)
  if (head === null) return null
  let groups
  if (parts.length === 1) {
    if (head.length !== 8) return null
    groups = head
  } else {
    const tail = expand(parts[1], true)
    if (tail === null) return null
    const missing = 8 - (head.length + tail.length)
    if (missing < 1) return null
    groups = [...head, ...new Array(missing).fill(0), ...tail]
  }

  let value = 0n
  for (const g of groups) value = (value << 16n) | BigInt(g)
  return value
}

/**
 * Whether `hostname` matches an IPv6 CIDR rule such as `fc00::/7` or `fe80::/10`.
 * @param hostname - request host.
 * @param cidr - IPv6 CIDR pattern.
 * @returns true when `hostname` is an IPv6 address within the CIDR range.
 */
export function matchesIpv6Cidr(hostname, cidr) {
  const ip = parseIpv6(hostname)
  if (ip === null) return false
  const slash = String(cidr ?? '').indexOf('/')
  if (slash === -1) return false
  const rawNet = cidr.slice(0, slash).trim()
  const rawPrefix = cidr.slice(slash + 1).trim()
  if (!/^\d{1,3}$/.test(rawPrefix)) return false
  const prefix = Number(rawPrefix)
  if (prefix < 0 || prefix > 128) return false
  const net = parseIpv6(rawNet)
  if (net === null) return false
  if (prefix === 0) return true
  const shift = BigInt(128 - prefix)
  return (ip >> shift) === (net >> shift)
}

/**
 * Parse an IPv4 literal or IPv4-mapped IPv6 literal (`::ffff:192.168.1.1` or
 * WHATWG-normalized `::ffff:c0a8:101`) into an unsigned 32-bit integer, or null.
 */
function parseIpv4OrMapped(raw) {
  let clean = String(raw ?? '').trim().toLowerCase().replace(/^\[(.+)\]$/, '$1')
  if (!clean) return null
  if (clean.endsWith('.') && !clean.endsWith('..')) clean = clean.slice(0, -1)
  const direct = parseIpv4(clean)
  if (direct !== null) return direct
  if (clean.startsWith('::ffff:')) {
    const tail = clean.slice(7)
    const mappedV4 = parseIpv4(tail)
    if (mappedV4 !== null) return mappedV4
  }
  if (clean.includes(':')) {
    const v6 = parseIpv6(clean)
    if (v6 !== null && (v6 >> 32n) === 0xffffn) {
      return Number(v6 & 0xffffffffn)
    }
  }
  return null
}

/**
 * Whether `hostname` matches an IPv4 CIDR rule (supports both full `a.b.c.d/n`
 * and macOS shorthand like `169.254/16` or `10/8`, as well as IPv4-mapped IPv6
 * literals like `::ffff:192.168.1.5` or `::ffff:c0a8:105`).
 * @param hostname - request host.
 * @param cidr - CIDR pattern.
 * @returns true when `hostname` is an IPv4 address within the CIDR range.
 */
export function matchesIpv4Cidr(hostname, cidr) {
  const ip = parseIpv4OrMapped(hostname)
  if (ip === null) return false
  const slash = String(cidr ?? '').indexOf('/')
  if (slash === -1) return false
  const rawNet = cidr.slice(0, slash).trim()
  const rawPrefix = cidr.slice(slash + 1).trim()
  if (!/^\d{1,2}$/.test(rawPrefix)) return false
  const prefix = Number(rawPrefix)
  if (prefix < 0 || prefix > 32) return false
  const octets = rawNet.split('.')
  if (octets.length < 1 || octets.length > 4) return false
  while (octets.length < 4) octets.push('0')
  const net = parseIpv4(octets.join('.'))
  if (net === null) return false
  if (prefix === 0) return true
  const mask = (~0 << (32 - prefix)) >>> 0
  return ((ip & mask) >>> 0) === ((net & mask) >>> 0)
}

/**
 * Whether `hostname` is a loopback literal: `localhost`, any 127.0.0.0/8
 * address (including IPv4-mapped IPv6 `::ffff:127.0.0.1` / `::ffff:7f00:1`),
 * `::1` (compressed or uncompressed), or the this-host address 0.0.0.0.
 * @param hostname - request host (FQDN or IP literal, brackets tolerated).
 * @returns true when the host is loopback.
 */
export function isLoopbackHostname(hostname) {
  let host = String(hostname ?? '').toLowerCase().replace(/^\[(.+)\]$/, '$1')
  if (!host) return false
  if (host.endsWith('.') && !host.endsWith('..')) host = host.slice(0, -1)
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true
  const v4 = parseIpv4OrMapped(host)
  if (v4 !== null) {
    return ((v4 >>> 24) & 0xff) === 127 || v4 === 0
  }
  if (host.includes(':')) {
    const v6 = parseIpv6(host)
    if (v6 === 1n) return true
  }
  return false
}

/**
 * Whether `hostname` is a private LAN / link-local address or `.local` mDNS host:
 * RFC 1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), IPv4 link-local
 * (`169.254.0.0/16`), IPv6 ULA (`fc00::/7`), IPv6 link-local (`fe80::/10`),
 * IPv4-mapped LAN IPv6 (`::ffff:192.168.x.x` / `::ffff:c0a8:xxxx`), or `*.local`.
 * @param hostname - request host.
 * @returns true when the host is a LAN / link-local address.
 */
export function isLanHostname(hostname) {
  let host = String(hostname ?? '').toLowerCase().replace(/^\[(.+)\]$/, '$1')
  if (!host) return false
  if (host.endsWith('.') && !host.endsWith('..')) host = host.slice(0, -1)
  if (host.endsWith('.local') && host.length > 6) return true
  const ip = parseIpv4OrMapped(host)
  if (ip !== null) {
    const first = (ip >>> 24) & 0xff
    const second = (ip >>> 16) & 0xff
    if (first === 10) return true
    if (first === 172 && second >= 16 && second <= 31) return true
    if (first === 192 && second === 168) return true
    if (first === 169 && second === 254) return true
    return false
  }
  if (host.includes(':')) {
    const firstHextet = host.split(':')[0]
    if (/^f[cd][0-9a-f]{2}$/.test(firstHextet)) return true
    if (/^fe[89ab][0-9a-f]$/.test(firstHextet)) return true
  }
  return false
}

/**
 * Whether a host/port should default to `http://` when no scheme is supplied:
 * matches built-in loopback/LAN ranges, single-label intranet hostnames, or any
 * user-configured custom `loopbackRules` / `lanRules`.
 */
export function isLocalOrLanProbeHost(hostname, port = null, loopbackRules = [], lanRules = []) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[(.+)\]$/, '$1')
  if (!host) return false
  if (isLoopbackHostname(host) || isLanHostname(host)) return true
  if (!host.includes('.') && !host.includes(':')) return true
  const customRules = [
    ...(Array.isArray(loopbackRules) ? loopbackRules : []),
    ...(Array.isArray(lanRules) ? lanRules : []),
  ]
  if (customRules.length > 0 && matchesNoProxy(host, port, customRules)) return true
  return false
}

/**
 * Normalize an http(s) probe URL. Explicit `http://` / `https://` schemes are
 * preserved; bare hosts default to `http://` when matching loopback, LAN,
 * single-label intranet hosts, or user-added `loopbackRules` / `lanRules`, and
 * `https://` for public hosts.
 */
export function normalizeProbeUrl(raw, options = {}) {
  let text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return null
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) {
    let scheme = 'https://'
    try {
      const probe = new URL(`https://${text}`)
      const portNum = probe.port ? Number(probe.port) : null
      if (isLocalOrLanProbeHost(probe.hostname, portNum, options?.loopbackRules, options?.lanRules)) {
        scheme = 'http://'
      }
    } catch {
      // Fall through to full URL validation below.
    }
    text = `${scheme}${text}`
  }
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return parsed.href
  } catch {
    return null
  }
}

/** Whether an inherited OS bypass rule represents a loopback range/host. */
function isSystemLoopbackRule(rawRule) {
  let r = String(rawRule ?? '').trim().toLowerCase()
  if (!r) return false
  if (r.startsWith('[') && r.endsWith(']')) r = r.slice(1, -1)
  if (r.startsWith('*.')) r = r.slice(2)
  else if (r.startsWith('.')) r = r.slice(1)
  if (r.endsWith('.')) r = r.slice(0, -1)
  if (r === 'localhost' || r === '::1' || r === '0.0.0.0' || r === '127.*' || r === '127.0.0.1' || r === '127.0.0.0/8' || r === '127/8') {
    return true
  }
  if (/^127\.\d{1,3}(?:\.\d{1,3}){0,2}(?:\.\*|\/\d{1,2})?$/.test(r)) return true
  if (r === '::1/128') return true
  return false
}

/** Whether an inherited OS bypass rule represents a private LAN / link-local / mDNS range. */
function isSystemLanRule(rawRule) {
  let r = String(rawRule ?? '').trim().toLowerCase()
  if (!r) return false
  if (r === '<local>') return true
  if (r.startsWith('[') && r.endsWith(']')) r = r.slice(1, -1)
  if (r === '*.local' || r === '.local' || r === 'local') return true
  if (r === '10.*' || r === '10/8' || r === '10.0.0.0/8') return true
  if (r === '192.168.*' || r === '192.168/16' || r === '192.168.0.0/16') return true
  if (r === '169.254.*' || r === '169.254/16' || r === '169.254.0.0/16') return true
  if (/^172\.(?:1[6-9]|2\d|3[01])\.(?:\*|0\.0\/12|\d{1,3}\.\*)$/.test(r)) return true
  if (r === '172.16.0.0/12' || r === '172.16/12') return true
  if (/^10\.\d{1,3}(?:\.\d{1,3}){0,2}(?:\.\*|\/\d{1,2})?$/.test(r)) return true
  if (/^192\.168\.\d{1,3}(?:\.\*|\/\d{1,2})?$/.test(r)) return true
  if (/^169\.254\.\d{1,3}(?:\.\*|\/\d{1,2})?$/.test(r)) return true
  if (/^f[cd][0-9a-f]{2}:/i.test(r) || /^fe[89ab][0-9a-f]:/i.test(r)) return true
  return false
}

/**
 * Filter OS-inherited `ProxyOverride` / `noProxy` entries so turning off
 * `bypassLoopback`/`bypassLan` OR providing custom `loopbackRules`/`lanRules`
 * genuinely takes effect in `system` mode instead of being silently overridden
 * by Windows/macOS default bypass lists. Explicit user `noProxy` entries are
 * merged separately and never filtered.
 */
export function filterSystemNoProxy(
  systemRules,
  bypassLoopback = true,
  bypassLan = true,
  hasCustomLoopback = false,
  hasCustomLan = false,
) {
  const list = mergeNoProxyRules(systemRules)
  const dropLoopback = !bypassLoopback || hasCustomLoopback
  const dropLan = !bypassLan || hasCustomLan
  if (!dropLoopback && !dropLan) return list
  return list.filter((rule) => {
    if (dropLoopback && isSystemLoopbackRule(rule)) return false
    if (dropLan && isSystemLanRule(rule)) return false
    return true
  })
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

/** Pre-parse an IPv4 CIDR string (`a.b.c.d/n` or shorthand `169.254/16`) into `{ maskedNet, mask }`, or null. */
function parseIpv4CidrSpec(cidr) {
  const slash = String(cidr ?? '').indexOf('/')
  if (slash === -1) return null
  const rawNet = cidr.slice(0, slash).trim()
  const rawPrefix = cidr.slice(slash + 1).trim()
  if (!/^\d{1,2}$/.test(rawPrefix)) return null
  const prefix = Number(rawPrefix)
  if (prefix < 0 || prefix > 32) return null
  const octets = rawNet.split('.')
  if (octets.length < 1 || octets.length > 4) return null
  while (octets.length < 4) octets.push('0')
  const net = parseIpv4(octets.join('.'))
  if (net === null) return null
  const mask = prefix === 0 ? 0 : ((~0 << (32 - prefix)) >>> 0)
  return { maskedNet: (net & mask) >>> 0, mask }
}

/** Pre-parse an IPv6 CIDR string (`fc00::/7`) into `{ shiftedNet, shift, matchAll }`, or null. */
function parseIpv6CidrSpec(cidr) {
  const slash = String(cidr ?? '').indexOf('/')
  if (slash === -1) return null
  const rawNet = cidr.slice(0, slash).trim()
  const rawPrefix = cidr.slice(slash + 1).trim()
  if (!/^\d{1,3}$/.test(rawPrefix)) return null
  const prefix = Number(rawPrefix)
  if (prefix < 0 || prefix > 128) return null
  const net = parseIpv6(rawNet)
  if (net === null) return null
  if (prefix === 0) return { shiftedNet: 0n, shift: 128n, matchAll: true }
  const shift = BigInt(128 - prefix)
  return { shiftedNet: net >> shift, shift, matchAll: false }
}

/** WeakMap cache for repeated `matchesNoProxy` calls passing the same rule array reference. */
const COMPILED_RULES_CACHE = new WeakMap()

/**
 * Pre-compile a bypass rule list into fast O(1)/numeric matchers so hot-path
 * `RoutingDispatcher.dispatch()` avoids per-request string splitting and CIDR
 * re-parsing.
 * @param rules - raw bypass rules.
 * @returns compiled matcher object, or null when empty.
 */
export function compileNoProxyRules(rules) {
  if (!rules?.length) return null
  let matchAll = false
  let matchAllRule = null
  let matchLocal = false
  let matchLocalRule = null
  const domainRules = new Map()
  const portDomainRules = new Map()
  const ipv4Cidrs = []
  const ipv6Cidrs = []
  const ipv6Exact = []
  const prefixWildcards = []
  const suffixWildcards = []

  for (const rawRule of rules) {
    const raw = String(rawRule ?? '').trim()
    const rule = raw.toLowerCase()
    if (!rule) continue
    if (rule === '*') {
      matchAll = true
      matchAllRule = raw
      break
    }
    if (rule === '<local>') {
      matchLocal = true
      matchLocalRule = raw
      continue
    }
    let candidate = rule
    let rulePort = null
    if (candidate.startsWith('[')) {
      const closeBracket = candidate.indexOf(']')
      if (closeBracket !== -1) {
        const after = candidate.slice(closeBracket + 1)
        if (after.startsWith(':')) {
          rulePort = after.slice(1)
          candidate = candidate.slice(1, closeBracket)
        } else if (!after) {
          candidate = candidate.slice(1, closeBracket)
        }
      }
    } else {
      const colon = rule.lastIndexOf(':')
      if (colon !== -1 && rule.indexOf(':') === colon) {
        candidate = rule.slice(0, colon)
        rulePort = rule.slice(colon + 1)
      }
    }
    if (candidate.startsWith('*.')) candidate = candidate.slice(2)
    if (candidate.startsWith('.')) candidate = candidate.slice(1)
    if (candidate.endsWith('.')) candidate = candidate.slice(0, -1)
    if (!candidate) continue

    let portNum = null
    if (rulePort !== null && rulePort !== '*') {
      if (!/^\d{1,5}$/.test(rulePort)) continue
      const parsedPort = Number(rulePort)
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) continue
      portNum = parsedPort
    }

    if (candidate.includes('/') && !candidate.includes('*')) {
      if (candidate.includes(':')) {
        const spec = parseIpv6CidrSpec(candidate)
        if (spec) ipv6Cidrs.push({ ...spec, port: portNum, rule: raw })
      } else {
        const spec = parseIpv4CidrSpec(candidate)
        if (spec) ipv4Cidrs.push({ ...spec, port: portNum, rule: raw })
      }
      continue
    }

    if (candidate.includes(':') && !candidate.includes('*')) {
      const v6 = parseIpv6(candidate)
      if (v6 !== null) {
        ipv6Exact.push({ addr: v6, port: portNum, rule: raw })
        continue
      }
    }

    if (candidate.startsWith('*')) {
      suffixWildcards.push({ suffix: candidate.slice(1), port: portNum, rule: raw })
      continue
    }

    if (candidate.endsWith('*')) {
      prefixWildcards.push({ prefix: candidate.slice(0, -1), port: portNum, rule: raw })
      continue
    }

    // Bare IPv4 literals also match IPv4-mapped IPv6 literals (::ffff:a.b.c.d / ::ffff:xxxx:yyyy).
    const bareV4 = parseIpv4(candidate)
    if (bareV4 !== null) {
      ipv4Cidrs.push({ mask: 0xffffffff >>> 0, maskedNet: bareV4, port: portNum, rule: raw })
      continue
    }

    if (portNum === null) {
      if (!domainRules.has(candidate)) domainRules.set(candidate, raw)
    } else {
      let ruleBucket = portDomainRules.get(portNum)
      if (!ruleBucket) {
        ruleBucket = new Map()
        portDomainRules.set(portNum, ruleBucket)
      }
      if (!ruleBucket.has(candidate)) ruleBucket.set(candidate, raw)
    }
  }

  return {
    matchAll,
    matchAllRule,
    matchLocal,
    matchLocalRule,
    // Zero-allocation alias to `domainRules` (Map.has matches Set.has for callers/tests).
    domains: domainRules,
    domainRules,
    portDomainRules,
    ipv4Cidrs,
    ipv6Cidrs,
    ipv6Exact,
    prefixWildcards,
    suffixWildcards,
  }
}

/** Find the original rule string in `domainMap` matching `host` directly or on a dot boundary. */
function findDomainMapRule(host, domainMap) {
  if (!domainMap || domainMap.size === 0) return null
  const exact = domainMap.get(host)
  if (exact !== undefined) return exact
  let dot = host.indexOf('.')
  while (dot !== -1) {
    const hit = domainMap.get(host.slice(dot + 1))
    if (hit !== undefined) return hit
    dot = host.indexOf('.', dot + 1)
  }
  return null
}

/**
 * Match normalized lowercase `host` and numeric `portNumber` against a compiled
 * rule set and return the exact matched rule string, or `null` when none matched.
 */
export function matchCompiledNoProxyRule(rawHost, portNumber, compiled) {
  if (!compiled) return null
  if (compiled.matchAll) return compiled.matchAllRule ?? '*'
  let host = rawHost
  if (host.endsWith('.') && !host.endsWith('..')) host = host.slice(0, -1)
  if (compiled.matchLocal && !host.includes('.') && !host.includes(':')) return compiled.matchLocalRule ?? '<local>'
  const domHit = findDomainMapRule(host, compiled.domainRules)
  if (domHit !== null) return domHit
  if (portNumber !== null && compiled.portDomainRules.size > 0) {
    const portHit = findDomainMapRule(host, compiled.portDomainRules.get(portNumber))
    if (portHit !== null) return portHit
  }

  if (compiled.ipv4Cidrs.length > 0) {
    const v4 = parseIpv4OrMapped(host)
    if (v4 !== null) {
      for (const spec of compiled.ipv4Cidrs) {
        if (spec.port !== null && spec.port !== portNumber) continue
        if (spec.mask === 0 || ((v4 & spec.mask) >>> 0) === spec.maskedNet) return spec.rule
      }
    }
  }

  if (compiled.ipv6Cidrs.length > 0 || compiled.ipv6Exact.length > 0) {
    if (host.includes(':')) {
      const v6 = parseIpv6(host)
      if (v6 !== null) {
        for (const item of compiled.ipv6Exact) {
          if (item.port !== null && item.port !== portNumber) continue
          if (v6 === item.addr) return item.rule
        }
        for (const spec of compiled.ipv6Cidrs) {
          if (spec.port !== null && spec.port !== portNumber) continue
          if (spec.matchAll || (v6 >> spec.shift) === spec.shiftedNet) return spec.rule
        }
      }
    }
  }

  for (const item of compiled.prefixWildcards) {
    if (item.port !== null && item.port !== portNumber) continue
    if (host.startsWith(item.prefix)) return item.rule
  }

  for (const item of compiled.suffixWildcards) {
    if (item.port !== null && item.port !== portNumber) continue
    if (host.endsWith(item.suffix)) return item.rule
  }

  return null
}

/** Match normalized lowercase `host` and numeric `portNumber` against a compiled rule set. */
function matchesCompiledNoProxy(host, portNumber, compiled) {
  return matchCompiledNoProxyRule(host, portNumber, compiled) !== null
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
  let compiled = COMPILED_RULES_CACHE.get(rules)
  if (compiled === undefined) {
    compiled = compileNoProxyRules(rules)
    COMPILED_RULES_CACHE.set(rules, compiled)
  }
  const host = String(hostname).toLowerCase().replace(/^\[(.+)\]$/, '$1')
  const portNumber = port == null ? null : Number(port)
  return matchesCompiledNoProxy(host, portNumber, compiled)
}

/** Safe ASCII hostname pattern for zero-allocation `originParts` fast path (excludes shorthand/octal/integer IPv4 and invalid chars). */
const FAST_HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z](?:[a-z0-9-]*[a-z0-9])?\.?$/i
/** Strict canonical dotted-quad IPv4 without leading zeros (e.g. `127.0.0.1`, excludes `0177.0.0.1` / `127.1`). */
const FAST_IPV4_RE = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/

/**
 * Split a request origin into hostname and effective port.
 * Uses a zero-allocation fast path for standard canonical `http://` and `https://`
 * origins, falling back to WHATWG `new URL()` for shorthand/octal IPv4, IPv6,
 * IDN, userinfo, backslashes, or edge syntax.
 * @param origin - request origin string or URL.
 * @returns `{ hostname, port }`, or null when the origin is unusable.
 */
export function originParts(origin) {
  if (typeof origin === 'string') {
    let defaultPort = ''
    let start = 0
    if (origin.startsWith('https://') || origin.startsWith('HTTPS://')) {
      defaultPort = '443'
      start = 8
    } else if (origin.startsWith('http://') || origin.startsWith('HTTP://')) {
      defaultPort = '80'
      start = 7
    }
    if (start > 0) {
      let end = origin.length
      for (let i = start; i < end; i += 1) {
        const ch = origin.charCodeAt(i)
        // '/', '?', '#' -> end of authority; '@', '\\', non-ASCII/space -> fall back to WHATWG URL parser
        if (ch === 47 || ch === 63 || ch === 35) {
          end = i
          break
        }
        if (ch === 64 || ch === 92 || ch <= 32 || ch >= 127) {
          start = 0
          break
        }
      }
      if (start > 0 && end > start) {
        const authority = origin.slice(start, end)
        if (authority.charCodeAt(0) !== 91) {
          const colon = authority.indexOf(':')
          let rawHost = authority
          let portPart = defaultPort
          let validPort = true
          if (colon !== -1) {
            if (colon === 0 || authority.indexOf(':', colon + 1) !== -1) {
              validPort = false
            } else {
              rawHost = authority.slice(0, colon)
              const p = authority.slice(colon + 1)
              if (/^\d{1,5}$/.test(p)) {
                const n = Number(p)
                if (n >= 1 && n <= 65535) portPart = String(n)
                else validPort = false
              } else {
                validPort = false
              }
            }
          }
          if (validPort && rawHost) {
            if (FAST_HOSTNAME_RE.test(rawHost)) {
              return { hostname: rawHost.toLowerCase(), port: portPart }
            }
            if (FAST_IPV4_RE.test(rawHost) && parseIpv4(rawHost) !== null) {
              return { hostname: rawHost, port: portPart }
            }
          }
        }
      }
    }
  }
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
 * Check whether `hostname`:`port` should bypass the proxy under the effective
 * loopback, LAN, and user/OS bypass rule configuration.
 */
function shouldBypassHost(hostname, port, rules, bypassLoopback, bypassLan, loopbackRules, lanRules) {
  if (bypassLoopback) {
    const hit = loopbackRules?.length
      ? matchesNoProxy(hostname, port, loopbackRules)
      : isLoopbackHostname(hostname)
    if (hit) return true
  }
  if (bypassLan) {
    const hit = lanRules?.length
      ? matchesNoProxy(hostname, port, lanRules)
      : isLanHostname(hostname)
    if (hit) return true
  }
  return matchesNoProxy(hostname, port, rules)
}

/** Maximum cached origin bypass decisions per RoutingDispatcher. */
const ROUTE_DECISION_CACHE_MAX = 256

const PROXY_UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
])

/** Whether `options.body` is still unconsumed/unlocked at failover time. */
function isBodyStillReplayable(body) {
  if (body == null || typeof body === 'string' || ArrayBuffer.isView(body) || body instanceof ArrayBuffer) return true
  if (typeof body === 'object') {
    if (body.locked === true || body.destroyed === true || body.readableEnded === true) return false
  }
  return true
}

/** Extract a low-level network error code across nested causes and AggregateError lists. */
function extractNetworkErrorCode(err, depth = 0) {
  if (!err || typeof err !== 'object' || depth > 5) return ''
  let fallback = ''
  if (err.code) {
    const c = String(err.code)
    if (PROXY_UNREACHABLE_CODES.has(c)) return c
    fallback = c
  }
  if (Array.isArray(err.errors)) {
    for (const sub of err.errors) {
      const c = extractNetworkErrorCode(sub, depth + 1)
      if (PROXY_UNREACHABLE_CODES.has(c)) return c
      if (!fallback && c) fallback = c
    }
  }
  if (err.cause && err.cause !== err) {
    const c = extractNetworkErrorCode(err.cause, depth + 1)
    if (PROXY_UNREACHABLE_CODES.has(c)) return c
    if (!fallback && c) fallback = c
  }
  return fallback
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
    }
  }

  tryFailover(err, legacy) {
    if (this.responseStarted || this.retried || this.aborted) return false
    const code = isProxyUnreachableError(err)
    if (!code) return false
    this.fb.onUnreachable(code)
    if (this.bodySent || !isBodyStillReplayable(this.options?.body)) return false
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
    if (this.state.tryFailover(err, false)) return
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
    return withBypass(
      new EnvHttpProxyAgent({ httpProxy: http, httpsProxy: https, noProxy: '' }),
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
 * Parse `scutil --proxy` output (NeXTSTEP plist text) into a normalized spec.
 * Handles explicit HTTP/HTTPS/SOCKS proxies and the `ExceptionsList` bypass
 * list; PAC and auto-discovery are reported through the `pac` flag because a
 * PAC script cannot be executed here.
 * @param text - raw `scutil --proxy` stdout.
 * @returns normalized spec; `noProxy` is always an array.
 */
export function parseScutilProxy(text) {
  const source = String(text ?? '')
  const bool = (key) => new RegExp(`\\b${key}[ \\t]*:[ \\t]*1\\b`).test(source)
  const str = (key) => source.match(new RegExp(`\\b${key}[ \\t]*:[ \\t]*([^\\s\\r\\n]+)`))?.[1]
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
    httpProxy: httpHost ? formatHostPort('http', httpHost, httpPort) : undefined,
    httpsProxy: httpsHost ? formatHostPort('http', httpsHost, httpsPort) : undefined,
    socksProxy: socksHost ? formatHostPort('socks5', socksHost, socksPort) : undefined,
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

  // Per-scheme Windows entries look like `http=host:port;https=host:port;socks=host:port`.
  // A single proxy URL with `=` in its password (e.g. `http://user:p=ass@host:8080`)
  // has `://` or `@` before `=` and must NOT be split as per-scheme entries.
  const isPerScheme = /^(?:https?|ftp|socks5h?|socks4|socks)=/i.test(server)
  if (!isPerScheme) {
    const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(server)
    const rawScheme = schemeMatch ? schemeMatch[1].toLowerCase() : ''
    if (rawScheme === 'socks4' || rawScheme === 'socks4a') {
      return { httpProxy: undefined, httpsProxy: undefined, socksProxy: undefined, noProxy, pac }
    }
    if (rawScheme === 'socks' || rawScheme === 'socks5' || rawScheme === 'socks5h') {
      const socksUrl = `socks5://${server.slice(schemeMatch[0].length)}`
      return { httpProxy: undefined, httpsProxy: undefined, socksProxy: socksUrl, noProxy, pac }
    }
    const url = rawScheme === 'https'
      ? `https://${server.slice(schemeMatch[0].length)}`
      : `http://${schemeMatch ? server.slice(schemeMatch[0].length) : server}`
    return { httpProxy: url, httpsProxy: url, socksProxy: undefined, noProxy, pac }
  }

  let httpProxy
  let httpsProxy
  let socksProxy
  for (const entry of server.split(';')) {
    const eq = entry.indexOf('=')
    if (eq === -1) continue
    const key = entry.slice(0, eq).trim().toLowerCase()
    const value = entry.slice(eq + 1).trim()
    if (!key || !value) continue
    const valueSchemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)
    const valueScheme = valueSchemeMatch ? valueSchemeMatch[1].toLowerCase() : ''
    const stripped = valueSchemeMatch ? value.slice(valueSchemeMatch[0].length) : value
    if (key === 'socks4' || key === 'socks4a' || valueScheme === 'socks4' || valueScheme === 'socks4a') {
      continue
    }
    if (key === 'socks' || key === 'socks5' || key === 'socks5h') {
      socksProxy = `socks5://${stripped}`
    } else if (key === 'http') {
      httpProxy = `${valueScheme === 'https' ? 'https' : 'http'}://${stripped}`
    } else if (key === 'https') {
      httpsProxy = `${valueScheme === 'https' ? 'https' : 'http'}://${stripped}`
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

/** Format host/port into a URL, wrapping bare IPv6 literals in brackets. */
function formatHostPort(scheme, host, port, auth = '') {
  const cleanHost = String(host ?? '').trim().replace(/^\[(.+)\]$/, '$1')
  const portNum = Number(port)
  if (!cleanHost || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return undefined
  const bracketed = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost
  return `${scheme}://${auth}${bracketed}:${portNum}`
}

/** Unquote a GVariant string token such as `'127.0.0.1'` or `"127.0.0.1"`. */
function unquoteGVariant(raw) {
  const text = String(raw ?? '').trim()
  if ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"'))) {
    return text.slice(1, -1)
  }
  return text
}

/**
 * Parse `gsettings list-recursively org.gnome.system.proxy` output into a
 * normalized spec. Supports `manual` mode (HTTP/HTTPS/SOCKS + optional HTTP
 * auth + `ignore-hosts`) and `auto` (PAC) mode.
 * @param text - raw gsettings stdout.
 * @returns normalized spec; `noProxy` is always an array.
 */
export function parseGnomeProxy(text) {
  const values = new Map()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^(\S+)\s+(\S+)\s+(.*)$/.exec(line.trim())
    if (match) values.set(`${match[1]}.${match[2]}`, match[3].trim())
  }
  const mode = unquoteGVariant(values.get('org.gnome.system.proxy.mode') ?? 'none').toLowerCase()
  const rawIgnore = values.get('org.gnome.system.proxy.ignore-hosts') ?? ''
  const noProxy = []
  const bracketMatch = /\[(.*)\]/.exec(rawIgnore)
  if (bracketMatch) {
    for (const part of bracketMatch[1].split(',')) {
      const cleaned = unquoteGVariant(part)
      if (cleaned) noProxy.push(cleaned)
    }
  }
  const pac = mode === 'auto'
  if (mode !== 'manual') {
    return { httpProxy: undefined, httpsProxy: undefined, socksProxy: undefined, noProxy, pac }
  }

  const useAuth = values.get('org.gnome.system.proxy.http.use-authentication') === 'true'
  const authUser = useAuth ? unquoteGVariant(values.get('org.gnome.system.proxy.http.authentication-user') ?? '') : ''
  const authPass = useAuth ? unquoteGVariant(values.get('org.gnome.system.proxy.http.authentication-password') ?? '') : ''
  const auth = authUser
    ? `${encodeURIComponent(authUser)}${authPass ? `:${encodeURIComponent(authPass)}` : ''}@`
    : ''

  const httpHost = unquoteGVariant(values.get('org.gnome.system.proxy.http.host') ?? '')
  const httpPort = values.get('org.gnome.system.proxy.http.port')
  const httpsHost = unquoteGVariant(values.get('org.gnome.system.proxy.https.host') ?? '')
  const httpsPort = values.get('org.gnome.system.proxy.https.port')
  const socksHost = unquoteGVariant(values.get('org.gnome.system.proxy.socks.host') ?? '')
  const socksPort = values.get('org.gnome.system.proxy.socks.port')

  return {
    httpProxy: formatHostPort('http', httpHost, httpPort, auth),
    httpsProxy: formatHostPort('http', httpsHost, httpsPort),
    socksProxy: formatHostPort('socks5', socksHost, socksPort),
    noProxy,
    pac: false,
  }
}

/** Normalize one KDE kioslaverc proxy entry (handles both `host:port` and `host port`). */
function parseKdeProxyEntry(raw, defaultScheme) {
  let text = String(raw ?? '').trim()
  if (!text) return undefined
  // KDE often stores "http://127.0.0.1 7890" or "::1 7890" with a space before the port.
  const spacePort = /^(.+?)\s+(\d{1,5})$/.exec(text)
  if (spacePort) {
    let hostPart = spacePort[1].trim()
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(hostPart) && hostPart.includes(':') && !hostPart.startsWith('[')) {
      hostPart = `[${hostPart}]`
    }
    text = `${hostPart}:${spacePort[2]}`
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `${defaultScheme}://${text}`
  try {
    return normalizeProxyUrl(text).url.replace(/\/$/, '')
  } catch {
    return undefined
  }
}

/**
 * Parse KDE Plasma `kioslaverc` (`[Proxy Settings]` section) into a normalized
 * spec. `ProxyType`: 0 = none, 1 = manual, 2 = PAC, 3 = WPAD, 4 = env.
 * @param text - raw kioslaverc file contents.
 * @returns normalized spec; `noProxy` is always an array.
 */
export function parseKdeProxy(text) {
  let inSection = false
  const values = new Map()
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      inSection = line.slice(1, -1).trim().toLowerCase() === 'proxy settings'
      continue
    }
    if (!inSection) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    values.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim())
  }

  const proxyType = Number(values.get('ProxyType') ?? '0')
  const reversed = String(values.get('ReversedException') ?? '').toLowerCase() === 'true'
  const noProxy = reversed
    ? []
    : (values.get('NoProxyFor') ?? '').split(/[,;]/).map((e) => e.trim()).filter(Boolean)
  const pac = proxyType === 2 || proxyType === 3
  if (proxyType !== 1) {
    return { httpProxy: undefined, httpsProxy: undefined, socksProxy: undefined, noProxy, pac }
  }

  return {
    httpProxy: parseKdeProxyEntry(values.get('httpProxy'), 'http'),
    httpsProxy: parseKdeProxyEntry(values.get('httpsProxy'), 'http'),
    socksProxy: parseKdeProxyEntry(values.get('socksProxy'), 'socks5'),
    noProxy,
    pac: false,
  }
}

/**
 * Read Linux desktop proxy settings from GNOME (`gsettings`) or KDE Plasma
 * (`kioslaverc`). Returns null when neither desktop environment configures a
 * proxy (for example on headless Linux or when proxy mode is disabled).
 * @param env - environment to read `XDG_CONFIG_HOME` / `HOME` from.
 * @returns normalized spec with `source`, or null.
 */
export function readLinuxProxy(env = process.env) {
  try {
    const output = execFileSync('gsettings', ['list-recursively', 'org.gnome.system.proxy'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const parsed = parseGnomeProxy(output)
    if (parsed.httpProxy || parsed.httpsProxy || parsed.socksProxy || parsed.pac) {
      return { ...parsed, source: 'linux-gnome' }
    }
  } catch {
    // gsettings not installed or schema missing; try KDE next.
  }

  try {
    const configHome = env?.XDG_CONFIG_HOME || join(env?.HOME || homedir(), '.config')
    const raw = readFileSync(join(configHome, 'kioslaverc'), 'utf8')
    const parsed = parseKdeProxy(raw)
    if (parsed.httpProxy || parsed.httpsProxy || parsed.socksProxy || parsed.pac) {
      return { ...parsed, source: 'linux-kde' }
    }
  } catch {
    // kioslaverc missing or unreadable.
  }

  return null
}

/**
 * Build a normalized spec from proxy environment variables in a single O(E) scan.
 * @param env - environment to read (defaults to process.env).
 * @returns spec or null when no usable variable is set.
 */
export function proxyFromEnv(env = process.env) {
  if (!env || typeof env !== 'object') return null
  let rawHttp = String(env.HTTP_PROXY || env.http_proxy || '').trim()
  let rawHttps = String(env.HTTPS_PROXY || env.https_proxy || '').trim()
  let rawNoProxy = String(env.NO_PROXY || env.no_proxy || '').trim()
  let rawAll = String(env.ALL_PROXY || env.all_proxy || '').trim()
  if (!rawHttp || !rawHttps || !rawNoProxy || !rawAll) {
    for (const key of Object.keys(env)) {
      const val = env[key]
      if (!val) continue
      const lower = key.toLowerCase()
      if (lower === 'http_proxy' && !rawHttp) rawHttp = String(val).trim()
      else if (lower === 'https_proxy' && !rawHttps) rawHttps = String(val).trim()
      else if (lower === 'no_proxy' && !rawNoProxy) rawNoProxy = String(val).trim()
      else if (lower === 'all_proxy' && !rawAll) rawAll = String(val).trim()
    }
  }
  const noProxy = parseNoProxyList(rawNoProxy)
  let httpProxy
  let httpsProxy
  let socksProxy

  const parseVar = (raw) => {
    if (!raw) return null
    try {
      const parsed = normalizeProxyUrl(raw)
      return { ...parsed, url: parsed.url.replace(/\/$/, '') }
    } catch {
      return null
    }
  }

  const parsedHttp = parseVar(rawHttp)
  if (parsedHttp) {
    if (parsedHttp.protocol === 'socks5') socksProxy = parsedHttp.url
    else httpProxy = parsedHttp.url
  }
  const parsedHttps = parseVar(rawHttps)
  if (parsedHttps) {
    if (parsedHttps.protocol === 'socks5') socksProxy = socksProxy ?? parsedHttps.url
    else httpsProxy = parsedHttps.url
  }

  // curl-style catch-all: honored only when the per-protocol vars are absent.
  if (rawAll && !httpProxy && !httpsProxy && !socksProxy) {
    const parsedAll = parseVar(rawAll)
    if (parsedAll) {
      if (parsedAll.protocol === 'socks5') {
        socksProxy = parsedAll.url
      } else {
        httpProxy = parsedAll.url
        httpsProxy = parsedAll.url
      }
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

  if (platform === 'linux') {
    try {
      const detected = readLinuxProxy(env)
      if (detected) return detected
    } catch {
      // Neither GNOME nor KDE proxy available: fall through.
    }
  }

  return null
}

/** Promisified `execFile` helper for non-blocking OS proxy checks. */
function execFileText(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', ...options }, (error, stdout) => {
      if (error) reject(error)
      else resolve(String(stdout ?? ''))
    })
  })
}

/** Non-blocking counterpart to {@link detectSystemProxy} for background watchers and status routes. */
export async function detectSystemProxyAsync(options = {}) {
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
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      const output = await execFileText('reg', ['query', key], { timeout: 4000, windowsHide: true })
      const detected = parseWindowsProxy(output)
      if (detected.httpProxy || detected.httpsProxy || detected.socksProxy || detected.pac) {
        return { ...detected, source: 'windows' }
      }
    } catch {
      // Unreadable registry: fall through.
    }
  }

  if (platform === 'darwin') {
    try {
      const output = await execFileText('scutil', ['--proxy'], { timeout: 4000 })
      const detected = parseScutilProxy(output)
      if (detected.httpProxy || detected.httpsProxy || detected.socksProxy || detected.pac) {
        return { ...detected, source: 'macos' }
      }
    } catch {
      // scutil unavailable: fall through.
    }
  }

  if (platform === 'linux') {
    try {
      const output = await execFileText('gsettings', ['list-recursively', 'org.gnome.system.proxy'], { timeout: 3000 })
      const parsed = parseGnomeProxy(output)
      if (parsed.httpProxy || parsed.httpsProxy || parsed.socksProxy || parsed.pac) {
        return { ...parsed, source: 'linux-gnome' }
      }
    } catch {
      // gsettings not installed or schema missing; try KDE next.
    }
    try {
      const configHome = env?.XDG_CONFIG_HOME || join(env?.HOME || homedir(), '.config')
      const raw = await readFile(join(configHome, 'kioslaverc'), 'utf8')
      const parsed = parseKdeProxy(raw)
      if (parsed.httpProxy || parsed.httpsProxy || parsed.socksProxy || parsed.pac) {
        return { ...parsed, source: 'linux-kde' }
      }
    } catch {
      // kioslaverc missing or unreadable.
    }
  }

  return null
}

/**
 * Fast TCP reachability probe for a configured proxy endpoint (`host:port`).
 * Connects and immediately destroys the socket without sending HTTP traffic,
 * completing in ~1 ms for local proxies (whether open or ECONNREFUSED).
 * @param proxyUrl - proxy URL (redacted or unredacted).
 * @param timeoutMs - TCP connect timeout in milliseconds (default 600).
 * @returns `{ reachable: boolean, code: string | null, latencyMs: number }`.
 */
export function checkProxyEndpointReachable(proxyUrl, timeoutMs = 600) {
  let host = ''
  let port = 0
  try {
    const parsed = new URL(String(proxyUrl ?? ''))
    host = parsed.hostname.replace(/^\[(.+)\]$/, '$1')
    const defaultPort = parsed.protocol === 'https:'
      ? 443
      : (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:' || parsed.protocol === 'socks:')
        ? 1080
        : 80
    port = parsed.port ? Number(parsed.port) : defaultPort
  } catch {
    return Promise.resolve({ reachable: false, code: 'INVALID_URL', latencyMs: 0 })
  }
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return Promise.resolve({ reachable: false, code: 'INVALID_URL', latencyMs: 0 })
  }

  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    const socket = createConnection({ host, port })
    socket.unref?.()
    const done = (reachable, code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { socket.destroy() } catch {}
      resolve({ reachable, code, latencyMs: Date.now() - started })
    }
    const timer = setTimeout(() => done(false, 'TIMEOUT'), Math.max(100, Number(timeoutMs) || 600))
    timer.unref?.()
    socket.once('connect', () => done(true, null))
    socket.once('error', (err) => done(false, String(err?.code || 'ERROR')))
  })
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

/** Read an operator-modified value for `name` if any spelling differs from `expected`. */
function findModifiedEnvValue(name, expected) {
  const lower = name.toLowerCase()
  if (!IS_WINDOWS) {
    const up = process.env[name]
    const lo = process.env[lower]
    if (up !== undefined && up !== expected) return up
    if (lo !== undefined && lo !== expected) return lo
    return undefined
  }
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === lower && process.env[key] !== expected) return process.env[key]
  }
  return undefined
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
      // Only touch variables this manager actually wrote, and never delete a
      // value an operator set mid-session (in either UPPER or lower spelling on POSIX).
      if (exported[name] === undefined) continue
      const modified = findModifiedEnvValue(name, exported[name])
      if (modified !== undefined) {
        if (!IS_WINDOWS) {
          const lower = name.toLowerCase()
          if (process.env[name] === exported[name]) delete process.env[name]
          if (process.env[lower] === exported[name]) delete process.env[lower]
        }
        continue
      }
      const prior = snapshot[name]
      if (prior === null) clearEnv(name)
      else writeEnv(name, prior)
    }
    snapshot = null
    exported = {}
  }

  /** Preserve a value the operator set mid-session instead of clobbering it. */
  function adoptOperatorValue(next, name) {
    if (next[name] !== null) return
    const modified = findModifiedEnvValue(name, exported[name])
    if (modified !== undefined) next[name] = modified
  }

  /**
   * Export the proxy route, or restore the pre-plugin environment.
   * @param spec - `{ proxy, httpProxy, httpsProxy, noProxy, bypassLoopback }`, or null to restore.
   */
  function sync(spec) {
    const primary = spec?.proxy || spec?.httpProxy || spec?.httpsProxy || ''
    if (!primary) {
      restore()
      return
    }
    const next = snapshot ?? {
      ...Object.fromEntries(PROXY_ENV_NAMES.map((name) => [name, readEnv(name) ?? null])),
      [NO_PROXY_ENV_NAME]: readEnv(NO_PROXY_ENV_NAME) ?? null,
    }
    const loopbackExport = spec.bypassLoopback === false
      ? []
      : (spec.loopbackRules?.length ? spec.loopbackRules : LOOPBACK_NO_PROXY)
    const lanExport = spec.bypassLan === true
      ? (spec.lanRules?.length ? spec.lanRules : LAN_NO_PROXY)
      : []
    const bypassRules = mergeNoProxyRules(spec.noProxy, loopbackExport, lanExport)
    const noProxy = bypassRules.length ? bypassRules.join(',') : undefined

    const targetByName = {
      HTTP_PROXY: spec.httpProxy || primary,
      HTTPS_PROXY: spec.httpsProxy || primary,
      ALL_PROXY: primary,
    }

    for (const name of PROXY_ENV_NAMES) {
      adoptOperatorValue(next, name)
      if (next[name] !== null) continue
      const val = targetByName[name]
      writeEnv(name, val)
      exported[name] = val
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
   * stripped in a single O(E) pass, so system-proxy detection never reads back
   * what this plugin wrote (without mutating live `process.env`).
   */
  function getProbeEnv() {
    const copy = { ...process.env }
    if (!snapshot) return copy
    const stripByLower = new Map()
    for (const name of [...PROXY_ENV_NAMES, NO_PROXY_ENV_NAME]) {
      if (snapshot[name] === null && exported[name] !== undefined) {
        stripByLower.set(name.toLowerCase(), exported[name])
      }
    }
    if (stripByLower.size === 0) return copy
    for (const key of Object.keys(copy)) {
      const exp = stripByLower.get(key.toLowerCase())
      if (exp !== undefined && copy[key] === exp) delete copy[key]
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

/** Parse `https://ipinfo.io/json` body into a normalized exit-IP record. */
export function parseIpinfoResponse(data) {
  if (!data || typeof data !== 'object') return null
  const ip = typeof data.ip === 'string' ? data.ip.trim() : ''
  const country = typeof data.country === 'string' ? data.country.trim().toUpperCase() : ''
  if (!ip && !country) return null
  return {
    ip: ip || null,
    country: country || null,
    region: typeof data.region === 'string' && data.region.trim() ? data.region.trim() : null,
    city: typeof data.city === 'string' && data.city.trim() ? data.city.trim() : null,
    org: typeof data.org === 'string' && data.org.trim() ? data.org.trim() : null,
    colo: null,
  }
}

/** Parse `https://api.ip.sb/geoip` body into a normalized exit-IP record. */
export function parseIpsbResponse(data) {
  if (!data || typeof data !== 'object') return null
  const ip = typeof data.ip === 'string' ? data.ip.trim() : ''
  const country = typeof data.country_code === 'string' ? data.country_code.trim().toUpperCase() : ''
  if (!ip && !country) return null
  const asn = data.asn ? `AS${data.asn}` : ''
  const orgName = String(data.asn_organization || data.organization || data.isp || '').trim()
  const org = [asn, orgName].filter(Boolean).join(' ')
  return {
    ip: ip || null,
    country: country || null,
    region: typeof data.region === 'string' && data.region.trim() ? data.region.trim() : null,
    city: typeof data.city === 'string' && data.city.trim() ? data.city.trim() : null,
    org: org || null,
    colo: null,
  }
}

/** Parse `https://www.cloudflare.com/cdn-cgi/trace` key=value text into a normalized exit-IP record. */
export function parseCloudflareTrace(text) {
  const map = new Map()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq === -1) continue
    map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim())
  }
  const ip = map.get('ip') || ''
  const country = (map.get('loc') || '').toUpperCase()
  if (!ip && !country) return null
  return {
    ip: ip || null,
    country: country && country !== 'XX' ? country : null,
    region: null,
    city: null,
    org: null,
    colo: map.get('colo') || null,
  }
}

/**
 * Auto-parse any custom exit-IP response: Cloudflare trace, common geo-IP JSON
 * schemas (ipinfo, ip.sb, ipwho.is, ipapi.co, ip-api.com, etc.), or plain-text IP.
 */
export function parseGenericExitResponse(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  if (raw.startsWith('{')) {
    try {
      const data = JSON.parse(raw)
      if (!data || typeof data !== 'object' || Array.isArray(data)) return null
      if (data.success === false || data.error === true || data.status === 'fail') return null
      const ip = String(data.ip ?? data.query ?? data.address ?? '').trim()
      const rawCountry = String(
        data.country_code ?? data.countryCode ?? data.country_iso_code ?? data.country ?? '',
      ).trim()
      const country = rawCountry && rawCountry.length <= 3 ? rawCountry.toUpperCase() : rawCountry
      if (!ip && !country) return null
      const region = String(data.region ?? data.regionName ?? data.region_name ?? '').trim()
      const city = String(data.city ?? '').trim()
      const conn = data.connection && typeof data.connection === 'object' ? data.connection : null
      const rawAsn = data.asn ?? conn?.asn ?? ''
      const asnStr = rawAsn ? (String(rawAsn).toUpperCase().startsWith('AS') ? String(rawAsn) : `AS${rawAsn}`) : ''
      const orgName = String(
        data.org ?? data.asn_organization ?? data.organization ?? conn?.org ?? conn?.isp ?? data.isp ?? '',
      ).trim()
      const org = orgName && asnStr && !orgName.toUpperCase().startsWith(asnStr.toUpperCase())
        ? `${asnStr} ${orgName}`
        : (orgName || asnStr)
      return {
        ip: ip || null,
        country: country && country !== 'XX' ? country : null,
        region: region || null,
        city: city || null,
        org: org || null,
        colo: typeof data.colo === 'string' && data.colo.trim() ? data.colo.trim() : null,
      }
    } catch {
      return null
    }
  }
  if (raw.includes('ip=') && raw.includes('\n')) {
    return parseCloudflareTrace(raw)
  }
  const firstLine = raw.split(/\r?\n/)[0].trim()
  if (parseIpv4(firstLine) !== null || parseIpv6(firstLine) !== null) {
    return { ip: firstLine, country: null, region: null, city: null, org: null, colo: null }
  }
  return null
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
  if (rawCode === 'ECONNRESET' || rawCode === 'EPIPE' || rawCode === 'UND_ERR_SOCKET' || /ECONNRESET|socket hang up|other side closed/i.test(msg)) {
    return { code: 'reset', error: msg }
  }
  if (rawCode === 'ENOTFOUND' || rawCode === 'EAI_AGAIN' || /ENOTFOUND|EAI_AGAIN/i.test(msg)) {
    return { code: 'dns', error: msg }
  }
  if (/407|proxy auth/i.test(msg)) {
    return { code: 'proxy-auth', error: msg }
  }
  return { code: 'network-error', error: msg }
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

  function detachHarnessDispose() {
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
          reassertGlobalDispatcher()
          reassertEnv()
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
    const schemeIdx = rawUrl.indexOf('://')
    if (schemeIdx === -1) return rawUrl
    const afterScheme = schemeIdx + 3
    const slashIdx = rawUrl.indexOf('/', afterScheme)
    const authorityEnd = slashIdx === -1 ? rawUrl.length : slashIdx
    const atIdx = rawUrl.lastIndexOf('@', authorityEnd - 1)
    if (atIdx < afterScheme) return rawUrl
    return `${rawUrl.slice(0, afterScheme)}***@${rawUrl.slice(atIdx + 1)}`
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
            fallbackActive,
            fallbackReason,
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
          fallbackActive,
          fallbackReason,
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
            fallbackActive,
            fallbackReason,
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
          fallbackActive,
          fallbackReason,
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
          fallbackActive,
          fallbackReason,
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
          fallbackActive,
          fallbackReason,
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
    const code = extractNetworkErrorCode(err) || err?.name || 'NETWORK_ERROR'
    entry.latencyMs = Math.max(0, Date.now() - entry.at)
    entry.ok = false
    entry.error = String(code)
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
      void testConnection({ url: DEFAULT_TEST_URL, timeoutMs: 2_500, _recovery: true })
        .catch(() => null)
        .finally(() => { recoveryInFlight = false })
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
    if (baseline === undefined) baseline = getGlobalDispatcher()

    const prevGlobal = installedGlobal
    const prevGlobalKey = installedGlobalKey
    const prevGlobalTransportKey = installedGlobalTransportKey
    const prevScoped = installedScoped
    const prevProviders = providerRoutes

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

    lastSystemSignature = needsSystem ? systemProxySignature(getSystemProxy()) : null
    if (needsSystem) lastSystemCheckAt = Date.now()
    ensurePolling(needsSystem)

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
    if ((configuredGlobalSpec?.endpoint ?? null) === globalEp) {
      lastGlobalHealth = globalHealth ?? null
    }
    if (globalHealth && activeFallbackDirect && configuredGlobalSpec && configuredGlobalSpec.endpoint === globalEp) {
      if (!globalHealth.reachable && !globalFallbackActive) {
        setGlobalFallback(true, globalHealth.code)
      } else if (globalHealth.reachable && globalFallbackActive) {
        setGlobalFallback(false, null)
      }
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
          if (engineActive && engineEpoch === startEpoch && probe?.reachable) setProviderFallback(providerId, false, null)
        }
      } else if (!usingProviderOverride && globalFallbackActive && configuredGlobalSpec?.endpoint) {
        const eps = configuredGlobalSpec.endpoints?.length ? configuredGlobalSpec.endpoints : [configuredGlobalSpec.endpoint]
        const probes = await Promise.all(eps.map((ep) => checkReachable(ep, 400).catch(() => null)))
        if (engineActive && engineEpoch === startEpoch && probes.every((p) => p?.reachable)) {
          setGlobalFallback(false, null)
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

    if (route !== 'direct') {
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
      const response = providerId ? await runForProvider(providerId, exec) : await exec()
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
    detachHarnessDispose()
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