// dsh-proxy browser half: the General settings group (with a legacy row
// fallback for DSH < 0.4) and the sidebar switch.
//
// The Host row's Config is the single source of truth. This module reads and
// writes it through ctx.configForms (the settings domain's shared form) and
// reads the Host's applied-route snapshot from /api/dsh-proxy/status. It draws
// its own controls on host theme tokens instead of loading a UI package, so a
// renamed primitive cannot blank the settings row.
window.__ModuleLoader__.load({
  id: '@xwvyu/dsh-proxy',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-proxy'
    const STATUS_PATH = 'api/dsh-proxy/status'
    const MODES = ['direct', 'system', 'manual']

    const COPY = {
      zh: {
        title: '网络代理',
        modeLabel: '代理模式',
        description: '控制 Harness 进程内出站请求的走向；子进程是否跟随由“导出环境变量”决定。本地回环默认直连。保存即生效，无需重启。',
        direct: '直连',
        system: '跟随系统',
        manual: '手动代理',
        proxy: '代理地址',
        bypass: '直连地址（每行一个）',
        exportEnv: '让之后启动的子进程也使用代理',
        bypassLoopback: '本地回环始终直连',
        placeholder: 'http://127.0.0.1:7890 或 socks5://127.0.0.1:1080',
        bypassPlaceholder: 'corp.example\n.internal.example\n127.*',
        invalid: '请输入有效的 HTTP(S) 或 SOCKS5 代理地址',
        manualMissing: '手动代理还没有有效地址，请先在设置中填写',
        saveFailed: '保存失败；配置可能已在别处修改，请重试',
        readOnly: '当前设置只读',
        loading: '读取中…',
        statusTitle: 'Host 最近应用的路由',
        statusUnavailable: '状态不可用（Host 版本较旧或连接已断开）',
        refresh: '刷新',
        noBypass: '无',
        quickLabel: '网络代理',
        quickHint: '编辑地址与直连规则：设置 → 通用 → 网络代理',
        source_manual: '手动配置',
        source_environment: '环境变量',
        source_windows: 'Windows 系统代理',
        source_macos: 'macOS 系统代理',
        source_none: '无来源',
        code_direct: '直连，未安装 dispatcher',
        code_applied: '已应用',
        code_system_unavailable: '没有可用的系统代理',
        code_system_pac_only: '系统代理是 PAC 脚本，无法跟随',
        code_system_detection_error: '系统代理读取失败',
        code_system_apply_error: '系统代理应用失败',
        code_manual_missing: '缺少代理地址',
        code_manual_apply_error: '配置无效',
        code_uninitialized: '尚未初始化',
      },
      en: {
        title: 'Network proxy',
        modeLabel: 'Proxy mode',
        description: 'Routes outbound requests made inside the Harness process; child processes follow only when environment export is on. Loopback stays direct. Saves apply without a restart.',
        direct: 'Direct',
        system: 'Follow system',
        manual: 'Manual proxy',
        proxy: 'Proxy URL',
        bypass: 'Bypass hosts (one per line)',
        exportEnv: 'Also use the proxy for processes started later',
        bypassLoopback: 'Always keep loopback direct',
        placeholder: 'http://127.0.0.1:7890 or socks5://127.0.0.1:1080',
        bypassPlaceholder: 'corp.example\n.internal.example\n127.*',
        invalid: 'Enter a valid HTTP(S) or SOCKS5 proxy URL',
        manualMissing: 'Manual mode has no valid URL yet; set one first',
        saveFailed: 'Save failed; the settings may have changed elsewhere. Try again',
        readOnly: 'These settings are read-only',
        loading: 'Loading…',
        statusTitle: 'Last route applied by the Host',
        statusUnavailable: 'Status unavailable (older Host or disconnected)',
        refresh: 'Refresh',
        noBypass: 'none',
        quickLabel: 'Network proxy',
        quickHint: 'Edit the URL and bypass rules: Settings → General → Network proxy',
        source_manual: 'manual config',
        source_environment: 'environment variables',
        source_windows: 'Windows system proxy',
        source_macos: 'macOS system proxy',
        source_none: 'no source',
        code_direct: 'direct, no dispatcher installed',
        code_applied: 'applied',
        code_system_unavailable: 'no usable system proxy',
        code_system_pac_only: 'system proxy is a PAC script',
        code_system_detection_error: 'system proxy detection failed',
        code_system_apply_error: 'system proxy apply failed',
        code_manual_missing: 'missing proxy URL',
        code_manual_apply_error: 'invalid configuration',
        code_uninitialized: 'not initialized yet',
      },
    }

    const CSS = `
.dshp-row{display:flex;flex-direction:column;gap:12px;padding:16px 0;font-size:13px;color:var(--dsw-alias-label-primary)}
.dshp-row-legacy{border-bottom:.5px solid var(--dsw-alias-border-l1)}
.dshp-head{display:flex;align-items:flex-start;gap:16px}
.dshp-text{display:flex;flex:1;min-width:0;flex-direction:column;gap:4px}
.dshp-title{font-size:14px;line-height:22px}
.dshp-hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dshp-seg{display:inline-flex;flex:none;padding:2px;border-radius:999px;background:var(--dsw-alias-bg-layer-2)}
.dshp-segBtn{border:0;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;padding:5px 12px;cursor:pointer;white-space:nowrap}
.dshp-segBtn:hover:not(:disabled):not([data-active="true"]){color:var(--dsw-alias-label-primary)}
.dshp-segBtn[data-active="true"]{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary)}
.dshp-segBtn:disabled{cursor:default;opacity:.6}
.dshp-segBtn:focus-visible,.dshp-input:focus-visible,.dshp-textarea:focus-visible,.dshp-linkBtn:focus-visible,.dshp-quickBtn:focus-visible,.dshp-menuItem:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dshp-form{display:flex;flex-direction:column;gap:10px}
.dshp-field{display:flex;flex-direction:column;gap:5px}
.dshp-fieldLabel{color:var(--dsw-alias-label-secondary);font-size:12px}
.dshp-input,.dshp-textarea{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}
.dshp-textarea{min-height:56px;resize:vertical}
.dshp-check{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}
.dshp-check:has(input:disabled){cursor:default;opacity:.6}
.dshp-status{display:flex;align-items:baseline;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dshp-statusText{flex:1;min-width:0}
.dshp-linkBtn{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;padding:0;cursor:pointer}
.dshp-linkBtn:disabled{opacity:.6;cursor:default}
.dshp-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.dshp-quick{position:relative;display:flex;align-items:center;justify-content:center}
.dshp-quickBtn{display:flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
.dshp-quickBtn:hover:not(:disabled),.dshp-quickBtn[aria-expanded="true"]{background:var(--dsw-alias-bg-layer-2)}
.dshp-quickBtn:disabled{cursor:default;opacity:.6}
.dshp-quickIcon{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px}
.dshp-quickDot{position:absolute;right:-1px;bottom:-1px;width:6px;height:6px;border-radius:50%;border:1.5px solid var(--dsw-specific-sidebar-fill);background:var(--dsw-alias-state-idle-primary)}
.dshp-quick[data-mode="manual"] .dshp-quickDot,.dshp-quick[data-mode="system"] .dshp-quickDot{background:var(--dsw-alias-state-success-primary)}
.dshp-quickError{position:absolute;bottom:44px;left:0;z-index:60;width:max-content;max-width:220px;padding:4px 8px;border-radius:6px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;cursor:pointer}
.dshp-menu{position:fixed;z-index:70;min-width:188px;padding:6px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px rgb(0 0 0 / 18%)}
.dshp-menuTitle{padding:4px 8px 6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px}
.dshp-menuItem{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.dshp-menuItem:hover{background:var(--dsw-alias-bg-layer-2)}
.dshp-menuItem[data-active="true"]{color:var(--dsw-alias-brand-primary)}
.dshp-menuCheck{width:12px;flex:none}
`

    /** Read a resolved value defensively: the Host may still be composing it. */
    function fromSnapshot(snapshot) {
      const value = snapshot?.value ?? {}
      const rules = Array.isArray(value.noProxy) ? value.noProxy : []
      return {
        mode: MODES.includes(value.mode) ? value.mode : 'direct',
        proxy: typeof value.proxy === 'string' ? value.proxy : '',
        noProxy: rules.join('\n'),
        exportEnv: value.exportEnv !== false,
        bypassLoopback: value.bypassLoopback !== false,
      }
    }

    /** Whether a string is a proxy URL this plugin can install. */
    function proxyValid(value) {
      try {
        const url = new URL(String(value).trim())
        return ['http:', 'https:', 'socks5:', 'socks5h:', 'socks:'].includes(url.protocol) && Boolean(url.hostname)
      } catch {
        return false
      }
    }

    /** Split the textarea into trimmed bypass rules. */
    function splitRules(text) {
      return String(text ?? '').split(/[\n,]/).map((rule) => rule.trim()).filter(Boolean)
    }

    /** Translate a Host status code or source, falling back to the raw value. */
    function label(t, prefix, value) {
      if (!value) return ''
      const key = `${prefix}_${String(value).replaceAll('-', '_')}`
      const text = t(key)
      return text === key ? String(value) : text
    }

    /** Mask credentials in a displayed proxy endpoint. */
    function displayEndpoint(url) {
      try {
        const parsed = new URL(url)
        return `${parsed.protocol}//${parsed.username || parsed.password ? '***@' : ''}${parsed.host}`
      } catch {
        return String(url ?? '')
      }
    }

    /** Subscribe to one config form with a stable subscribe/getSnapshot pair. */
    function useConfig(scope) {
      const subscribe = React.useCallback((listener) => scope.subscribe(listener), [scope])
      const getSnapshot = React.useCallback(() => scope.getSnapshot(), [scope])
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    /** The applied-route snapshot, fetched on mount and after each save. */
    function useRouteStatus(revision) {
      const [state, setState] = React.useState({ status: null, loading: true })
      const generation = React.useRef(0)
      const refresh = React.useCallback(async () => {
        const id = ++generation.current
        setState((before) => ({ ...before, loading: true }))
        try {
          const url = new URL(STATUS_PATH, document.baseURI)
          const response = await fetch(url, {
            credentials: 'same-origin',
            cache: 'no-store',
            signal: AbortSignal.timeout(5000),
          })
          const next = response.ok ? await response.json() : null
          if (id === generation.current) setState({ status: next, loading: false })
        } catch {
          if (id === generation.current) setState({ status: null, loading: false })
        }
      }, [])
      React.useEffect(() => {
        void refresh()
        return () => { generation.current += 1 }
      }, [refresh, revision])
      return { ...state, refresh }
    }

    function GlobeIcon({ size = 18 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('circle', { cx: 8, cy: 8, r: 6 }),
        h('path', { d: 'M2 8h12' }),
        h('ellipse', { cx: 8, cy: 8, rx: 3, ry: 6 }))
    }

    /** One line of the applied route, e.g. "Follow system · Windows system proxy · applied". */
    function routeSummary(t, status) {
      if (!status) return t('statusUnavailable')
      const parts = [t(status.mode) || status.mode, label(t, 'source', status.source), label(t, 'code', status.code)]
      if (status.route !== 'direct') {
        parts.push(`HTTP → ${displayEndpoint(status.httpEndpoint) || '—'}`)
        parts.push(`NO_PROXY ${status.noProxyCount}${status.bypassLoopback ? '' : ' (loopback off)'}`)
      }
      return parts.filter(Boolean).join(' · ')
    }

    /** General settings group/row: mode switch plus the manual routing fields. */
    function ProxyRow({ scope, t, asGroup = false }) {
      const snapshot = useConfig(scope)
      const [draft, setDraft] = React.useState(() => fromSnapshot(snapshot))
      const [dirty, setDirty] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState('')
      const route = useRouteStatus(snapshot.revision)

      React.useEffect(() => {
        if (dirty || snapshot.status !== 'ready') return
        setDraft(fromSnapshot(snapshot))
      }, [snapshot, dirty])

      const ready = snapshot.status === 'ready'
      const writable = ready && snapshot.writable

      const commit = async (patch) => {
        if (saving) return false
        setSaving(true)
        setError('')
        try {
          const ops = Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value }))
          const accepted = await scope.mutate(ops, snapshot.revision)
          if (!accepted) {
            setDraft(fromSnapshot(scope.getSnapshot()))
            setDirty(false)
            setError(t('saveFailed'))
            return false
          }
          setDraft(fromSnapshot(scope.getSnapshot()))
          setDirty(false)
          void route.refresh()
          return true
        } catch {
          setError(t('saveFailed'))
          return false
        } finally {
          setSaving(false)
        }
      }

      const changeMode = (mode) => {
        if (!ready || saving || mode === draft.mode) return
        setDraft((before) => ({ ...before, mode }))
        setError('')
        if (mode === 'manual' && !proxyValid(draft.proxy)) {
          // Keep the choice visible and wait for a URL instead of persisting a
          // manual mode that could not be applied.
          setDirty(true)
          return
        }
        void commit({ mode })
      }

      const commitManual = () => {
        if (!dirty || saving) return
        const url = draft.proxy.trim()
        if (!proxyValid(url)) {
          setError(t('invalid'))
          return
        }
        void commit({
          mode: 'manual',
          proxy: url,
          noProxy: splitRules(draft.noProxy),
          exportEnv: draft.exportEnv,
          bypassLoopback: draft.bypassLoopback,
        })
      }

      if (snapshot.status === 'unavailable') return null

      const field = (labelText, control) => h('label', { className: 'dshp-field' },
        h('span', { className: 'dshp-fieldLabel' }, labelText), control)

      const checkbox = (checked, disabled, onChange, text) => h('label', { className: 'dshp-check' },
        h('input', { type: 'checkbox', checked, disabled, onChange }), h('span', null, text))

      const heading = asGroup ? t('modeLabel') : t('title')

      return h('div', { className: asGroup ? 'dshp-row' : 'dshp-row dshp-row-legacy' },
        h('div', { className: 'dshp-head' },
          h('div', { className: 'dshp-text' },
            h('div', { className: 'dshp-title' }, heading),
            h('div', { className: 'dshp-hint' }, t('description'))),
          h('div', { className: 'dshp-seg', role: 'group', 'aria-label': heading },
            MODES.map((mode) => h('button', {
              key: mode,
              type: 'button',
              className: 'dshp-segBtn',
              'data-active': draft.mode === mode ? 'true' : undefined,
              'aria-pressed': draft.mode === mode,
              disabled: !writable || saving,
              onClick: () => changeMode(mode),
            }, t(mode))))),

        draft.mode === 'manual' && h('div', { className: 'dshp-form' },
          field(t('proxy'), h('input', {
            className: 'dshp-input',
            type: 'text',
            value: draft.proxy,
            placeholder: t('placeholder'),
            spellCheck: false,
            autoComplete: 'off',
            disabled: !writable || saving,
            onChange: (event) => {
              setDraft((before) => ({ ...before, proxy: event.target.value }))
              setDirty(true)
              setError('')
            },
            onKeyDown: (event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              commitManual()
            },
            onBlur: commitManual,
          })),
          field(t('bypass'), h('textarea', {
            className: 'dshp-textarea',
            rows: 3,
            value: draft.noProxy,
            placeholder: t('bypassPlaceholder'),
            spellCheck: false,
            disabled: !writable || saving,
            onChange: (event) => {
              setDraft((before) => ({ ...before, noProxy: event.target.value }))
              setDirty(true)
              setError('')
            },
            onBlur: commitManual,
          })),
          checkbox(draft.exportEnv, !writable || saving, (event) => {
            const next = event.target.checked
            setDraft((before) => ({ ...before, exportEnv: next }))
            setDirty(true)
            if (proxyValid(draft.proxy)) void commit({ exportEnv: next })
          }, t('exportEnv')),
          checkbox(draft.bypassLoopback, !writable || saving, (event) => {
            const next = event.target.checked
            setDraft((before) => ({ ...before, bypassLoopback: next }))
            setDirty(true)
            if (proxyValid(draft.proxy)) void commit({ bypassLoopback: next })
          }, t('bypassLoopback'))),

        h('div', { className: 'dshp-status' },
          h('span', { className: 'dshp-statusText' },
            `${t('statusTitle')}: ${route.loading ? t('loading') : routeSummary(t, route.status)}`),
          h('button', {
            type: 'button',
            className: 'dshp-linkBtn',
            disabled: route.loading,
            onClick: () => void route.refresh(),
          }, t('refresh'))),

        (error || (!snapshot.writable && ready)) && h('div', { className: 'dshp-error', role: 'alert' },
          error || t('readOnly')))
    }

    /** Sidebar foot action: one click opens the mode menu. */
    function ProxyQuick({ scope, t, wide }) {
      const snapshot = useConfig(scope)
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState('')
      const button = React.useRef(null)
      const popup = React.useRef(null)

      const ready = snapshot.status === 'ready'
      const value = snapshot.value ?? {}
      const mode = ready && MODES.includes(value.mode) ? value.mode : 'direct'
      const route = useRouteStatus(snapshot.revision)
      const description = ready ? routeSummary(t, route.status) : t('loading')
      const label = `${t('quickLabel')}: ${t(mode)}. ${description}. ${t('quickHint')}`

      React.useEffect(() => {
        if (!open) return undefined
        const inside = (target) => popup.current?.contains(target) || button.current?.contains(target)
        const onPointerDown = (event) => { if (!inside(event.target)) setOpen(false) }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }
        const close = () => setOpen(false)
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', close)
        window.addEventListener('scroll', close, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', close)
          window.removeEventListener('scroll', close, true)
        }
      }, [open])

      React.useEffect(() => {
        if (!error) return undefined
        const dismiss = () => setError('')
        const onPointerDown = (event) => {
          if (button.current?.contains(event.target)) return
          dismiss()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') dismiss()
        }
        const timer = window.setTimeout(dismiss, 6000)
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', dismiss)
        window.addEventListener('scroll', dismiss, true)
        return () => {
          window.clearTimeout(timer)
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', dismiss)
          window.removeEventListener('scroll', dismiss, true)
        }
      }, [error])

      const show = () => {
        const rect = button.current?.getBoundingClientRect()
        if (!rect) return
        setError('')
        setAnchor({ left: Math.round(rect.left), bottom: Math.round(window.innerHeight - rect.top + 8) })
        setOpen((before) => !before)
      }

      const select = async (next) => {
        setOpen(false)
        if (!ready || saving || next === mode) return
        if (next === 'manual' && !proxyValid(value.proxy)) {
          setError(t('manualMissing'))
          return
        }
        setSaving(true)
        setError('')
        try {
          const accepted = await scope.set('mode', next)
          if (!accepted) setError(t('saveFailed'))
        } catch {
          setError(t('saveFailed'))
        } finally {
          setSaving(false)
        }
      }

      return h('div', { className: 'dshp-quick', 'data-mode': ready ? mode : 'loading' },
        h('button', {
          ref: button,
          type: 'button',
          className: 'dshp-quickBtn',
          title: label,
          'aria-label': label,
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          disabled: !ready || saving,
          onClick: show,
        }, h('span', { className: 'dshp-quickIcon', 'aria-hidden': true },
          h(GlobeIcon, { size: wide ? 16 : 18 }),
          h('span', { className: 'dshp-quickDot' }))),

        open && anchor && h('div', {
          ref: popup,
          className: 'dshp-menu',
          role: 'menu',
          style: { left: `${anchor.left}px`, bottom: `${anchor.bottom}px` },
        },
          h('div', { className: 'dshp-menuTitle' }, t('quickLabel')),
          MODES.map((candidate) => h('button', {
            key: candidate,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': candidate === mode,
            className: 'dshp-menuItem',
            'data-active': candidate === mode ? 'true' : undefined,
            onClick: () => void select(candidate),
          },
            h('span', { className: 'dshp-menuCheck', 'aria-hidden': true }, candidate === mode ? '✓' : ''),
            t(candidate)))),

        error && h('div', { className: 'dshp-quickError', role: 'alert' }, error))
    }

    function apply(ctx) {
      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.pluginCss = NS
        tag.textContent = CSS
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, 'dsh-proxy: styles')

      ctx.effect(() => ctx.locale.register('settings.dshProxy', COPY), 'dsh-proxy: translations')

      const t = ctx.locale.bind('settings.dshProxy')
      const scope = ctx.configForms.get(NS)

      // Mount as a top-level group in General Settings (sibling of "常规", order 10)
      // on DSH 0.4+. Fall back to the legacy item row only when that slot does
      // not exist (DSH < 0.4).
      let hasGroup = false
      let disposeLegacy = null

      ctx.slots.inject('settings.general.group', () => {
        hasGroup = true
        disposeLegacy?.()
        disposeLegacy = null
        const disposeGroup = ctx.slots.register({
          name: 'settings.general.group',
          id: NS,
          order: 15,
          label: () => t('title'),
          locale: 'settings.dshProxy',
          inject: () => ({ scope, t, asGroup: true }),
        }, ProxyRow)
        return () => {
          hasGroup = false
          disposeGroup()
        }
      })

      ctx.slots.inject('settings.general.item', () => {
        if (hasGroup) return () => {}
        disposeLegacy = ctx.slots.register({
          name: 'settings.general.item',
          id: NS,
          order: 18,
          locale: 'settings.dshProxy',
          inject: () => ({ scope, t, asGroup: false }),
        }, ProxyRow)
        return () => {
          const current = disposeLegacy
          disposeLegacy = null
          current?.()
        }
      })

      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: NS,
        order: 10,
        locale: 'settings.dshProxy',
        inject: () => ({ scope, t }),
      }, ProxyQuick))
    }

    return { inject: ['slots', 'locale', 'configForms'], apply }
  },
})