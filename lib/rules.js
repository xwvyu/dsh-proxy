/**
 * Pure URL, IPv4/IPv6/CIDR, NO_PROXY, and config normalization rules for dsh-proxy.
 * Zero external or runtime-dispatcher dependencies.
 */

const SUPPORTED_PROXY_PROTOCOLS = new Set(['http', 'https', 'socks5'])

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
  if (!SUPPORTED_PROXY_PROTOCOLS.has(protocol)) {
    throw new Error(`unsupported proxy protocol "${protocol}" (use http, https, socks5, socks5h)`)
  }
  if (!url.hostname) throw new Error('proxy URL has no hostname')
  if (url.port === '0') throw new Error('proxy URL port must be between 1 and 65535')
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
  if (host === 'localhost' || (host.endsWith('.localhost') && host.length > 10) || host === '::1' || host === '0.0.0.0') return true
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
export function matchesCompiledNoProxy(host, portNumber, compiled) {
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
      port: url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? '443' : '80'),
    }
  } catch {
    return null
  }
}
