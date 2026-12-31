/**
 * OS system proxy detection (Windows registry, macOS scutil, Linux GNOME/KDE,
 * environment variables), child-process EnvManager, TCP port reachability,
 * exit-IP response parsers, and network error classification.
 */

import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  LAN_NO_PROXY,
  LOOPBACK_NO_PROXY,
  mergeNoProxyRules,
  normalizeProxyUrl,
  parseIpv4,
  parseIpv6,
  parseNoProxyList,
} from './rules.js'

/** Env keys that carry the proxy URL (exported to child processes). */
export const PROXY_ONLY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']
/** Env keys that carry the bypass list. */
export const NO_PROXY_ENV_KEYS = ['NO_PROXY', 'no_proxy']
/** Every env key this plugin may read or write (snapshot and restore surface). */
export const PROXY_ENV_KEYS = [...PROXY_ONLY_ENV_KEYS, ...NO_PROXY_ENV_KEYS]

export const PROXY_UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
])

/** Extract a low-level network error code across nested causes and AggregateError lists. */
export function extractNetworkErrorCode(err, depth = 0) {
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
  for (const entry of server.split(/[;\s]+/)) {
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
    socket.once('error', (err) => done(false, String(extractNetworkErrorCode(err) || err?.code || 'ERROR')))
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
    if (modified !== undefined) {
      next[name] = modified
      if (!IS_WINDOWS && exported[name] !== undefined) {
        const lower = name.toLowerCase()
        if (process.env[name] === exported[name]) delete process.env[name]
        if (process.env[lower] === exported[name]) delete process.env[lower]
      }
      delete exported[name]
    }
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

/** Stable fingerprint of a system proxy detection result for change tracking. */
export function systemProxySignature(sys) {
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
export function classifyProbeError(error) {
  const cause = error?.cause
  const rawCode = extractNetworkErrorCode(error) || String(cause?.code ?? error?.code ?? '')
  const rawMsg = (cause?.message && String(cause.message).trim())
    || (Array.isArray(cause?.errors) && cause.errors.find((e) => e?.message && String(e.message).trim())?.message)
    || (Array.isArray(error?.errors) && error.errors.find((e) => e?.message && String(e.message).trim())?.message)
    || (error?.message && String(error.message).trim())
    || rawCode
    || 'network error'
  const msg = String(rawMsg)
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
