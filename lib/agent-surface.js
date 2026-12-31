/**
 * Agent conversation awareness, model-facing tools (`proxy_status`,
 * `proxy_test`, `proxy_set`), and human `/proxy` slash command for dsh-proxy.
 *
 * Pure JS with zero hard DSH package imports so every handler, schema, and
 * prompt renderer can be unit-tested directly and mounted onto optional DSH
 * services (`systemPrompt`, `tools`, `commands`, `settings`) when present.
 */

import {
  DEFAULT_TEST_URL,
  PROVIDER_MODES,
  PROXY_MODES,
  ROUTING_POLICIES,
  isLocalOrLanProbeHost,
  mergeNoProxyRules,
  normalizeProbeUrl,
  normalizeProxyUrl,
  parseNoProxyList,
  redactProxyUrl,
} from './proxy-core.js'

/** Prompt section order right after `TOOL_WEB_FETCH` (2100). */
export const PROXY_PROMPT_SECTION_ORDER = 2150
/** Runtime context order right after `WEB_SURFACE` (210). */
export const PROXY_RUNTIME_CONTEXT_ORDER = 215

export const PROXY_TOOLS_GUIDANCE = [
  'Outbound network proxy tools (`proxy_status`, `proxy_test`, `proxy_set`):',
  '- Use `proxy_status` (optionally with `url` or `provider`) to inspect active outbound routing, bypass rules, OS system proxy, and why a target URL routes via proxy or direct.',
  '- Use `proxy_test` to verify live HTTP(S) reachability, latency, and real exit IP/region. When a configured proxy is unreachable and fail-open (`fallbackDirect`) is disabled, do not loop blind network retries — diagnose once and report or ask the user.',
  '- Call `proxy_set` only when the user asks to configure, switch, bypass, or repair outbound proxy routing.',
].join('\n')

export const PROXY_TOOLS_RETIREMENT =
  'The outbound proxy tools (`proxy_status`, `proxy_test`, `proxy_set`) are no longer enabled in this session.'

/** Mask userinfo credentials in any URL, error message, or raw token string before echoing to UI/logs. */
export function redactAnyUrl(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (!text.includes('@')) return text
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) && !/\s/.test(text)) {
    try {
      const parsed = new URL(text)
      if (parsed.username || parsed.password) {
        const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`
        return `${parsed.protocol}//***@${parsed.host}${rest === '/' && !text.endsWith('/') ? '' : rest}`
      }
      return text
    } catch {
      // Fall through to regex redaction for malformed scheme:// URLs.
    }
  }
  // Handle embedded URLs/tokens (including prefixes like "Invalid URL: ...",
  // bare `user:pass@host:port`, and passwords containing `@` up to the last `@`
  // inside each authority/token).
  return text
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^\s/?#\\]+)@/g, '$1***@')
    .replace(/(^|[\s"'(\[=])([^\s/?#\\]+)@([^\s/?#\\]+)/g, '$1***@$3')
}

const FORBIDDEN_PROVIDER_IDS = new Set(['__proto__', 'constructor', 'prototype'])

/** Tokenize `/proxy` command input, stripping matching single/double quotes around arguments. */
function tokenizeCommandInput(text) {
  const tokens = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m
  while ((m = re.exec(text)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3] ?? '')
  }
  return tokens
}

/** Format compact exit-IP summary (`US · San Jose (1.2.3.4) [AS15169 Google]`). */
function formatExitLine(exit) {
  if (!exit || (!exit.ip && !exit.country)) return ''
  const loc = [exit.country, exit.city || (exit.colo ? `CF ${exit.colo}` : '')].filter(Boolean).join(' · ')
  const ipPart = exit.ip ? (loc ? `(${exit.ip})` : exit.ip) : ''
  const orgPart = exit.org ? `[${exit.org}]` : ''
  return [loc, ipPart, orgPart].filter(Boolean).join(' ')
}

/** Human-readable route-hit decision description. */
function describeRouteDecision(decision, matchedRule, fallbackReason) {
  switch (decision) {
    case 'proxied':
      return matchedRule
        ? `命中正向代理规则 (${matchedRule}) → 走已配置的代理转发`
        : '未命中任何绕过规则 → 走已配置的代理转发'
    case 'only-direct':
      return '当前为「仅指定域名走代理」模式，未命中代理名单 → 直连'
    case 'bypass-loopback':
      return `命中本地回环直连规则 (${matchedRule || 'loopback'})`
    case 'bypass-lan':
      return `命中局域网直连规则 (${matchedRule || 'LAN'})`
    case 'bypass-noproxy':
      return `命中 NO_PROXY 绕过规则 (${matchedRule || 'noProxy'})`
    case 'fallback-direct':
      return `原代理不可达 [${fallbackReason || 'UNREACHABLE'}] → 已自动回退直连`
    case 'provider-direct':
      return '命中模型供应商单独覆盖 → 强制直连'
    case 'system-direct':
      return '跟随系统模式 · 系统当前未开启代理 → 直连'
    case 'direct-mode':
    default:
      return '全局为直连模式（未启用全局代理）'
  }
}

/** Multi-line URL route-hit diagnostic report (always expandable in DSH command UI). */
export function formatHumanDiagnosis(diag) {
  if (!diag || !diag.ok) {
    return `URL 路由诊断失败\n原因: ${diag?.error ? redactAnyUrl(diag.error) : '无效的 URL'}`
  }
  const effectiveVia = diag.effectiveRoute === 'direct'
    ? `直连 (${diag.decision}${diag.matchedRule ? `: ${diag.matchedRule}` : ''})`
    : `${diag.effectiveRoute} → ${diag.endpoint}`
  const configuredVia = diag.configuredRoute === 'direct'
    ? '直连'
    : `${diag.configuredRoute} → ${diag.configuredEndpoint || '—'}`
  const scopeLabel = diag.provider
    ? `供应商 "${diag.provider}" (${diag.usingProviderOverride ? '独立覆盖生效' : '继承全局路由'})`
    : '全局默认路由'
  return [
    `URL 路由诊断: ${diag.hostname}:${diag.port} → ${effectiveVia}`,
    `目标地址: ${diag.url}`,
    `路由作用域: ${scopeLabel}`,
    `命中原因: ${describeRouteDecision(diag.decision, diag.matchedRule, diag.fallbackReason)}`,
    `配置基准: ${configuredVia}`,
  ].join('\n')
}

function formatLogClock(ts) {
  if (!ts) return '--:--:--'
  const d = new Date(ts)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** Multi-line recent outbound request route log summary (always expandable in DSH command UI). */
export function formatHumanRequestLog(entries, totalCount = entries?.length ?? 0) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) {
    return [
      '最近出站请求日志: 暂无记录 (0 条)',
      '说明: 后续在 Harness 进程内发出的模型请求、测试探测与出站 fetch 将自动记录（已自动剥离 URL 查询参数与凭据）。',
    ].join('\n')
  }
  const lines = [
    `最近出站请求日志 (显示最新 ${list.length} / 共 ${totalCount} 条，按时间倒序)`,
  ]
  for (const item of list) {
    const via = item.route === 'direct'
      ? `直连(${item.decision}${item.matchedRule ? `:${item.matchedRule}` : ''})`
      : `${item.route}→${item.endpoint || 'proxy'}`
    const outcome = item.error
      ? `✕ ${item.error}`
      : (item.status !== null ? `HTTP ${item.status}` : '进行中…')
    const ms = typeof item.latencyMs === 'number' ? ` ${item.latencyMs}ms` : ''
    const prov = item.provider ? ` [${item.provider}]` : ''
    lines.push(`[${formatLogClock(item.at)}] ${item.method} ${item.url}${prov} · ${via} · ${outcome}${ms}`)
  }
  return lines.join('\n')
}

/**
 * Guarantee `/proxy` command text contains at least 2 lines (`\n`) so DSH's
 * `GenericCommandCard` (`text.includes('\n')`) always renders an expandable
 * card instead of a non-clickable single-line truncated row.
 */
function ensureExpandableCommandText(text, detailLine = '') {
  const str = String(text ?? '').trim()
  if (str.includes('\n')) return str
  return `${str}\n${detailLine || '提示: 输入 /proxy help 查看全部子命令。'}`
}

/**
 * Render the dynamic runtime-context snapshot (`systemPrompt.context`) so the
 * Agent always sees the live outbound proxy state without busting static
 * system-prompt caching.
 */
export function formatRuntimeProxyContext(status) {
  if (!status || !status.ok) return ''
  const lines = []
  const ep = status.httpEndpoint || status.httpsEndpoint || null
  const cfgEp = status.configuredEndpoint || ep

  if (status.fallbackActive) {
    lines.push(
      `Global outbound proxy: mode=${status.mode}, effective=direct (AUTO-FALLBACK ACTIVE: configured ${status.configuredRoute} proxy ${cfgEp || '(unknown)'} is unreachable [${status.fallbackReason || 'UNREACHABLE'}]; fetch, web_fetch, and child env are temporarily routing direct and will auto-resume when the proxy recovers).`,
    )
  } else if (status.route && status.route !== 'direct') {
    const healthNote = status.proxyReachable === false
      ? ` [WARNING: proxy endpoint unreachable (${status.proxyReachableError || 'OFFLINE'})${status.fallbackDirect === false ? ' and fallbackDirect=false — outbound proxied requests will fail until proxy starts or mode changes' : ''}]`
      : status.proxyDegraded
        ? ` [WARNING: last probe degraded (${status.proxyDegraded.code}: ${status.proxyDegraded.error || 'failed'})]`
        : ''
    const policyDesc = status.routingPolicy === 'only'
      ? `policy=only (proxyHosts=${status.proxyHostsCount ?? 0}, loopback=${status.bypassLoopback ? 'direct' : 'proxied'}, lan=${status.bypassLan ? 'direct' : 'proxied'})`
      : `bypassRules=${status.noProxyCount ?? 0} (loopback=${status.bypassLoopback ? 'direct' : 'proxied'}, lan=${status.bypassLan ? 'direct' : 'proxied'})`
    lines.push(
      `Global outbound proxy: mode=${status.mode}${status.source && status.source !== 'none' ? ` (${status.source})` : ''}, effective=${status.route} via ${ep || 'unknown'}, ${policyDesc}, childEnv=${status.exportedEnv ? 'exported' : 'off'}, fallbackDirect=${status.fallbackDirect !== false ? 'on' : 'off'}.${healthNote}`,
    )
  } else if (status.mode === 'system' && status.code === 'system-unavailable') {
    lines.push(
      'Global outbound proxy: mode=system (OS system proxy is currently off), effective=direct.',
    )
  } else if (status.mode !== 'direct' && status.code !== 'direct' && status.code !== 'applied') {
    lines.push(
      `Global outbound proxy: mode=${status.mode}, status=${status.code}, effective=direct.`,
    )
  } else {
    lines.push('Global outbound proxy: mode=direct (no global proxy).')
  }

  const provEntries = Object.entries(status.providers ?? {})
  if (provEntries.length > 0) {
    const items = provEntries.map(([id, st]) => {
      if (st.fallbackActive) {
        return `${id}=direct(fallback from ${st.configuredEndpoint || st.mode})`
      }
      if (st.route === 'direct') return `${id}=direct`
      if (st.code === 'applied') return `${id}=${st.route}(${st.endpoint || st.mode})`
      return `${id}=inherit(${st.code})`
    })
    lines.push(`Per-provider proxy overrides: ${items.join(', ')}.`)
  }

  return `<outbound_proxy>\n${lines.join('\n')}\n</outbound_proxy>`
}

/** Human-readable multi-line status summary shared by tools and `/proxy`. */
export function formatHumanProxyStatus(status, extra = {}) {
  if (!status) return 'dsh-proxy: status unavailable (engine uninitialized).'
  const lines = []
  const ep = status.httpEndpoint || status.httpsEndpoint || null
  const cfgEp = status.configuredEndpoint || ep

  if (status.fallbackActive) {
    lines.push(
      `模式: ${status.mode} · 当前路由: 直连（已自动回退 — 原代理 ${status.configuredRoute} ${cfgEp || ''} 不可达 [${status.fallbackReason || 'UNREACHABLE'}]，恢复后自动切回）`,
    )
  } else if (status.route && status.route !== 'direct') {
    const reach = status.proxyReachable === false
      ? ` ⚠ 端口不可达 (${status.proxyReachableError || 'OFFLINE'})`
      : status.proxyReachable === true
        ? ' ✓ 端口在线'
        : ''
    lines.push(`模式: ${status.mode} (${status.source || 'manual'}) · 当前路由: ${status.route} → ${ep}${reach}`)
  } else if (status.mode === 'system' && status.code === 'system-unavailable') {
    lines.push('模式: system（跟随系统） · 当前路由: 直连（系统当前未开启代理）')
  } else if (status.mode !== 'direct' && status.code !== 'direct') {
    lines.push(`模式: ${status.mode} · 状态: ${status.code} · 当前路由: 直连`)
  } else {
    lines.push('模式: direct · 当前路由: 直连（无全局代理）')
  }

  const ruleSummary = status.routingPolicy === 'only'
    ? `分流=仅指定域名走代理 (${status.proxyHostsCount ?? 0} 条)`
    : `绕过规则=${status.noProxyCount ?? 0} 条`
  lines.push(
    `选项: 自动回退直连=${status.fallbackDirect !== false ? '开启' : '关闭'} · 子进程环境变量=${status.exportedEnv ? '已导出' : '未导出'} · 本地回环直连=${status.bypassLoopback ? '开' : '关'} · 局域网直连=${status.bypassLan ? '开' : '关'} · ${ruleSummary}`,
  )

  if (status.harnessSync?.state && status.harnessSync.state !== 'idle') {
    lines.push(`web_fetch 同步: ${status.harnessSync.state}${status.harnessSync.via ? ` (${status.harnessSync.via})` : ''}`)
  }

  if (extra.detectedSystemProxy?.endpoint) {
    lines.push(`检测到的系统代理: ${extra.detectedSystemProxy.endpoint} (${extra.detectedSystemProxy.source || 'os'})`)
  }

  const provEntries = Object.entries(status.providers ?? {})
  if (provEntries.length > 0) {
    const summary = provEntries.map(([id, st]) => {
      if (st.fallbackActive) return `${id}: 直连(已回退自 ${st.configuredEndpoint || st.mode})`
      if (st.route === 'direct') return `${id}: 直连`
      if (st.code === 'applied') {
        const flag = st.reachable === false ? ' [不可达]' : ''
        return `${id}: ${st.route} → ${st.endpoint}${flag}`
      }
      return `${id}: 跟随全局 (${st.code})`
    }).join(' | ')
    lines.push(`供应商覆盖 (${provEntries.length}): ${summary}`)
  }

  if (extra.diagnosis?.ok) {
    const d = extra.diagnosis
    const via = d.effectiveRoute === 'direct'
      ? `直连 (${d.decision}${d.matchedRule ? `: ${d.matchedRule}` : ''})`
      : `${d.effectiveRoute} → ${d.endpoint}`
    lines.push(`URL 路由诊断 [${d.url}${d.provider ? ` @ ${d.provider}` : ''}]: ${via}`)
  }

  return lines.join('\n')
}

const GENERIC_TOOL_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: true,
    required: ['ok', 'summary'],
    properties: {
      ok: { type: 'boolean' },
      summary: { type: 'string' },
    },
  },
  render(_args, value) {
    const { summary, ...payload } = value && typeof value === 'object' ? value : { summary: '' }
    return [{
      type: 'text',
      text: `${summary ?? ''}\n\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``,
    }]
  },
}

function presentCard(title, kind, rawInput) {
  return {
    card: 'generic',
    title,
    kind,
    ...(rawInput ? { rawInput } : {}),
  }
}

/**
 * Create the 3 model-facing Agent tools (`proxy_status`, `proxy_test`, `proxy_set`)
 * and the shared mutation/probe helpers also used by the `/proxy` slash command.
 *
 * @param deps - `{ engine, getSection, persistPatch, resolveProbeTarget, collectProviders }`.
 */
export function createAgentProxyController(deps) {
  const {
    engine,
    getSection,
    persistPatch,
    resolveProbeTarget,
    collectProviders,
    getDefaultProvider,
  } = deps

  async function inspectStatus(options = {}) {
    const force = Boolean(options.refresh)
    try {
      await engine.refreshSystemProxyAsync(force ? 0 : 2_000)
    } catch {}
    const [detectedSystemProxy, health] = await Promise.all([
      engine.peekSystemProxyAsync(force).catch(() => null),
      engine.checkRoutesHealth(force).catch(() => ({ proxyReachable: null, proxyReachableError: null, providers: {} })),
    ])
    const base = engine.getStatus()
    const mergedProviders = {}
    for (const [id, entry] of Object.entries(base?.providers ?? {})) {
      const ph = health.providers?.[id]
      mergedProviders[id] = ph
        ? { ...entry, reachable: ph.reachable, reachableError: ph.error ?? null }
        : entry
    }
    const currentSection = getSection()
    const status = base
      ? {
          ...base,
          providers: mergedProviders,
          proxyReachable: health.proxyReachable ?? base.proxyReachable ?? null,
          proxyReachableError: health.proxyReachableError ?? base.proxyReachableError ?? null,
        }
      : null

    const targetProvider = typeof options.provider === 'string' ? options.provider.trim() : ''
    const rawUrl = typeof options.url === 'string' ? options.url.trim() : ''
    const rawDiag = rawUrl ? engine.diagnoseUrl(rawUrl, targetProvider) : null
    const diagnosis = rawDiag
      ? (rawDiag.ok ? rawDiag : { ...rawDiag, error: redactAnyUrl(rawDiag.error) })
      : null
    const includeLogs = Boolean(options.includeLogs)
    const logLimit = Number(options.logLimit) > 0 ? Math.min(Math.floor(Number(options.logLimit)), 50) : 20
    const recentRequests = includeLogs && typeof engine.getRequestLog === 'function'
      ? engine.getRequestLog(logLimit)
      : null
    const rawProviderTarget = targetProvider && typeof resolveProbeTarget === 'function'
      ? resolveProbeTarget(targetProvider, currentSection.providers?.[targetProvider]?.testUrl ?? '')
      : null
    const providerTarget = rawProviderTarget
      ? {
          ...rawProviderTarget,
          url: redactAnyUrl(rawProviderTarget.url),
          ...(rawProviderTarget.autoUrl ? { autoUrl: redactAnyUrl(rawProviderTarget.autoUrl) } : {}),
        }
      : null
    const availableProviders = typeof collectProviders === 'function' ? collectProviders() : []
    const safePresets = (currentSection.presets ?? []).map((u) => redactProxyUrl(u))

    let summary = formatHumanProxyStatus(status, { detectedSystemProxy, diagnosis })
    if (recentRequests && recentRequests.length > 0) {
      summary = `${summary}\n${formatHumanRequestLog(recentRequests, status?.requestLogCount ?? recentRequests.length)}`
    }
    return {
      ok: Boolean(status?.ok),
      summary,
      status,
      detectedSystemProxy: detectedSystemProxy ?? null,
      presets: safePresets,
      ...(diagnosis ? { diagnosis } : {}),
      ...(recentRequests ? { recentRequests } : {}),
      ...(providerTarget ? { providerProbeTarget: providerTarget } : {}),
      ...(availableProviders.length > 0 ? { availableProviders } : {}),
    }
  }

  async function runTest(options = {}) {
    const currentSection = getSection()
    const provider = typeof options.provider === 'string' ? options.provider.trim() : ''
    const rawUrl = typeof options.url === 'string' ? options.url.trim() : ''
    let targetUrl = ''
    let targetSource = 'default'

    if (rawUrl) {
      const parsed = normalizeProbeUrl(rawUrl, {
        loopbackRules: currentSection.loopbackRules,
        lanRules: currentSection.lanRules,
      })
      if (!parsed) {
        const safeRaw = redactAnyUrl(rawUrl)
        return {
          ok: false,
          code: 'invalid-url',
          summary: `测试失败：无效的 HTTP(S) URL "${safeRaw}"`,
          error: `Invalid HTTP(S) URL: ${safeRaw}`,
        }
      }
      targetUrl = parsed
      targetSource = 'custom'
    } else if (provider && typeof resolveProbeTarget === 'function') {
      const resolved = resolveProbeTarget(provider, currentSection.providers?.[provider]?.testUrl ?? '')
      targetUrl = resolved.url
      targetSource = resolved.source
    } else {
      targetUrl = DEFAULT_TEST_URL
      targetSource = 'default'
    }

    const wantExit = options.detectExitIp !== undefined
      ? Boolean(options.detectExitIp)
      : currentSection.detectExitIp !== false
    const isDefault204 = targetUrl === DEFAULT_TEST_URL

    const diag = engine.diagnoseUrl(targetUrl, provider || undefined)
    const isLocalTarget = Boolean(
      diag?.ok && (
        diag.decision === 'bypass-loopback'
        || diag.decision === 'bypass-lan'
        || (diag.effectiveRoute === 'direct' && isLocalOrLanProbeHost(diag.hostname, diag.port, currentSection.loopbackRules, currentSection.lanRules))
      ),
    )
    const shouldProbeExit = wantExit && !isLocalTarget
    const expectedVia = diag?.ok ? (diag.effectiveRoute === 'direct' ? 'direct' : 'proxy') : 'auto'

    const exitAbort = shouldProbeExit ? new AbortController() : null
    const exitPromise = shouldProbeExit
      ? engine.probeExitInfo({
          provider: provider || undefined,
          via: expectedVia,
          signal: exitAbort.signal,
          force: true,
        }).catch(() => null)
      : null

    let conn
    try {
      conn = await engine.testConnection({
        provider: provider || undefined,
        url: targetUrl,
        acceptAnyHttp: !isDefault204,
      })
    } catch (err) {
      exitAbort?.abort()
      throw err
    }

    let exit = null
    let exitError = null
    if (!shouldProbeExit || !conn.ok) {
      exitAbort?.abort()
    } else if (exitPromise) {
      let exitRes = null
      if (conn.route === 'direct' && expectedVia === 'proxy') {
        exitAbort?.abort()
        exitRes = await engine.probeExitInfo({
          provider: provider || undefined,
          via: 'direct',
          force: true,
        }).catch(() => null)
      } else if (conn.route !== 'direct' && expectedVia === 'direct') {
        exitAbort?.abort()
        exitRes = await engine.probeExitInfo({
          provider: provider || undefined,
          via: 'proxy',
          force: true,
        }).catch(() => null)
      } else {
        exitRes = await exitPromise
      }
      if (exitRes?.ok) {
        exit = {
          ip: exitRes.ip ?? null,
          country: exitRes.country ?? null,
          region: exitRes.region ?? null,
          city: exitRes.city ?? null,
          org: exitRes.org ?? null,
          colo: exitRes.colo ?? null,
          source: exitRes.source ?? null,
        }
      } else if (exitRes) {
        exitError = {
          code: exitRes.code ?? 'network-error',
          error: exitRes.error ?? 'Exit-IP probe failed',
        }
      }
    }

    const safeTargetUrl = redactAnyUrl(targetUrl)
    const via = conn.route === 'direct' || !conn.endpoint
      ? (conn.fallbackActive ? '直连（代理不可达已自动回退）' : (conn.bypassed ? '直连（命中绕过规则）' : '直连'))
      : `${conn.route} → ${conn.endpoint}`
    const exitText = formatExitLine(exit)
    const headline = conn.ok
      ? `连通性测试成功 (${conn.latencyMs} ms, HTTP ${conn.status}) · ${via}${exitText ? ` · 出口: ${exitText}` : ''}`
      : `连通性测试失败 [${conn.code}] (${conn.latencyMs} ms) · ${via} · ${conn.error || '连接失败'}`
    const detailLines = [
      headline,
      `目标地址: ${safeTargetUrl}${provider ? ` (供应商: ${provider}, 来源: ${targetSource})` : ''}`,
      `实际路径: ${via} → ${safeTargetUrl}${conn.fallbackReason ? ` [回退原因: ${conn.fallbackReason}]` : ''}`,
      `响应指标: ${conn.latencyMs} ms${conn.status ? ` · HTTP ${conn.status}` : ''}${conn.error ? ` · 错误: ${conn.error}` : ''}`,
    ]
    if (exitText) {
      const extraGeo = [exit.region ? `地区: ${exit.region}` : '', exit.source ? `探测源: ${exit.source}` : '']
        .filter(Boolean)
        .join(' · ')
      detailLines.push(`真实出口: ${exitText}${extraGeo ? ` (${extraGeo})` : ''}`)
    } else if (exitError) {
      detailLines.push(`出口探测: 未获取到 [${exitError.code}] ${exitError.error}`)
    }
    const summary = detailLines.join('\n')

    return {
      ok: Boolean(conn.ok),
      summary,
      provider: provider || null,
      targetSource,
      ...conn,
      target: safeTargetUrl,
      exit,
      exitError,
    }
  }

  let writeChain = Promise.resolve()

  function updateProxyConfig(input = {}) {
    const run = writeChain.then(() => updateProxyConfigUnlocked(input))
    writeChain = run.catch(() => {})
    return run
  }

  async function updateProxyConfigUnlocked(input = {}) {
    const current = getSection()
    const patch = {}
    const changes = []

    const hasGlobalMode = input.mode !== undefined && input.mode !== ''
    const hasGlobalProxy = input.proxy !== undefined

    if (hasGlobalMode && !PROXY_MODES.includes(input.mode)) {
      return {
        ok: false,
        code: 'invalid-mode',
        summary: `配置失败：无效的全局模式 "${input.mode}"（可选 direct / system / manual）`,
      }
    }

    let nextProxy = current.proxy
    if (hasGlobalProxy) {
      const trimmed = String(input.proxy ?? '').trim()
      if (trimmed) {
        try {
          nextProxy = normalizeProxyUrl(trimmed).url
        } catch (err) {
          return {
            ok: false,
            code: 'invalid-proxy-url',
            summary: `配置失败：代理地址无效 (${err?.message ?? String(err)})`,
          }
        }
      } else {
        nextProxy = ''
      }
      patch.proxy = nextProxy
      changes.push(`proxy=${nextProxy ? redactProxyUrl(nextProxy) : '(empty)'}`)
    }

    const effectiveMode = hasGlobalMode
      ? input.mode
      : (hasGlobalProxy && nextProxy && !input.provider ? 'manual' : current.mode)

    if (effectiveMode === 'manual' && (hasGlobalMode || hasGlobalProxy)) {
      const candidate = hasGlobalProxy ? nextProxy : (nextProxy || current.presets?.[0] || '')
      if (!candidate) {
        return {
          ok: false,
          code: 'manual-missing-proxy',
          summary: '配置失败：切换到 manual（手动代理）模式时必须提供 proxy 代理地址（如 127.0.0.1:7897 或 socks5://127.0.0.1:1080）',
        }
      }
      if (!nextProxy && candidate) {
        nextProxy = candidate
        patch.proxy = candidate
        changes.push(`proxy=${redactProxyUrl(candidate)}`)
      }
      const nextPresets = mergeNoProxyRules(current.presets, [nextProxy])
      if (nextPresets.length !== (current.presets?.length ?? 0)) {
        patch.presets = nextPresets
      }
    }

    if (hasGlobalMode || effectiveMode !== current.mode) {
      patch.mode = effectiveMode
      changes.push(`mode=${effectiveMode}`)
    }

    if (typeof input.fallback_direct === 'boolean') {
      patch.fallbackDirect = input.fallback_direct
      changes.push(`fallbackDirect=${input.fallback_direct}`)
    }
    if (typeof input.export_env === 'boolean') {
      patch.exportEnv = input.export_env
      changes.push(`exportEnv=${input.export_env}`)
    }
    if (typeof input.bypass_loopback === 'boolean') {
      patch.bypassLoopback = input.bypass_loopback
      changes.push(`bypassLoopback=${input.bypass_loopback}`)
    }
    if (typeof input.bypass_lan === 'boolean') {
      patch.bypassLan = input.bypass_lan
      changes.push(`bypassLan=${input.bypass_lan}`)
    }

    let nextNoProxy = Array.isArray(current.noProxy) ? [...current.noProxy] : []
    let noProxyTouched = false
    if (Array.isArray(input.no_proxy)) {
      nextNoProxy = mergeNoProxyRules(input.no_proxy.flatMap((x) => parseNoProxyList(x)))
      noProxyTouched = true
    }
    if (Array.isArray(input.add_no_proxy) && input.add_no_proxy.length > 0) {
      nextNoProxy = mergeNoProxyRules(nextNoProxy, input.add_no_proxy.flatMap((x) => parseNoProxyList(x)))
      noProxyTouched = true
    }
    if (Array.isArray(input.remove_no_proxy) && input.remove_no_proxy.length > 0) {
      const removeSet = new Set(
        input.remove_no_proxy.flatMap((x) => parseNoProxyList(x)).map((r) => r.toLowerCase()),
      )
      nextNoProxy = nextNoProxy.filter((r) => !removeSet.has(String(r).toLowerCase()))
      noProxyTouched = true
    }
    if (noProxyTouched) {
      patch.noProxy = nextNoProxy
      changes.push(`noProxy=[${nextNoProxy.length} rules]`)
    }

    if (input.routing_policy !== undefined) {
      const nextPolicy = String(input.routing_policy).trim()
      if (!ROUTING_POLICIES.includes(nextPolicy)) {
        return {
          ok: false,
          code: 'invalid-routing-policy',
          summary: `配置失败：分流模式 "${nextPolicy}" 无效（可选 bypass / only）`,
        }
      }
      patch.routingPolicy = nextPolicy
      changes.push(`routingPolicy=${nextPolicy}`)
    }

    let nextProxyHosts = Array.isArray(current.proxyHosts) ? [...current.proxyHosts] : []
    let proxyHostsTouched = false
    if (Array.isArray(input.proxy_hosts)) {
      nextProxyHosts = mergeNoProxyRules(input.proxy_hosts.flatMap((x) => parseNoProxyList(x)))
      proxyHostsTouched = true
    }
    if (Array.isArray(input.add_proxy_hosts) && input.add_proxy_hosts.length > 0) {
      nextProxyHosts = mergeNoProxyRules(nextProxyHosts, input.add_proxy_hosts.flatMap((x) => parseNoProxyList(x)))
      proxyHostsTouched = true
    }
    if (Array.isArray(input.remove_proxy_hosts) && input.remove_proxy_hosts.length > 0) {
      const removeSet = new Set(
        input.remove_proxy_hosts.flatMap((x) => parseNoProxyList(x)).map((r) => r.toLowerCase()),
      )
      nextProxyHosts = nextProxyHosts.filter((r) => !removeSet.has(String(r).toLowerCase()))
      proxyHostsTouched = true
    }
    if (proxyHostsTouched) {
      patch.proxyHosts = nextProxyHosts
      changes.push(`proxyHosts=[${nextProxyHosts.length} rules]`)
    }

    const hasProvFields = input.provider_mode !== undefined
      || input.provider_proxy !== undefined
      || input.provider_test_url !== undefined
    if (hasProvFields && !(input.provider !== undefined && String(input.provider).trim())) {
      return {
        ok: false,
        code: 'missing-provider',
        summary: '配置失败：修改供应商覆盖字段（provider_mode / provider_proxy / provider_test_url）时必须同时指定 provider ID',
      }
    }

    if (input.provider !== undefined && String(input.provider).trim()) {
      const provId = String(input.provider).trim()
      if (!hasProvFields) {
        return {
          ok: false,
          code: 'missing-provider-fields',
          summary: `配置失败：指定供应商 "${provId}" 时必须同时提供至少一个供应商字段（provider_mode / provider_proxy / provider_test_url）`,
        }
      }
      if (FORBIDDEN_PROVIDER_IDS.has(provId)) {
        return {
          ok: false,
          code: 'invalid-provider-id',
          summary: `配置失败：供应商 ID "${provId}" 无效`,
        }
      }
      const prevProv = (current.providers && Object.hasOwn(current.providers, provId))
        ? current.providers[provId]
        : { mode: 'inherit', proxy: '', testUrl: '' }
      let nextProvProxy = prevProv.proxy ?? ''
      if (input.provider_proxy !== undefined) {
        const rawP = String(input.provider_proxy ?? '').trim()
        if (rawP) {
          try {
            nextProvProxy = normalizeProxyUrl(rawP).url
          } catch (err) {
            return {
              ok: false,
              code: 'invalid-provider-proxy',
              summary: `配置失败：供应商 "${provId}" 代理地址无效 (${err?.message ?? String(err)})`,
            }
          }
        } else {
          nextProvProxy = ''
        }
      }
      const nextProvMode = input.provider_mode !== undefined
        ? String(input.provider_mode).trim()
        : (input.provider_proxy !== undefined && nextProvProxy ? 'manual' : prevProv.mode)
      if (!PROVIDER_MODES.includes(nextProvMode)) {
        return {
          ok: false,
          code: 'invalid-provider-mode',
          summary: `配置失败：供应商 "${provId}" 的模式 "${nextProvMode}" 无效（可选 inherit / direct / system / manual）`,
        }
      }
      if (nextProvMode === 'manual' && !nextProvProxy) {
        return {
          ok: false,
          code: 'provider-manual-missing-proxy',
          summary: `配置失败：供应商 "${provId}" 设为 manual 时必须提供 provider_proxy 地址`,
        }
      }
      let nextProvTestUrl = prevProv.testUrl ?? ''
      if (input.provider_test_url !== undefined) {
        const rawTestUrl = String(input.provider_test_url ?? '').trim()
        if (rawTestUrl) {
          const parsedTestUrl = normalizeProbeUrl(rawTestUrl, {
            loopbackRules: current.loopbackRules,
            lanRules: current.lanRules,
          })
          if (!parsedTestUrl) {
            return {
              ok: false,
              code: 'invalid-provider-test-url',
              summary: `配置失败：供应商 "${provId}" 测试地址无效 "${redactAnyUrl(rawTestUrl)}"`,
            }
          }
          nextProvTestUrl = parsedTestUrl
        } else {
          nextProvTestUrl = ''
        }
      }

      const nextProviders = {}
      for (const [id, cfg] of Object.entries(current.providers ?? {})) {
        if (FORBIDDEN_PROVIDER_IDS.has(id)) continue
        nextProviders[id] = {
          mode: cfg.mode ?? 'inherit',
          proxy: cfg.proxy ?? '',
          testUrl: cfg.testUrl ?? '',
        }
      }
      if (nextProvMode === 'inherit' && !nextProvTestUrl) {
        delete nextProviders[provId]
      } else {
        nextProviders[provId] = {
          mode: nextProvMode,
          proxy: nextProvMode === 'manual'
            ? nextProvProxy
            : (input.provider_proxy !== undefined ? nextProvProxy : (prevProv.proxy ?? '')),
          testUrl: nextProvTestUrl,
        }
      }
      patch.providers = nextProviders
      changes.push(`provider[${provId}]=${nextProvMode}${nextProvMode === 'manual' ? `(${redactProxyUrl(nextProvProxy)})` : ''}`)
    }

    if (Object.keys(patch).length === 0) {
      const snap = await inspectStatus({ refresh: false })
      return {
        ok: true,
        changed: false,
        summary: `未传入任何需要变更的代理字段。\n${snap.summary}`,
        status: snap.status,
      }
    }

    try {
      await persistPatch(patch)
    } catch (err) {
      return {
        ok: false,
        code: 'persist-failed',
        summary: `配置保存失败：${err?.message ?? String(err)}`,
      }
    }
    await engine.flushHarnessSync()
    const health = await engine.checkRoutesHealth(true).catch(() => null)
    const rawStatus = engine.getStatus()
    let status = rawStatus
    if (rawStatus && health) {
      const mergedProviders = {}
      for (const [id, entry] of Object.entries(rawStatus.providers ?? {})) {
        const ph = health.providers?.[id]
        mergedProviders[id] = ph
          ? { ...entry, reachable: ph.reachable, reachableError: ph.error ?? null }
          : entry
      }
      status = {
        ...rawStatus,
        providers: mergedProviders,
        proxyReachable: health.proxyReachable ?? rawStatus.proxyReachable ?? null,
        proxyReachableError: health.proxyReachable !== null
          ? (health.proxyReachableError ?? null)
          : (rawStatus.proxyReachableError ?? null),
      }
    }
    const summary = `已更新代理配置 (${changes.join(', ')})\n${formatHumanProxyStatus(status)}`
    return {
      ok: true,
      changed: true,
      changes,
      summary,
      status,
      proxyReachable: health?.proxyReachable ?? status?.proxyReachable ?? null,
    }
  }

  const tools = [
    {
      name: 'proxy_status',
      host: 'independent',
      description:
        'Inspect the active DeepSeek Harness outbound proxy configuration, live proxy port reachability, automatic direct-fallback state, OS system proxy, bypass rules, per-provider overrides, and optionally diagnose how a specific URL or model provider is routed.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          refresh: {
            type: 'boolean',
            description: 'Force re-detect OS system proxy settings and re-probe proxy TCP liveness.',
          },
          url: {
            type: 'string',
            description: 'Optional URL or hostname (e.g. "https://api.github.com" or "192.168.1.10:8080") to diagnose whether it routes via proxy or direct and which rule matched.',
          },
          provider: {
            type: 'string',
            description: 'Optional LLM provider ID (e.g. "openai", "anthropic", "deepseek-official") to inspect its effective route and probe URL.',
          },
          include_logs: {
            type: 'boolean',
            description: 'Include recent sanitized outbound request route logs (method, host/path, provider, route decision, HTTP status/error, latency).',
          },
        },
      },
      output: GENERIC_TOOL_OUTPUT,
      isConcurrencySafe: () => true,
      presentCall: (args) => {
        const safeUrl = args?.url ? redactAnyUrl(args.url) : ''
        return presentCard(
          safeUrl ? `Inspect proxy route for ${safeUrl}` : 'Read outbound proxy status',
          'read',
          safeUrl || args?.provider || undefined,
        )
      },
      execute: (args) => inspectStatus({
        refresh: Boolean(args?.refresh),
        url: args?.url,
        provider: args?.provider,
        includeLogs: Boolean(args?.include_logs),
      }),
    },
    {
      name: 'proxy_test',
      host: 'independent',
      description:
        'Test live outbound HTTP(S) connectivity, latency, and real egress IP / country / region through the global proxy route or a specific model provider override.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: {
            type: 'string',
            description: 'Optional target HTTP(S) URL to probe (defaults to gstatic generate_204 or the provider API origin).',
          },
          provider: {
            type: 'string',
            description: 'Optional LLM provider ID to test through that provider override route.',
          },
          detect_exit_ip: {
            type: 'boolean',
            description: 'Also detect real outbound exit IP, country/city, and ISP/ASN.',
          },
        },
      },
      output: GENERIC_TOOL_OUTPUT,
      isConcurrencySafe: () => true,
      presentCall: (args) => {
        const safeUrl = args?.url ? redactAnyUrl(args.url) : ''
        return presentCard(
          args?.provider ? `Test proxy connectivity (${args.provider})` : 'Test outbound proxy connectivity',
          'search',
          safeUrl || args?.provider || undefined,
        )
      },
      execute: (args) => runTest({
        url: args?.url,
        provider: args?.provider,
        detectExitIp: args?.detect_exit_ip,
      }),
    },
    {
      name: 'proxy_set',
      host: 'independent',
      description:
        'Switch global outbound proxy mode (direct / system / manual), configure a manual HTTP(S)/SOCKS5 proxy URL, toggle automatic fallback-to-direct or child-process env export, update noProxy bypass rules, or set/clear a per-provider proxy override. Applies live without a restart.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: {
            type: 'string',
            enum: PROXY_MODES,
            description: 'Global routing mode: "direct", "system" (follow OS proxy), or "manual".',
          },
          proxy: {
            type: 'string',
            description: 'Global manual proxy URL (e.g. "http://127.0.0.1:7897", "socks5://127.0.0.1:1080", or "127.0.0.1:7897").',
          },
          fallback_direct: {
            type: 'boolean',
            description: 'Automatically fall back to direct when the configured proxy endpoint is unreachable, and auto-recover when it returns.',
          },
          export_env: {
            type: 'boolean',
            description: 'Export HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY to child processes.',
          },
          bypass_loopback: {
            type: 'boolean',
            description: 'Keep localhost / loopback traffic direct.',
          },
          bypass_lan: {
            type: 'boolean',
            description: 'Keep private LAN & *.local traffic direct.',
          },
          no_proxy: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replace the custom global noProxy bypass list.',
          },
          add_no_proxy: {
            type: 'array',
            items: { type: 'string' },
            description: 'Append one or more bypass rules to noProxy without overwriting existing rules.',
          },
          remove_no_proxy: {
            type: 'array',
            items: { type: 'string' },
            description: 'Remove specific rules from noProxy.',
          },
          routing_policy: {
            type: 'string',
            enum: ROUTING_POLICIES,
            description: 'Global split-routing policy: "bypass" (proxy all except noProxy) or "only" (direct all except proxy_hosts).',
          },
          proxy_hosts: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replace the allowlist of domains/IPs/CIDRs routed via proxy when routing_policy is "only".',
          },
          add_proxy_hosts: {
            type: 'array',
            items: { type: 'string' },
            description: 'Append one or more host rules to proxy_hosts without overwriting existing rules.',
          },
          remove_proxy_hosts: {
            type: 'array',
            items: { type: 'string' },
            description: 'Remove specific rules from proxy_hosts.',
          },
          provider: {
            type: 'string',
            description: 'Model provider ID to configure a per-provider override (e.g. "openai", "deepseek-official").',
          },
          provider_mode: {
            type: 'string',
            enum: PROVIDER_MODES,
            description: 'Override mode for `provider`: "inherit" (clear override), "direct", "system", or "manual".',
          },
          provider_proxy: {
            type: 'string',
            description: 'Manual proxy URL for `provider` when `provider_mode` is "manual".',
          },
          provider_test_url: {
            type: 'string',
            description: 'Optional custom connectivity test URL for `provider` (empty string resets to auto).',
          },
        },
      },
      output: GENERIC_TOOL_OUTPUT,
      isConcurrencySafe: () => false,
      presentCall: (args) => {
        const parts = []
        if (args?.mode) parts.push(`mode=${args.mode}`)
        if (args?.proxy) parts.push(redactAnyUrl(args.proxy))
        if (args?.provider) {
          const provProxy = args?.provider_proxy ? `(${redactAnyUrl(args.provider_proxy)})` : ''
          parts.push(`${args.provider}:${args.provider_mode || 'update'}${provProxy}`)
        }
        return presentCard('Update outbound proxy settings', 'other', parts.join(' ') || undefined)
      },
      execute: (args) => updateProxyConfig(args ?? {}),
    },
  ]

  const commandUsage = [
    '出站网络代理命令用法：',
    '  /proxy                       查看当前出站代理状态与端口连通性',
    '  /proxy status [url]          查看状态，或诊断某个 URL 走代理还是直连',
    '  /proxy why <url> [供应商id]   诊断某个 URL 的路由命中规则与分流原因（别名 route）',
    '  /proxy log [数量|clear]       查看或清空最近出站请求路由日志',
    '  /proxy direct                切换全局为直连（别名 off）',
    '  /proxy system                切换全局为跟随系统代理（别名 sys）',
    '  /proxy manual <代理地址>      切换全局为手动代理（支持 http/https/socks5 或 host:port）',
    '  /proxy test [url|供应商id]    测试当前代理连通性、延迟与真实出口地区/IP',
    '  /proxy fallback <on|off>     开启或关闭「代理不可达自动回退直连」',
    '  /proxy provider <id> <inherit|direct|system|manual> [代理地址]',
  ].join('\n')

  /** Human `/proxy` slash command definition for `ctx.commands.register()`. */
  const command = {
    name: 'proxy',
    description: '查看、测试、诊断或切换出站网络代理（status / why / log / direct / system / manual / test / fallback / provider）',
    input: {
      hint: '[status [url] | why <url> [provider] | log [clear] | direct | system | manual <url> | test [url|provider] | fallback <on|off> | provider <id> <mode> [url]]',
    },
    async handler({ rawInput, agent, sessionId }) {
      const reply = (kind, text, detail) => ({
        kind,
        text: ensureExpandableCommandText(text, detail),
      })

      const text = String(rawInput ?? '').trim()
      const tokens = text ? tokenizeCommandInput(text) : []
      const sub = (tokens[0] ?? 'status').toLowerCase()

      if (sub === 'help' || sub === '?' || sub === '-h' || sub === '--help') {
        return reply('success', commandUsage)
      }

      if (sub === 'why' || sub === 'route' || sub === 'diag' || sub === 'diagnose') {
        const argUrl = tokens[1] ?? ''
        const argProv = tokens[2] ?? ''
        if (!argUrl) {
          return reply('error', '用法：/proxy why <URL或域名> [供应商id]', '示例：/proxy why https://api.openai.com/v1/models 或 /proxy why 192.168.1.10:8080')
        }
        try { await engine.refreshSystemProxyAsync(2_000) } catch {}
        const diag = engine.diagnoseUrl(argUrl, argProv)
        return reply(diag.ok ? 'success' : 'error', formatHumanDiagnosis(diag))
      }

      if (sub === 'log' || sub === 'logs') {
        const rawArg = tokens[1] ?? ''
        const arg = rawArg.toLowerCase()
        if (arg === 'clear' || arg === 'clean' || arg === 'reset') {
          const cleared = typeof engine.clearRequestLog === 'function' ? engine.clearRequestLog() : 0
          return reply(
            'success',
            `已清空出站请求路由日志（共清理 ${cleared} 条记录）`,
            '后续新发出的 HTTP(S) / 模型请求将自动记录。',
          )
        }
        let limit = 15
        if (rawArg) {
          if (!/^\d+$/.test(rawArg) || Number(rawArg) < 1) {
            return reply('error', `无效参数 "${redactAnyUrl(rawArg)}"`, '用法：/proxy log [1-80] 或 /proxy log clear')
          }
          limit = Math.min(Number(rawArg), 80)
        }
        const total = engine.getStatus()?.requestLogCount ?? 0
        const entries = typeof engine.getRequestLog === 'function' ? engine.getRequestLog(limit) : []
        return reply('success', formatHumanRequestLog(entries, total || entries.length))
      }

      if (!text || sub === 'status' || sub === 'st') {
        const argUrl = tokens[0] ? (tokens[1] ?? '') : ''
        const argProv = tokens[0] ? (tokens[2] ?? '') : ''
        const res = await inspectStatus({ refresh: true, url: argUrl, provider: argProv })
        if (argUrl && res.diagnosis && !res.diagnosis.ok) {
          return reply('error', `URL 路由诊断失败: ${redactAnyUrl(res.diagnosis.error || argUrl)}`, '请输入有效的域名或 HTTP(S) URL。')
        }
        return reply('success', res.summary)
      }

      if (sub === 'direct' || sub === 'off' || sub === 'none') {
        const res = await updateProxyConfig({ mode: 'direct' })
        return reply(res.ok ? 'success' : 'error', res.summary)
      }

      if (sub === 'system' || sub === 'sys' || sub === 'auto') {
        const res = await updateProxyConfig({ mode: 'system' })
        return reply(res.ok ? 'success' : 'error', res.summary)
      }

      if (sub === 'manual') {
        const rawProxy = tokens[1] ?? ''
        const res = await updateProxyConfig(rawProxy ? { mode: 'manual', proxy: rawProxy } : { mode: 'manual' })
        return reply(res.ok ? 'success' : 'error', res.summary)
      }

      if (sub === 'fallback' || sub === 'failopen') {
        const flag = (tokens[1] ?? '').toLowerCase()
        if (!flag) {
          const cur = getSection().fallbackDirect !== false
          return reply(
            'success',
            `代理不可达自动回退直连当前为：${cur ? '开启 (on)' : '关闭 (off)'}`,
            cur
              ? '当前策略：配置的代理端口离线/拒绝连接时自动回退直连，端口恢复后约 2 秒内自动切回代理。可用 /proxy fallback off 切换为严格阻断。'
              : '当前策略：严格代理模式（Fail-Closed）— 配置的代理端口离线时直接报错阻断，绝不泄漏本机直连 IP。可用 /proxy fallback on 开启自动回退。',
          )
        }
        if (flag === 'on' || flag === 'true' || flag === '1') {
          const res = await updateProxyConfig({ fallback_direct: true })
          return reply(res.ok ? 'success' : 'error', res.summary)
        }
        if (flag === 'off' || flag === 'false' || flag === '0') {
          const res = await updateProxyConfig({ fallback_direct: false })
          return reply(res.ok ? 'success' : 'error', res.summary)
        }
        return reply('error', `无效参数 "${tokens[1]}"`, '请使用 /proxy fallback on 或 /proxy fallback off')
      }

      if (sub === 'test' || sub === 'probe' || sub === 'ping') {
        const target = tokens[1] ?? ''
        if (!target) {
          const routedProvider = agent?.session?.requestHeader?.()?.config?.provider
          const activeProvider = routedProvider
            || agent?.options?.provider
            || (typeof getDefaultProvider === 'function' ? getDefaultProvider(sessionId || '') : '')
            || ''
          const res = await runTest(activeProvider ? { provider: activeProvider } : {})
          return reply(res.ok ? 'success' : 'error', res.summary)
        }
        if (!target.includes('://')) {
          const current = getSection()
          const knownProviders = new Set([
            ...Object.keys(current.providers ?? {}),
            ...((typeof collectProviders === 'function' ? collectProviders() : []).map((p) => p.id)),
          ])
          if (knownProviders.has(target)) {
            const res = await runTest({ provider: target })
            return reply(res.ok ? 'success' : 'error', res.summary)
          }
        }
        const res = await runTest({ url: target })
        return reply(res.ok ? 'success' : 'error', res.summary)
      }

      if (sub === 'provider' || sub === 'prov') {
        const provId = tokens[1] ?? ''
        const provMode = (tokens[2] ?? '').toLowerCase()
        const provProxy = tokens[3] ?? ''
        if (!provId || !provMode) {
          return reply(
            'error',
            '用法：/proxy provider <供应商id> <inherit|direct|system|manual> [代理地址]',
            '示例：/proxy provider openai manual 127.0.0.1:7897 或 /proxy provider deepseek-official direct',
          )
        }
        const res = await updateProxyConfig({
          provider: provId,
          provider_mode: provMode,
          ...(provProxy ? { provider_proxy: provProxy } : {}),
        })
        return reply(res.ok ? 'success' : 'error', res.summary)
      }

      // Shorthand: `/proxy 127.0.0.1:7897` or `/proxy socks5://127.0.0.1:1080`
      // Reject URLs with a non-root pathname/query/hash so `/proxy https://api.openai.com/v1/models`
      // does not silently hijack global proxy settings.
      if (tokens.length === 1) {
        try {
          const normalized = normalizeProxyUrl(tokens[0]).url
          const parsed = new URL(normalized)
          if ((parsed.pathname === '' || parsed.pathname === '/') && !parsed.search && !parsed.hash) {
            const res = await updateProxyConfig({ mode: 'manual', proxy: normalized })
            return reply(res.ok ? 'success' : 'error', res.summary)
          }
        } catch {
          // Fall through to unknown subcommand message.
        }
      }

      return reply('error', `未知子命令 "${redactAnyUrl(tokens[0])}"`, commandUsage)
    },
  }

  return {
    inspectStatus,
    runTest,
    updateProxyConfig,
    tools,
    command,
  }
}
