// dsh-proxy browser half: the General settings group (with a legacy row
// fallback for DSH < 0.4) and the sidebar switch.
//
// The Host row's Config is the single source of truth. This module reads and
// writes it through ctx.configForms (the settings domain's shared form) and
// reads the Host's applied-route snapshot (plus discovered LLM providers) from
// /api/dsh-proxy/status. It draws its own controls on host theme tokens instead
// of loading a UI package, so a renamed primitive cannot blank the settings row.
window.__ModuleLoader__.load({
  id: '@xwvyu/dsh-proxy',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-proxy'
    const CLIENT_VERSION = '0.3.0'
    const STATUS_PATH = 'api/dsh-proxy/status'
    const TEST_PATH = 'api/dsh-proxy/test'
    const MODES = ['direct', 'system', 'manual']
    const PROVIDER_MODES = ['inherit', 'direct', 'system', 'manual']
    const DEFAULT_LOOPBACK_RULES = ['localhost', '127.0.0.0/8', '::1', '0.0.0.0']
    const DEFAULT_LAN_RULES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', 'fc00::/7', 'fe80::/10', '*.local']
    const EXTRA_LOOPBACK_SUGGESTIONS = ['host.docker.internal', '*.localhost']
    const EXTRA_LAN_SUGGESTIONS = ['100.64.0.0/10', 'host.docker.internal', '*.lan']
    const TEST_TARGETS = [
      { id: 'gstatic', url: 'https://www.gstatic.com/generate_204', label: 'gstatic (204)', host: 'gstatic.com' },
      { id: 'github', url: 'https://github.com', label: 'GitHub', host: 'github.com' },
      { id: 'openai', url: 'https://api.openai.com', label: 'OpenAI', host: 'api.openai.com' },
      { id: 'deepseek', url: 'https://api.deepseek.com', label: 'DeepSeek', host: 'api.deepseek.com' },
      { id: 'custom', url: '', label: null, host: '' },
    ]
    const STATUS_POLL_MS = 60_000
    const BARE_HOST_PORT = /^(?:[^\s@/:]+(?::[^\s@/]*)?@)?(?:\[[^\]]+\]|[^\s/:]+):\d{1,5}\/?$/

    const COPY = {
      zh: {
        title: '网络代理',
        modeLabel: '全局代理',
        description: '控制 Harness 出站流量，保存即生效，无需重启。',
        direct: '直连',
        system: '跟随系统',
        manual: '手动代理',
        proxy: '代理地址',
        bypass: '直连地址',
        bypassSystem: '额外直连地址',
        bypassHint: '每行一个，支持域名与 IPv4/IPv6 网段',
        bypassSystemHint: '每行一个，与系统绕过规则合并',
        exportEnv: '让之后启动的子进程也使用代理',
        bypassLoopback: '本地回环始终直连',
        bypassLan: '局域网地址始终直连',
        bypassLanTitle: '绕过 10.0.0.0/8、172.16.0.0/12、192.168.0.0/16、169.254.0.0/16、fc00::/7、fe80::/10 与 *.local',
        customizeRanges: '自定义范围',
        customizeRangesModified: '自定义范围（已改）',
        loopbackRangeTitle: '本地回环范围',
        lanRangeTitle: '局域网范围',
        rangeDefaultBadge: '默认',
        rangeCustomBadge: '自定义',
        rangeReset: '恢复默认',
        loopbackAddPlaceholder: 'host.docker.internal, [::1]:11434',
        lanAddPlaceholder: '192.168.10.0/24, fd00::/8, *.lan',
        rangeLoopbackDisabled: '当前未勾选「本地回环始终直连」，以下规则暂不生效',
        rangeLanDisabled: '当前未勾选「局域网地址始终直连」，以下规则暂不生效',
        rangeRemoveRule: '移除规则',
        statusLoopbackOff: '回环走代理',
        statusLanDirect: '局域网直连',
        placeholder: '127.0.0.1:7890、http://... 或 socks5://127.0.0.1:1080',
        bypassPlaceholder: 'corp.example\n.internal.example\n192.168.0.0/16',
        useSystemProxy: '填入系统代理',
        savePreset: '存为常用',
        removePreset: '移除常用代理',
        invalid: '请输入有效的代理地址（如 127.0.0.1:7890、http://... 或 socks5://...）',
        manualMissing: '手动代理还没有有效地址，请先在设置中填写',
        saveFailed: '保存失败；配置可能已在别处修改，请重试',
        readOnly: '当前设置只读',
        loading: '读取中…',
        statusTitle: 'Host 最近应用的路由',
        statusUnavailable: '状态不可用（Host 版本较旧或连接已断开）',
        refresh: '刷新',
        testConnection: '测试连接',
        testAll: '测试全部',
        testShort: '测试',
        testing: '测试中…',
        testTargetCustom: '自定义…',
        testCustomPlaceholder: '输入测试网址（如 api.anthropic.com）',
        testOk: '连接正常',
        testFailed: '连接失败',
        testVia: '经',
        testBypassed: '直连（绕过）',
        test_invalid_url: '测试地址无效',
        test_proxy_auth: '代理需要鉴权 (407)',
        test_refused: '连接被拒绝（代理端口未启动？）',
        test_timeout: '连接超时',
        test_dns: '域名解析失败',
        test_http_error: 'HTTP 响应异常',
        test_network_error: '网络错误',
        noBypass: '无',
        quickLabel: '网络代理',
        quickOverrides: '个供应商覆盖',
        quickHint: '编辑地址、直连规则与按供应商覆盖：设置 → 通用设置 → 网络代理',
        menuRefreshSystem: '刷新系统',
        menuTestConnection: '测试连接',
        statusBadgeActive: '代理中',
        statusBadgeDirect: '直连',
        statusBadgeError: '异常',
        bypassCountLabel: '条绕过',
        providersTitle: '按模型供应商覆盖',
        providersHint: '默认跟随全局代理，开启「单独配置」可独立指定路由。',
        providersEmpty: '未检测到已启用的模型供应商，可在下方手动输入供应商 ID 添加。',
        providerInherit: '同全局',
        providerOverrideToggle: '单独配置',
        providerPlaceholder: '添加供应商 ID（如 anthropic、openai）',
        providerAdd: '添加',
        providerRemove: '移除',
        providerAppliedDirect: '强制直连（绕过全局代理）',
        providerPendingUrl: '请输入代理地址后生效（当前仍同全局）',
        providerFallback: '未生效，已回退全局',
        restartRequired: '插件已更新，请重启 DSH 生效',
        restartVersions: '插件已更新（{from} → {to}），请重启 DSH 生效',
        restartOldHost: '插件后端仍为旧版本，请重启 DSH 加载 {to}',
        source_manual: '手动配置',
        source_provider: '供应商覆盖',
        source_environment: '环境变量',
        source_windows: 'Windows 系统代理',
        source_macos: 'macOS 系统代理',
        source_linux_gnome: 'GNOME 系统代理',
        source_linux_kde: 'KDE 系统代理',
        source_none: '无来源',
        code_direct: '未启用全局代理',
        directSummary: '直连（未启用全局代理）',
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
        modeLabel: 'Global proxy',
        description: 'Routes Harness outbound traffic live without a restart.',
        direct: 'Direct',
        system: 'Follow system',
        manual: 'Manual proxy',
        proxy: 'Proxy URL',
        bypass: 'Bypass hosts',
        bypassSystem: 'Extra bypass hosts',
        bypassHint: 'One per line — domains or IPv4/IPv6 CIDR',
        bypassSystemHint: 'One per line, merged with OS bypass list',
        exportEnv: 'Also use the proxy for processes started later',
        bypassLoopback: 'Always keep loopback direct',
        bypassLan: 'Always keep LAN addresses direct',
        bypassLanTitle: 'Bypass 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, fc00::/7, fe80::/10, and *.local',
        customizeRanges: 'Customize ranges',
        customizeRangesModified: 'Customize ranges (edited)',
        loopbackRangeTitle: 'Loopback range',
        lanRangeTitle: 'LAN range',
        rangeDefaultBadge: 'default',
        rangeCustomBadge: 'custom',
        rangeReset: 'Reset defaults',
        loopbackAddPlaceholder: 'host.docker.internal, [::1]:11434',
        lanAddPlaceholder: '192.168.10.0/24, fd00::/8, *.lan',
        rangeLoopbackDisabled: 'Loopback bypass is unchecked; these rules are currently inactive',
        rangeLanDisabled: 'LAN bypass is unchecked; these rules are currently inactive',
        rangeRemoveRule: 'Remove rule',
        statusLoopbackOff: 'loopback proxied',
        statusLanDirect: 'LAN direct',
        placeholder: '127.0.0.1:7890, http://... or socks5://127.0.0.1:1080',
        bypassPlaceholder: 'corp.example\n.internal.example\n192.168.0.0/16',
        useSystemProxy: 'Use system proxy',
        savePreset: 'Save preset',
        removePreset: 'Remove preset',
        invalid: 'Enter a valid proxy URL (e.g. 127.0.0.1:7890, http://... or socks5://...)',
        manualMissing: 'Manual mode has no valid URL yet; set one first',
        saveFailed: 'Save failed; the settings may have changed elsewhere. Try again',
        readOnly: 'These settings are read-only',
        loading: 'Loading…',
        statusTitle: 'Last route applied by the Host',
        statusUnavailable: 'Status unavailable (older Host or disconnected)',
        refresh: 'Refresh',
        testConnection: 'Test connection',
        testAll: 'Test all',
        testShort: 'Test',
        testing: 'Testing…',
        testTargetCustom: 'Custom…',
        testCustomPlaceholder: 'Enter test URL (e.g. api.anthropic.com)',
        testOk: 'Reachable',
        testFailed: 'Failed',
        testVia: 'via',
        testBypassed: 'Direct (bypass)',
        test_invalid_url: 'Invalid test URL',
        test_proxy_auth: 'Proxy authentication required (407)',
        test_refused: 'Connection refused (proxy port not running?)',
        test_timeout: 'Connection timed out',
        test_dns: 'DNS lookup failed',
        test_http_error: 'Unexpected HTTP status',
        test_network_error: 'Network error',
        noBypass: 'none',
        quickLabel: 'Network proxy',
        quickOverrides: 'provider override(s)',
        quickHint: 'Edit URL, bypass rules, and per-provider overrides: Settings → General → Network proxy',
        menuRefreshSystem: 'Refresh',
        menuTestConnection: 'Test',
        statusBadgeActive: 'Proxying',
        statusBadgeDirect: 'Direct',
        statusBadgeError: 'Issue',
        bypassCountLabel: 'bypass',
        providersTitle: 'Per-provider overrides',
        providersHint: 'Follows global proxy by default. Toggle Custom to override.',
        providersEmpty: 'No active model providers detected. Enter a provider ID below to add one.',
        providerInherit: 'Global',
        providerOverrideToggle: 'Custom',
        providerPlaceholder: 'Add provider ID (e.g. anthropic, openai)',
        providerAdd: 'Add',
        providerRemove: 'Remove',
        providerAppliedDirect: 'Forced direct (bypasses global proxy)',
        providerPendingUrl: 'Enter a proxy URL to apply (currently following global)',
        providerFallback: 'inactive, falling back to global',
        restartRequired: 'Plugin updated. Restart DSH to apply',
        restartVersions: 'Plugin updated ({from} → {to}). Restart DSH to apply',
        restartOldHost: 'Host is running an older version. Restart DSH to load {to}',
        source_manual: 'manual config',
        source_provider: 'provider override',
        source_environment: 'environment variables',
        source_windows: 'Windows system proxy',
        source_macos: 'macOS system proxy',
        source_linux_gnome: 'GNOME system proxy',
        source_linux_kde: 'KDE system proxy',
        source_none: 'no source',
        code_direct: 'no global proxy',
        directSummary: 'Direct (no global proxy)',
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
.dshp-row,.dshp-menu,.dshp-ddMenu{
  --dshp-font-sans:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif);
  --dshp-font-mono:var(--ds-font-family-code,ui-monospace,"SF Mono","Cascadia Mono",Menlo,Consolas,"Liberation Mono",monospace);
  --dshp-fill-subtle:color-mix(in srgb,var(--dsw-alias-label-primary) 4.2%,transparent);
  --dshp-fill-control:color-mix(in srgb,var(--dsw-alias-label-primary) 6.5%,transparent);
  --dshp-fill-hover:color-mix(in srgb,var(--dsw-alias-label-primary) 10.5%,transparent);
  --dshp-hairline:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);
  --dshp-hairline-strong:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent);
  --dshp-frost-bg:rgb(246 246 244 / 76%);
  --dshp-frost-border:rgb(0 0 0 / 7%);
  --dshp-frost-shadow:0 16px 40px -12px rgb(0 0 0 / 16%),0 2px 8px -2px rgb(0 0 0 / 6%);
  font-family:var(--dshp-font-sans);
}
[data-ds-dark-theme] .dshp-row,[data-ds-dark-theme] .dshp-menu,[data-ds-dark-theme] .dshp-ddMenu,.dark .dshp-row,.dark .dshp-menu,.dark .dshp-ddMenu{
  --dshp-fill-subtle:rgb(255 255 255 / 4%);
  --dshp-fill-control:rgb(255 255 255 / 7.5%);
  --dshp-fill-hover:rgb(255 255 255 / 12%);
  --dshp-hairline:rgb(255 255 255 / 8%);
  --dshp-hairline-strong:rgb(255 255 255 / 16%);
  --dshp-frost-bg:rgb(32 33 36 / 74%);
  --dshp-frost-border:rgb(255 255 255 / 10%);
  --dshp-frost-shadow:0 20px 48px -12px rgb(0 0 0 / 60%),0 4px 12px rgb(0 0 0 / 32%);
}
.dshp-row{display:flex;flex-direction:column;gap:18px;padding:12px 0 20px;font-size:13px;color:var(--dsw-alias-label-primary)}
.dshp-row-legacy{border-bottom:1px solid var(--dshp-hairline)}
.dshp-card{display:flex;flex-direction:column;gap:16px;padding:18px 20px;border-radius:16px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-subtle)}
.dshp-headWrap{display:flex;flex-direction:column;gap:6px}
.dshp-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.dshp-text{display:flex;flex:1;min-width:200px;flex-direction:column;gap:5px}
.dshp-titleRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dshp-title{font-size:15px;font-weight:600;letter-spacing:0;line-height:22px;color:var(--dsw-alias-label-primary)}
.dshp-hint{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:21px}
.dshp-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:500;line-height:17px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dshp-badge[data-state="active"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 11%,transparent);color:var(--dsw-alias-state-success-primary,#16a34a)}
.dshp-badge[data-state="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 11%,transparent);color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-state-idle-primary,#9ca3af)}
.dshp-dot[data-state="active"]{background:var(--dsw-alias-state-success-primary,#16a34a)}
.dshp-dot[data-state="error"]{background:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-dot[data-state="warn"]{background:var(--dsw-alias-state-warn-primary,#d97706)}
.dshp-seg{display:inline-flex;flex:none;padding:3px;border-radius:10px;background:var(--dshp-fill-control);gap:2px}
.dshp-segBtn{border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;font-weight:500;line-height:18px;padding:5px 12px;cursor:pointer;white-space:nowrap;transition:color .15s ease,background-color .15s ease}
.dshp-segBtn:hover:not(:disabled):not([data-active="true"]){color:var(--dsw-alias-label-primary)}
.dshp-segBtn[data-active="true"]{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgb(0 0 0 / 7%)}
.dshp-segBtn:disabled{cursor:default;opacity:.5}
.dshp-segSm{padding:2px;border-radius:9px}
.dshp-segSm .dshp-segBtn{font-size:12px;line-height:16px;padding:4px 10px;border-radius:7px}
.dshp-segBtn:focus-visible,.dshp-input:focus-visible,.dshp-textarea:focus-visible,.dshp-ddTrigger:focus-visible,.dshp-ddItem:focus-visible,.dshp-pillBtn:focus-visible,.dshp-linkBtn:focus-visible,.dshp-quickBtn:focus-visible,.dshp-menuItem:focus-visible,.dshp-btn:focus-visible,.dshp-iconBtn:focus-visible,.dshp-tokenBtn:focus-visible,.dshp-tokenDel:focus-visible,.dshp-suggestToken:focus-visible,.dshp-check:has(.dshp-checkNative:focus-visible){outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.dshp-form{display:flex;flex-direction:column;gap:14px}
.dshp-field{display:flex;flex-direction:column;gap:7px}
.dshp-fieldHead{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dshp-fieldLabel{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500}
.dshp-fieldSub{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:12px;line-height:18px}
.dshp-inputRow{display:flex;align-items:center;gap:8px}
.dshp-inputRow .dshp-input{flex:1;min-width:0}
.dshp-input,.dshp-textarea{box-sizing:border-box;width:100%;padding:8px 11px;border:1px solid var(--dshp-hairline);border-radius:10px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);font-family:var(--dshp-font-mono);font-size:13px;line-height:20px;transition:border-color .15s ease,box-shadow .15s ease}
.dshp-input:hover:not(:disabled),.dshp-textarea:hover:not(:disabled){border-color:var(--dshp-hairline-strong)}
.dshp-input:focus,.dshp-textarea:focus{outline:none;border-color:var(--dsw-alias-label-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dshp-input::placeholder{font-family:var(--dshp-font-sans);font-size:13px;color:var(--dsw-alias-label-secondary);opacity:.65}
.dshp-inputMono::placeholder,.dshp-textarea::placeholder{font-family:var(--dshp-font-mono);font-size:13px;color:var(--dsw-alias-label-secondary);opacity:.65}
.dshp-inputSm{padding:7px 11px;font-size:13px;border-radius:9px}
.dshp-rangePanel .dshp-input{background:var(--dsw-alias-bg-overlay)}
.dshp-textarea{min-height:66px;resize:vertical}
.dshp-dd{position:relative;display:inline-flex}
.dshp-ddTrigger{display:inline-flex;align-items:center;gap:5px;padding:4.5px 10px 4.5px 11px;border-radius:8px;border:0;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease}
.dshp-ddTrigger:hover:not(:disabled),.dshp-ddTrigger[aria-expanded="true"]{background:var(--dshp-fill-hover)}
.dshp-ddTrigger:disabled{opacity:.5;cursor:default}
.dshp-ddMenu{position:fixed;z-index:999;min-width:210px;padding:5px;border-radius:16px;border:1px solid var(--dshp-frost-border);background:var(--dshp-frost-bg);backdrop-filter:blur(28px) saturate(180%);-webkit-backdrop-filter:blur(28px) saturate(180%);box-shadow:var(--dshp-frost-shadow);display:flex;flex-direction:column}
.dshp-ddMenuScroll{max-height:240px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.dshp-ddItem{display:flex;align-items:center;justify-content:space-between;gap:14px;width:100%;padding:8px 12px;border:0;border-radius:11px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:450;line-height:18px;text-align:left;cursor:pointer;transition:background-color .12s ease}
.dshp-ddItem:hover{background:var(--dshp-fill-control)}
.dshp-ddItem+.dshp-ddItem{position:relative}
.dshp-ddItem+.dshp-ddItem::before{content:"";position:absolute;top:0;left:12px;right:12px;height:1px;background:var(--dshp-hairline);pointer-events:none}
.dshp-ddItem:hover::before,.dshp-ddItem:hover+.dshp-ddItem::before{opacity:0}
.dshp-ddItemMain{display:flex;flex-direction:column;gap:1px;min-width:0}
.dshp-ddItemTitle{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dshp-ddHost{font-family:var(--dshp-font-mono);font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dshp-ddCheck{width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary)}
.dshp-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.dshp-token{display:inline-flex;align-items:center;gap:4px;padding:3px 5px 3px 10px;border-radius:999px;border:0;background:var(--dshp-fill-control);transition:background-color .14s ease}
.dshp-token:hover{background:var(--dshp-fill-hover)}
.dshp-tokenText{font-family:var(--dshp-font-mono);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dshp-tokenBtn{border:0;background:transparent;padding:0 2px 0 0;color:var(--dsw-alias-label-primary);font-family:var(--dshp-font-mono);font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap}
.dshp-tokenBtn:disabled{opacity:.5;cursor:default}
.dshp-tokenSys{padding:4px 10px;font-family:var(--dshp-font-sans);font-size:12px;font-weight:500}
.dshp-tokenDel{border:0;width:18px;height:18px;padding:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background-color .14s ease,color .14s ease}
.dshp-tokenDel:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 14%,transparent);color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-tokenDel:disabled{opacity:.4;cursor:default}
.dshp-suggestToken{display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;border:1px dashed var(--dshp-hairline-strong);background:transparent;color:var(--dsw-alias-label-secondary);font-family:var(--dshp-font-mono);font-size:12px;line-height:16px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.dshp-suggestToken:hover:not(:disabled){border-style:solid;border-color:transparent;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary)}
.dshp-suggestToken:disabled{opacity:.45;cursor:default}
.dshp-checks{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px}
.dshp-check{position:relative;display:inline-flex;align-items:center;gap:7px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:19px;cursor:pointer;user-select:none;transition:color .14s ease;border-radius:6px}
.dshp-check:hover,.dshp-check[data-checked="true"]{color:var(--dsw-alias-label-primary)}
.dshp-check[data-disabled="true"]{cursor:default;opacity:.55}
.dshp-checkNative{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
.dshp-checkBox{width:15px;height:15px;border-radius:4.5px;border:1.25px solid var(--dshp-hairline-strong);background:transparent;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary-inverted,#fff);transition:background-color .14s ease,border-color .14s ease}
.dshp-check[data-checked="true"] .dshp-checkBox{background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary)}
.dshp-rangeToggle{margin-left:auto}
.dshp-rangePanel{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border-radius:12px;background:var(--dshp-fill-subtle);border:1px solid var(--dshp-hairline)}
.dshp-rangeBlock{display:flex;flex-direction:column;gap:8px}
.dshp-rangeBlock+.dshp-rangeBlock{padding-top:12px;border-top:1px solid var(--dshp-hairline)}
.dshp-rangeHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dshp-rangeTitleWrap{display:inline-flex;align-items:center;gap:7px}
.dshp-rangeTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshp-rangeBadge{font-size:12px;line-height:16px;padding:1px 8px;border-radius:999px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dshp-rangeBadgeCustom{color:var(--dsw-alias-label-primary);font-weight:500}
.dshp-rangeDim{opacity:.55}
.dshp-telemetry{display:flex;align-items:center;justify-content:space-between;gap:14px;padding-top:14px;border-top:1px solid var(--dshp-hairline);flex-wrap:wrap}
.dshp-telemetryLeft{display:flex;flex-direction:column;gap:5px;min-width:0;flex:1}
.dshp-telemetryRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dshp-telemetryMain{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);line-height:19px}
.dshp-monoPill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:6px;background:var(--dshp-fill-control);font-family:var(--dshp-font-mono);font-size:12px;line-height:17px;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.dshp-metaMuted{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:18px;letter-spacing:.01em;padding-left:14px;font-variant-numeric:tabular-nums}
.dshp-statusActions{display:inline-flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.dshp-pillBtn{display:inline-flex;align-items:center;gap:5px;padding:4.5px 11px;border-radius:8px;border:0;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease}
.dshp-pillBtn:hover:not(:disabled),.dshp-pillBtn[aria-expanded="true"]{background:var(--dshp-fill-hover)}
.dshp-pillBtn:disabled{opacity:.5;cursor:default}
.dshp-pillBtnGhost{background:transparent;color:var(--dsw-alias-label-secondary)}
.dshp-pillBtnGhost:hover:not(:disabled){background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary)}
.dshp-testCustomRow{display:flex;align-items:center;gap:8px}
.dshp-testCustomRow .dshp-input{flex:1;min-width:0}
.dshp-linkBtn{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;padding:3px 8px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease}
.dshp-linkBtn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dshp-fill-control)}
.dshp-linkBtn:disabled{opacity:.5;cursor:default}
.dshp-testRes{display:flex;align-items:center;gap:6px;padding:7px 11px;border-radius:10px;font-size:12px;line-height:17px;font-variant-numeric:tabular-nums}
.dshp-testOk{color:var(--dsw-alias-state-success-primary,#16a34a);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 8%,transparent)}
.dshp-testErr{color:var(--dsw-alias-state-error-primary,#dc2626);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 8%,transparent)}
.dshp-error{color:var(--dsw-alias-state-error-primary,#dc2626);font-size:12px;line-height:18px;padding:2px 2px 0}
.dshp-section{display:flex;flex-direction:column;gap:10px}
.dshp-sectionHead{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshp-provGroup{display:flex;flex-direction:column;border-radius:16px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-subtle);overflow:hidden}
.dshp-provRow{display:flex;flex-direction:column;gap:10px;padding:12px 16px;transition:background-color .14s ease}
.dshp-provRow+.dshp-provRow{border-top:1px solid var(--dshp-hairline)}
.dshp-provRow:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 2.2%,transparent)}
.dshp-provRow[data-custom="true"]{background:color-mix(in srgb,var(--dsw-alias-label-primary) 3%,transparent)}
.dshp-provHead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshp-provInfo{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dshp-provTitleLine{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dshp-provName{font-size:14px;font-weight:550;line-height:20px;color:var(--dsw-alias-label-primary)}
.dshp-provId{font-size:12px;line-height:17px;padding:1px 7px;border-radius:5px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary);font-family:var(--dshp-font-mono)}
.dshp-provMeta{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;letter-spacing:.01em;color:var(--dsw-alias-label-secondary)}
.dshp-provControls{display:flex;align-items:center;gap:10px;flex:none}
.dshp-provOverrideBody{display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--dshp-hairline)}
.dshp-switchWrap{display:inline-flex;align-items:center;gap:7px;border:0;background:transparent;padding:2px 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:color .14s ease}
.dshp-switchWrap:hover:not(:disabled),.dshp-switchWrap[aria-checked="true"]{color:var(--dsw-alias-label-primary)}
.dshp-switchWrap:disabled{cursor:default;opacity:.5}
.dshp-switchTrack{position:relative;display:inline-block;width:30px;height:17px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent);transition:background-color .16s ease;flex:none}
.dshp-switchWrap[aria-checked="true"] .dshp-switchTrack{background:var(--dsw-alias-label-primary)}
.dshp-switchThumb{position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:var(--dsw-alias-label-primary-inverted,#fff);box-shadow:0 1px 2px rgb(0 0 0 / 20%);transition:transform .16s ease}
.dshp-switchWrap[aria-checked="true"] .dshp-switchThumb{transform:translateX(13px)}
.dshp-switchWrap:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px;border-radius:6px}
.dshp-restartBanner{display:flex;align-items:center;gap:8px;padding:9px 13px;border-radius:11px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 10%,transparent);color:var(--dsw-alias-state-warn-primary,#b45309);font-size:12px;font-weight:500;line-height:17px}
.dshp-menuRestart{margin:2px 4px 4px;padding:7px 10px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 12%,transparent);color:var(--dsw-alias-state-warn-primary,#b45309);font-size:11.5px;font-weight:500;line-height:16px}
.dshp-iconBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:15px;line-height:1;width:24px;height:24px;border-radius:50%;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background-color .14s ease,color .14s ease}
.dshp-iconBtn:hover:not(:disabled){background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary)}
.dshp-iconBtn:disabled{opacity:.45;cursor:default}
.dshp-addRow{display:flex;align-items:center;gap:8px}
.dshp-addRow .dshp-input{flex:1;min-width:0}
.dshp-btn{flex:none;padding:6.5px 14px;border:0;border-radius:9px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease}
.dshp-btn:hover:not(:disabled){background:var(--dshp-fill-hover)}
.dshp-btn:disabled{opacity:.45;cursor:default}
.dshp-quick{position:relative;display:flex;align-items:center;justify-content:center}
.dshp-quickBtn{display:flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;transition:background-color .15s ease}
.dshp-quickBtn:hover:not(:disabled),.dshp-quickBtn[aria-expanded="true"]{background:var(--dsw-alias-bg-layer-2)}
.dshp-quickBtn:disabled{cursor:default;opacity:.55}
.dshp-quickIcon{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px}
.dshp-quickDot{position:absolute;right:-1px;bottom:-1px;width:6.5px;height:6.5px;border-radius:50%;border:1.5px solid var(--dsw-specific-sidebar-fill);background:var(--dsw-alias-state-idle-primary)}
.dshp-quick[data-state="active"] .dshp-quickDot{background:var(--dsw-alias-state-success-primary)}
.dshp-quick[data-state="error"] .dshp-quickDot{background:var(--dsw-alias-state-error-primary)}
.dshp-quick[data-state="restart"] .dshp-quickDot{background:var(--dsw-alias-state-warn-primary,#d97706)}
.dshp-quickError{position:absolute;bottom:44px;left:0;z-index:60;width:max-content;max-width:240px;padding:7px 11px;border-radius:12px;background:var(--dshp-frost-bg);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border:1px solid var(--dshp-frost-border);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:17px;box-shadow:var(--dshp-frost-shadow);cursor:pointer}
.dshp-menu{position:fixed;z-index:999;min-width:236px;max-width:296px;padding:6px;border-radius:18px;border:1px solid var(--dshp-frost-border);background:var(--dshp-frost-bg);backdrop-filter:blur(32px) saturate(180%);-webkit-backdrop-filter:blur(32px) saturate(180%);box-shadow:var(--dshp-frost-shadow);display:flex;flex-direction:column}
.dshp-menuHeader{display:flex;flex-direction:column;gap:3px;padding:8px 12px 9px}
.dshp-menuTitleRow{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dshp-menuTitle{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;letter-spacing:-.01em;line-height:18px}
.dshp-menuStatus{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px;font-family:var(--dshp-font-mono);word-break:break-word}
.dshp-menuStatusErr{color:var(--dsw-alias-state-error-primary);font-family:var(--dshp-font-sans)}
.dshp-menuSep{height:1px;background:var(--dshp-hairline);margin:4px 10px}
.dshp-menuTestRes{margin:4px 6px 2px;padding:6px 9px;border-radius:10px;font-size:11.5px;line-height:15px;font-variant-numeric:tabular-nums;word-break:break-word}
.dshp-menuItem{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:8.5px 12px;border:0;border-radius:11px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:450;line-height:18px;text-align:left;cursor:pointer;transition:background-color .12s ease}
.dshp-menuItem:hover:not(:disabled){background:var(--dshp-fill-control)}
.dshp-menuItem:disabled{opacity:.45;cursor:default}
.dshp-menuItemLeft{display:inline-flex;align-items:center;gap:10px;min-width:0}
.dshp-menuIcon{width:15px;height:15px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary);opacity:.82}
.dshp-menuCheck{width:15px;height:15px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary)}
`

    /** Normalize a raw providers dict from config snapshot. */
    function readProviders(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const out = {}
      for (const [rawId, entry] of Object.entries(raw)) {
        const id = String(rawId ?? '').trim()
        if (!id || !entry || typeof entry !== 'object') continue
        const mode = PROVIDER_MODES.includes(entry.mode) ? entry.mode : 'inherit'
        if (mode === 'inherit') continue
        out[id] = {
          mode,
          proxy: typeof entry.proxy === 'string' ? entry.proxy : '',
        }
      }
      return out
    }

    /** Normalize saved preset URLs from config snapshot. */
    function readPresets(raw) {
      if (!Array.isArray(raw)) return []
      const seen = new Set()
      const out = []
      for (const item of raw) {
        const normalized = normalizeClientProxy(item)
        if (!proxyValid(normalized)) continue
        const key = canonicalProxyKey(normalized)
        if (seen.has(key)) continue
        seen.add(key)
        out.push(key)
      }
      return out
    }

    /** Canonical string form for deduplicating preset URLs. */
    function canonicalProxyKey(value) {
      try {
        const url = new URL(normalizeClientProxy(value))
        if (url.protocol === 'socks5h:' || url.protocol === 'socks:') url.protocol = 'socks5:'
        return url.href.replace(/\/$/, '')
      } catch {
        return String(value ?? '').trim()
      }
    }

    /** Short, credential-redacted label for preset chips. */
    function shortProxyLabel(url) {
      try {
        const parsed = new URL(normalizeClientProxy(url))
        const auth = parsed.username || parsed.password ? '***@' : ''
        if (parsed.protocol === 'http:') return `${auth}${parsed.host}`
        return `${parsed.protocol}//${auth}${parsed.host}`
      } catch {
        return String(url ?? '')
      }
    }

    /** Deduplicate and trim a list of bypass rules. */
    function readRuleList(raw) {
      if (!Array.isArray(raw)) return []
      const seen = new Set()
      const out = []
      for (const item of raw) {
        const text = String(item ?? '').trim()
        if (!text || seen.has(text)) continue
        seen.add(text)
        out.push(text)
      }
      return out
    }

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
        loopbackRules: readRuleList(value.loopbackRules),
        bypassLan: value.bypassLan !== false,
        lanRules: readRuleList(value.lanRules),
        presets: readPresets(value.presets),
      }
    }

    /** Auto-prefix bare `host:port` with `http://` and trim whitespace. */
    function normalizeClientProxy(value) {
      const text = String(value ?? '').trim()
      if (!text) return ''
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) && BARE_HOST_PORT.test(text)) {
        return `http://${text}`
      }
      return text
    }

    /** Whether a string is a proxy URL this plugin can install. */
    function proxyValid(value) {
      try {
        const normalized = normalizeClientProxy(value)
        if (!normalized) return false
        const url = new URL(normalized)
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

    /** The applied-route snapshot, fetched on mount, revision change, and optional interval. */
    function useRouteStatus(revision, pollMs = 0) {
      const [state, setState] = React.useState({ status: null, loading: true })
      const generation = React.useRef(0)
      const refresh = React.useCallback(async (forceRedetect = false) => {
        const id = ++generation.current
        setState((before) => ({ ...before, loading: true }))
        try {
          const url = new URL(STATUS_PATH, document.baseURI)
          if (forceRedetect) url.searchParams.set('refresh', '1')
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
        void refresh(false)
        return () => { generation.current += 1 }
      }, [refresh, revision])
      React.useEffect(() => {
        if (!pollMs || pollMs <= 0) return undefined
        const timer = window.setInterval(() => {
          if (document.visibilityState === 'hidden') return
          void refresh(false)
        }, pollMs)
        return () => { window.clearInterval(timer) }
      }, [refresh, pollMs])
      return { ...state, refresh }
    }

    /** Detect whether disk or Host plugin version differs from this running client. */
    function getRestartMessage(t, status) {
      if (!status) return ''
      const hostVersion = typeof status.version === 'string' && status.version ? status.version : ''
      const diskVersion = typeof status.diskVersion === 'string' && status.diskVersion ? status.diskVersion : ''
      if (status.restartRequired || (hostVersion && diskVersion && diskVersion !== hostVersion)) {
        const from = hostVersion || '?'
        const to = diskVersion || CLIENT_VERSION
        return t('restartVersions').replace('{from}', from).replace('{to}', to)
      }
      if (!hostVersion) {
        return t('restartOldHost').replace('{to}', CLIENT_VERSION)
      }
      if (hostVersion !== CLIENT_VERSION) {
        return t('restartVersions').replace('{from}', hostVersion).replace('{to}', CLIENT_VERSION)
      }
      return ''
    }

    /** Extract host from a probe URL for concise display. */
    function displayHost(url) {
      try {
        return new URL(url).host
      } catch {
        return String(url ?? '')
      }
    }

    /** Format a connectivity probe result into a single concise line. */
    function formatTestResult(t, res) {
      if (!res) return ''
      const ms = typeof res.latencyMs === 'number' ? `${res.latencyMs} ms` : ''
      const host = res.target ? displayHost(res.target) : ''
      const via = res.route === 'direct' || !res.endpoint
        ? (res.bypassed ? t('testBypassed') : t('direct'))
        : `${t('testVia')} ${displayEndpoint(res.endpoint)}`
      const pathText = host ? `${via} → ${host}` : via
      if (res.ok) {
        const parts = [`✓ ${t('testOk')}`, pathText]
        if (res.status) parts.push(`HTTP ${res.status}`)
        if (ms) parts.push(ms)
        return parts.join(' · ')
      }
      const reason = label(t, 'test', res.code) || res.error || t('testFailed')
      const parts = [`✕ ${reason}`, pathText]
      if (res.code === 'network-error' && res.error) parts.push(res.error)
      if (ms) parts.push(ms)
      return parts.join(' · ')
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

    function CheckIcon({ size = 11 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 12 12', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      }, h('path', { d: 'M2.2 6.3 4.8 8.9 9.8 3.3' }))
    }

    function ChevronIcon({ size = 12, up = false }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 12 12', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        style: up ? { transform: 'rotate(180deg)' } : undefined,
        'aria-hidden': true, focusable: false,
      }, h('path', { d: 'M3 4.5 6 7.5 9 4.5' }))
    }

    function PulseIcon({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 14 14', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      }, h('path', { d: 'M1.5 7h2.3l1.7-4 2.5 8 1.7-4h2.8' }))
    }

    function RefreshIcon({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 14 14', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M11.8 7a4.8 4.8 0 1 1-1.2-3.2' }),
        h('path', { d: 'M11.8 2.4v2.3H9.5' }))
    }

    /** Custom frosted-glass dropdown positioned with fixed viewport coordinates (never clipped). */
    function TargetDropdown({ value, disabled, t, onChange }) {
      const [open, setOpen] = React.useState(false)
      const [pos, setPos] = React.useState(null)
      const trigger = React.useRef(null)
      const menu = React.useRef(null)
      const current = TEST_TARGETS.find((item) => item.id === value) ?? TEST_TARGETS[0]
      const currentLabel = current.label || t('testTargetCustom')

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (trigger.current?.contains(event.target) || menu.current?.contains(event.target)) return
          setOpen(false)
        }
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

      const toggle = () => {
        if (open) {
          setOpen(false)
          return
        }
        const rect = trigger.current?.getBoundingClientRect()
        if (!rect) return
        const menuHeight = 250
        const spaceBelow = window.innerHeight - rect.bottom
        const openUp = spaceBelow < menuHeight && rect.top > spaceBelow
        setPos(openUp
          ? { right: Math.max(8, Math.round(window.innerWidth - rect.right)), bottom: Math.round(window.innerHeight - rect.top + 6) }
          : { right: Math.max(8, Math.round(window.innerWidth - rect.right)), top: Math.round(rect.bottom + 6) })
        setOpen(true)
      }

      return h('div', { className: 'dshp-dd' },
        h('button', {
          ref: trigger,
          type: 'button',
          className: 'dshp-ddTrigger',
          'aria-haspopup': 'listbox',
          'aria-expanded': open,
          'aria-label': t('testConnection'),
          disabled,
          onMouseDown: (e) => e.preventDefault(),
          onClick: toggle,
        },
          h('span', null, currentLabel),
          h(ChevronIcon, { size: 11, up: open })),
        open && pos && h('div', {
          ref: menu,
          className: 'dshp-ddMenu',
          role: 'listbox',
          style: {
            right: `${pos.right}px`,
            ...(pos.top !== undefined ? { top: `${pos.top}px` } : { bottom: `${pos.bottom}px` }),
          },
        },
          TEST_TARGETS.map((item) => {
            const active = item.id === value
            return h('button', {
              key: item.id,
              type: 'button',
              role: 'option',
              'aria-selected': active,
              className: 'dshp-ddItem',
              'data-active': active ? 'true' : undefined,
              onMouseDown: (e) => e.preventDefault(),
              onClick: () => {
                setOpen(false)
                onChange(item.id)
              },
            },
              h('span', { className: 'dshp-ddItemMain' },
                h('span', { className: 'dshp-ddItemTitle' }, item.label || t('testTargetCustom')),
                item.host && h('span', { className: 'dshp-ddHost' }, item.host)),
              h('span', { className: 'dshp-ddCheck', 'aria-hidden': true },
                active && h(CheckIcon, { size: 13 })))
          })))
    }

    /** Determine the sidebar globe dot visual state from real Host routing. */
    function quickDotState(mode, status, restartMessage) {
      if (restartMessage) return 'restart'
      if (!status) return 'direct'
      if (status.route && status.route !== 'direct') return 'active'
      if (mode !== 'direct' && status.code && status.code !== 'applied' && status.code !== 'direct') return 'error'
      return 'direct'
    }

    /** Short status line inside the sidebar quick popover. */
    function quickMenuStatus(t, mode, status) {
      if (!status) return { text: t('loading'), isError: false }
      if (status.route && status.route !== 'direct') {
        const proto = status.route === 'socks5' ? 'SOCKS5' : 'HTTP'
        const ep = displayEndpoint(status.httpEndpoint || status.httpsEndpoint) || '—'
        return { text: `${proto} → ${ep}`, isError: false }
      }
      if (mode !== 'direct' && status.code && status.code !== 'direct' && status.code !== 'applied') {
        return { text: label(t, 'code', status.code), isError: true }
      }
      return { text: t('directSummary'), isError: false }
    }

    /** One line of the applied route, e.g. "Follow system · Windows system proxy · applied". */
    function routeSummary(t, status) {
      if (!status) return t('statusUnavailable')
      if (status.mode === 'direct' && status.code === 'direct') {
        return t('directSummary')
      }
      const parts = [t(status.mode) || status.mode]
      if (status.source && status.source !== 'none') parts.push(label(t, 'source', status.source))
      parts.push(label(t, 'code', status.code))
      if (status.route !== 'direct') {
        parts.push(`${status.route === 'socks5' ? 'SOCKS5' : 'HTTP'} → ${displayEndpoint(status.httpEndpoint) || '—'}`)
        const flags = []
        if (!status.bypassLoopback) flags.push(t('statusLoopbackOff'))
        if (status.bypassLan) flags.push(t('statusLanDirect'))
        const suffix = flags.length ? ` (${flags.join(', ')})` : ''
        parts.push(`NO_PROXY ${status.noProxyCount}${suffix}`)
      }
      return parts.filter(Boolean).join(' · ')
    }

    /** One-line applied route summary for a single provider override. */
    function providerStatusSummary(t, entryStatus) {
      if (!entryStatus) return ''
      if (entryStatus.code === 'direct') return t('providerAppliedDirect')
      if (entryStatus.code === 'applied') {
        const parts = []
        if (entryStatus.mode === 'system') parts.push(label(t, 'source', entryStatus.source))
        if (entryStatus.endpoint) parts.push(`${entryStatus.route === 'socks5' ? 'SOCKS5' : 'HTTP'} → ${displayEndpoint(entryStatus.endpoint)}`)
        return parts.filter(Boolean).join(' · ')
      }
      return `${label(t, 'code', entryStatus.code)} · ${t('providerFallback')}`
    }

    /** General settings group/row: global mode switch + per-provider overrides. */
    function ProxyRow({ scope, t, asGroup = false }) {
      const snapshot = useConfig(scope)
      const [draft, setDraft] = React.useState(() => fromSnapshot(snapshot))
      const [dirty, setDirty] = React.useState(false)
      const [provDrafts, setProvDrafts] = React.useState(() => readProviders(snapshot?.value?.providers))
      const [dirtyProvs, setDirtyProvs] = React.useState(() => new Set())
      const [expandedProvs, setExpandedProvs] = React.useState(() => new Set())
      const [provErrors, setProvErrors] = React.useState(() => ({}))
      const [extraProvIds, setExtraProvIds] = React.useState(() => [])
      const [newProvId, setNewProvId] = React.useState('')
      const [provSuggestOpen, setProvSuggestOpen] = React.useState(false)
      const [provSuggestPos, setProvSuggestPos] = React.useState(null)
      const provInputRef = React.useRef(null)
      const provMenuRef = React.useRef(null)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState('')
      const [globalTesting, setGlobalTesting] = React.useState(false)
      const [globalTestResult, setGlobalTestResult] = React.useState(null)
      const [testTargetId, setTestTargetId] = React.useState('gstatic')
      const [customTestUrl, setCustomTestUrl] = React.useState('')
      const [rangesOpen, setRangesOpen] = React.useState(false)
      const [newLoopbackRule, setNewLoopbackRule] = React.useState('')
      const [newLanRule, setNewLanRule] = React.useState('')
      const [testingAll, setTestingAll] = React.useState(false)
      const [provTesting, setProvTesting] = React.useState(() => ({}))
      const [provTestResults, setProvTestResults] = React.useState(() => ({}))
      const route = useRouteStatus(snapshot.revision, STATUS_POLL_MS)

      const resolveGlobalTestUrl = () => {
        if (testTargetId === 'custom') return customTestUrl.trim()
        const hit = TEST_TARGETS.find((entry) => entry.id === testTargetId)
        return hit?.url || ''
      }

      const executeProbeRequest = async (providerId, overrideUrl = '') => {
        const isProvider = Boolean(providerId)
        if (isProvider) {
          if (provTesting[providerId]) return
          setProvTesting((before) => ({ ...before, [providerId]: true }))
        } else {
          if (globalTesting) return
          setGlobalTesting(true)
        }
        try {
          const url = new URL(TEST_PATH, document.baseURI)
          const payload = isProvider
            ? { provider: providerId }
            : (overrideUrl ? { url: overrideUrl } : {})
          const response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(12000),
          })
          const result = await response.json().catch(() => null)
          const resolved = result && typeof result === 'object'
            ? result
            : { ok: false, code: 'http-error', status: response.status, error: `HTTP ${response.status}` }
          if (isProvider) {
            setProvTestResults((before) => ({ ...before, [providerId]: resolved }))
          } else {
            setGlobalTestResult(resolved)
          }
        } catch {
          const fallback = { ok: false, code: 'network-error', error: t('statusUnavailable') }
          if (isProvider) {
            setProvTestResults((before) => ({ ...before, [providerId]: fallback }))
          } else {
            setGlobalTestResult(fallback)
          }
        } finally {
          if (isProvider) {
            setProvTesting((before) => {
              const copy = { ...before }
              delete copy[providerId]
              return copy
            })
          } else {
            setGlobalTesting(false)
          }
        }
      }

      React.useEffect(() => {
        if (dirty || snapshot.status !== 'ready') return
        setDraft(fromSnapshot(snapshot))
      }, [snapshot, dirty])

      React.useEffect(() => {
        if (snapshot.status !== 'ready') return
        const persisted = readProviders(snapshot?.value?.providers)
        setProvDrafts((before) => {
          const next = { ...persisted }
          for (const id of dirtyProvs) {
            if (before[id]) next[id] = before[id]
          }
          return next
        })
      }, [snapshot, dirtyProvs])

      const ready = snapshot.status === 'ready'
      const writable = ready && snapshot.writable

      const commit = async (patch) => {
        if (saving) return false
        setSaving(true)
        setError('')
        try {
          const latest = scope.getSnapshot()
          const ops = Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value }))
          const accepted = await scope.mutate(ops, latest.revision)
          if (!accepted) {
            setDraft(fromSnapshot(scope.getSnapshot()))
            setDirty(false)
            setError(t('saveFailed'))
            return false
          }
          setDraft(fromSnapshot(scope.getSnapshot()))
          setDirty(false)
          setGlobalTestResult(null)
          void route.refresh(false)
          return true
        } catch {
          setError(t('saveFailed'))
          return false
        } finally {
          setSaving(false)
        }
      }

      const commitProviders = async (providerId, nextEntry) => {
        if (saving) return false
        setSaving(true)
        setError('')
        try {
          const latest = scope.getSnapshot()
          const nextMap = readProviders(latest?.value?.providers)
          if (!nextEntry || nextEntry.mode === 'inherit') {
            delete nextMap[providerId]
          } else {
            nextMap[providerId] = {
              mode: nextEntry.mode,
              proxy: nextEntry.mode === 'manual' ? String(nextEntry.proxy ?? '').trim() : '',
            }
          }
          const accepted = await scope.mutate(
            [{ op: 'set', path: ['providers'], value: nextMap }],
            latest.revision,
          )
          if (!accepted) {
            setError(t('saveFailed'))
            return false
          }
          setDirtyProvs((before) => {
            if (!before.has(providerId)) return before
            const copy = new Set(before)
            copy.delete(providerId)
            return copy
          })
          setProvErrors((before) => {
            if (!before[providerId]) return before
            const copy = { ...before }
            delete copy[providerId]
            return copy
          })
          setProvTestResults((before) => {
            if (!before[providerId]) return before
            const copy = { ...before }
            delete copy[providerId]
            return copy
          })
          void route.refresh(false)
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

      const commitManual = async (overrideProxy) => {
        if (saving) return false
        const raw = overrideProxy !== undefined ? overrideProxy : draft.proxy
        if (overrideProxy === undefined && !dirty) return true
        const url = normalizeClientProxy(raw)
        if (!proxyValid(url)) {
          setError(t('invalid'))
          return false
        }
        setDraft((before) => ({ ...before, mode: 'manual', proxy: url }))
        return commit({
          mode: 'manual',
          proxy: url,
          noProxy: splitRules(draft.noProxy),
          exportEnv: draft.exportEnv,
          bypassLoopback: draft.bypassLoopback,
          bypassLan: draft.bypassLan,
        })
      }

      const commitNoProxy = () => {
        if (!dirty || saving) return
        if (draft.mode === 'manual') {
          void commitManual()
          return
        }
        void commit({ noProxy: splitRules(draft.noProxy) })
      }

      const toggleFlag = (key, next) => {
        setDraft((before) => ({ ...before, [key]: next }))
        if (draft.mode !== 'manual') {
          void commit({ [key]: next })
          return
        }
        if (proxyValid(draft.proxy)) {
          const url = normalizeClientProxy(draft.proxy)
          void commit(dirty ? {
            mode: 'manual',
            proxy: url,
            noProxy: splitRules(draft.noProxy),
            exportEnv: key === 'exportEnv' ? next : draft.exportEnv,
            bypassLoopback: key === 'bypassLoopback' ? next : draft.bypassLoopback,
            bypassLan: key === 'bypassLan' ? next : draft.bypassLan,
          } : { [key]: next })
          return
        }
        setDirty(true)
      }

      const savePreset = async (rawUrl) => {
        if (!writable || saving) return
        const normalized = normalizeClientProxy(rawUrl)
        if (!proxyValid(normalized)) return
        const key = canonicalProxyKey(normalized)
        const latest = scope.getSnapshot()
        const existing = readPresets(latest?.value?.presets)
        if (existing.includes(key)) return
        await commit({ presets: [...existing, key] })
      }

      const removePreset = async (targetKey) => {
        if (!writable || saving) return
        const latest = scope.getSnapshot()
        const existing = readPresets(latest?.value?.presets)
        const next = existing.filter((item) => item !== targetKey)
        if (next.length === existing.length) return
        await commit({ presets: next })
      }

      const updateRangeRules = async (kind, nextRules) => {
        if (!writable || saving) return
        const rulesKey = kind === 'loopback' ? 'loopbackRules' : 'lanRules'
        const flagKey = kind === 'loopback' ? 'bypassLoopback' : 'bypassLan'
        const defaults = kind === 'loopback' ? DEFAULT_LOOPBACK_RULES : DEFAULT_LAN_RULES
        const cleaned = readRuleList(nextRules)
        if (cleaned.length === 0) {
          await commit({ [flagKey]: false, [rulesKey]: [] })
          return
        }
        const matchesDefault = cleaned.length === defaults.length
          && cleaned.every((rule, i) => rule === defaults[i])
        await commit({ [rulesKey]: matchesDefault ? [] : cleaned })
      }

      const addRangeRules = async (kind, rawInput) => {
        const additions = String(rawInput ?? '').split(/[\n,\s]+/).map((r) => r.trim()).filter(Boolean)
        if (!additions.length) return
        const isLoopback = kind === 'loopback'
        const current = isLoopback
          ? (draft.loopbackRules.length ? draft.loopbackRules : DEFAULT_LOOPBACK_RULES)
          : (draft.lanRules.length ? draft.lanRules : DEFAULT_LAN_RULES)
        if (isLoopback) setNewLoopbackRule('')
        else setNewLanRule('')
        await updateRangeRules(kind, [...current, ...additions])
      }

      const removeRangeRule = async (kind, targetRule) => {
        const isLoopback = kind === 'loopback'
        const current = isLoopback
          ? (draft.loopbackRules.length ? draft.loopbackRules : DEFAULT_LOOPBACK_RULES)
          : (draft.lanRules.length ? draft.lanRules : DEFAULT_LAN_RULES)
        await updateRangeRules(kind, current.filter((rule) => rule !== targetRule))
      }

      const resetRangeRules = async (kind) => {
        if (!writable || saving) return
        const rulesKey = kind === 'loopback' ? 'loopbackRules' : 'lanRules'
        await commit({ [rulesKey]: [] })
      }

      const toggleProviderOverride = (id, enabled) => {
        if (!ready || saving) return
        if (!enabled) {
          setExpandedProvs((before) => {
            if (!before.has(id)) return before
            const copy = new Set(before)
            copy.delete(id)
            return copy
          })
          setDirtyProvs((before) => {
            if (!before.has(id)) return before
            const copy = new Set(before)
            copy.delete(id)
            return copy
          })
          setProvErrors((before) => {
            if (!before[id]) return before
            const copy = { ...before }
            delete copy[id]
            return copy
          })
          if (provDrafts[id]) {
            changeProviderMode(id, 'inherit')
          }
          return
        }
        if (draft.mode === 'direct') {
          const existingProxy = provDrafts[id]?.proxy ?? ''
          setExpandedProvs((before) => {
            const copy = new Set(before)
            copy.add(id)
            return copy
          })
          setProvDrafts((before) => ({
            ...before,
            [id]: { mode: 'manual', proxy: existingProxy },
          }))
          setDirtyProvs((before) => {
            const copy = new Set(before)
            copy.add(id)
            return copy
          })
          return
        }
        changeProviderMode(id, 'direct')
      }

      const changeProviderMode = (id, mode) => {
        if (!ready || saving) return
        const current = provDrafts[id] ?? { mode: 'inherit', proxy: '' }
        if (mode === current.mode && (mode !== 'manual' || !dirtyProvs.has(id))) return
        setProvErrors((before) => {
          if (!before[id]) return before
          const copy = { ...before }
          delete copy[id]
          return copy
        })
        if (mode !== 'inherit') {
          setExpandedProvs((before) => {
            if (!before.has(id)) return before
            const copy = new Set(before)
            copy.delete(id)
            return copy
          })
        }
        const nextEntry = { mode, proxy: current.proxy ?? '' }
        setProvDrafts((before) => {
          const copy = { ...before }
          if (mode === 'inherit') delete copy[id]
          else copy[id] = nextEntry
          return copy
        })
        if (mode === 'manual' && !proxyValid(nextEntry.proxy)) {
          setDirtyProvs((before) => {
            const copy = new Set(before)
            copy.add(id)
            return copy
          })
          return
        }
        void commitProviders(id, nextEntry)
      }

      const commitProviderManual = async (id, overrideProxy) => {
        if (saving) return false
        const current = provDrafts[id]
        const raw = overrideProxy !== undefined ? overrideProxy : current?.proxy
        if (overrideProxy === undefined && (!current || current.mode !== 'manual')) return true
        const url = normalizeClientProxy(raw)
        if (!proxyValid(url)) {
          setProvErrors((before) => ({ ...before, [id]: t('invalid') }))
          return false
        }
        setProvDrafts((before) => ({ ...before, [id]: { mode: 'manual', proxy: url } }))
        setExpandedProvs((before) => {
          if (!before.has(id)) return before
          const copy = new Set(before)
          copy.delete(id)
          return copy
        })
        return commitProviders(id, { mode: 'manual', proxy: url })
      }

      const runProbe = async (providerId) => {
        const isProvider = Boolean(providerId)
        if (!isProvider) {
          if (dirty) {
            if (draft.mode === 'manual') {
              const saved = await commitManual()
              if (!saved) return
            } else {
              const saved = await commit({ noProxy: splitRules(draft.noProxy) })
              if (!saved) return
            }
          }
          const targetUrl = resolveGlobalTestUrl()
          if (testTargetId === 'custom' && !targetUrl) {
            setGlobalTestResult({ ok: false, code: 'invalid-url', error: t('test_invalid_url') })
            return
          }
          await executeProbeRequest('', targetUrl)
          return
        }
        if (dirtyProvs.has(providerId) && provDrafts[providerId]?.mode === 'manual') {
          const saved = await commitProviderManual(providerId)
          if (!saved) return
        }
        await executeProbeRequest(providerId)
      }

      const runProbeAll = async (providers) => {
        if (testingAll || saving || !providers.length) return
        setTestingAll(true)
        try {
          await Promise.all(providers.map((p) => runProbe(p.id)))
        } finally {
          setTestingAll(false)
        }
      }

      const addCustomProvider = (explicitId) => {
        const id = String(explicitId ?? newProvId).trim()
        if (!id) return
        setExtraProvIds((before) => (before.includes(id) ? before : [...before, id]))
        setNewProvId('')
        setProvSuggestOpen(false)
      }

      const openProvSuggestions = () => {
        const rect = provInputRef.current?.getBoundingClientRect()
        if (!rect) return
        const menuHeight = 248
        const spaceBelow = window.innerHeight - rect.bottom
        const openUp = spaceBelow < menuHeight && rect.top > spaceBelow
        setProvSuggestPos({
          left: Math.round(rect.left),
          width: Math.max(220, Math.round(rect.width)),
          ...(openUp
            ? { bottom: Math.round(window.innerHeight - rect.top + 6) }
            : { top: Math.round(rect.bottom + 6) }),
        })
        setProvSuggestOpen(true)
      }

      React.useEffect(() => {
        if (!provSuggestOpen) return undefined
        const onPointerDown = (event) => {
          if (provInputRef.current?.contains(event.target) || provMenuRef.current?.contains(event.target)) return
          setProvSuggestOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setProvSuggestOpen(false)
        }
        const close = () => setProvSuggestOpen(false)
        const onScroll = (event) => {
          if (provMenuRef.current?.contains(event.target)) return
          setProvSuggestOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', close)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', close)
          window.removeEventListener('scroll', onScroll, true)
        }
      }, [provSuggestOpen])

      const removeCustomProvider = (id) => {
        setExtraProvIds((before) => before.filter((item) => item !== id))
        setExpandedProvs((before) => {
          if (!before.has(id)) return before
          const copy = new Set(before)
          copy.delete(id)
          return copy
        })
        setDirtyProvs((before) => {
          if (!before.has(id)) return before
          const copy = new Set(before)
          copy.delete(id)
          return copy
        })
        setProvErrors((before) => {
          if (!before[id]) return before
          const copy = { ...before }
          delete copy[id]
          return copy
        })
        if (provDrafts[id]) {
          setProvDrafts((before) => {
            const copy = { ...before }
            delete copy[id]
            return copy
          })
          void commitProviders(id, null)
        }
      }

      if (snapshot.status === 'unavailable') return null

      const field = (labelText, control, subText) => h('label', { className: 'dshp-field' },
        h('span', { className: 'dshp-fieldHead' },
          h('span', { className: 'dshp-fieldLabel' }, labelText),
          subText && h('span', { className: 'dshp-fieldSub' }, subText)),
        control)

      const checkbox = (checked, disabled, onChange, text, title) => h('label', {
        className: 'dshp-check',
        title,
        'data-checked': checked ? 'true' : undefined,
        'data-disabled': disabled ? 'true' : undefined,
      },
        h('input', {
          type: 'checkbox',
          className: 'dshp-checkNative',
          checked,
          disabled,
          onChange,
        }),
        h('span', { className: 'dshp-checkBox', 'aria-hidden': true },
          checked && h(CheckIcon, { size: 10 })),
        h('span', null, text))

      const detectedSysEndpoint = route.status?.detectedSystemProxy?.endpoint
      const usableSysEndpoint = detectedSysEndpoint && !detectedSysEndpoint.includes('***@') ? detectedSysEndpoint : ''
      const savedPresets = draft.presets ?? []

      const renderProxyChips = (onPick) => {
        if (!usableSysEndpoint && savedPresets.length === 0) return null
        return h('div', { className: 'dshp-chips' },
          usableSysEndpoint && h('button', {
            type: 'button',
            className: 'dshp-token dshp-tokenBtn dshp-tokenSys',
            disabled: !writable || saving,
            onMouseDown: (e) => e.preventDefault(),
            onClick: () => onPick(usableSysEndpoint),
          }, `${t('useSystemProxy')} (${shortProxyLabel(usableSysEndpoint)})`),
          savedPresets.map((preset) => h('span', { key: preset, className: 'dshp-token' },
            h('button', {
              type: 'button',
              className: 'dshp-tokenBtn',
              disabled: !writable || saving,
              onMouseDown: (e) => e.preventDefault(),
              onClick: () => onPick(preset),
            }, shortProxyLabel(preset)),
            h('button', {
              type: 'button',
              className: 'dshp-tokenDel',
              title: t('removePreset'),
              'aria-label': `${t('removePreset')} ${shortProxyLabel(preset)}`,
              disabled: !writable || saving,
              onMouseDown: (e) => e.preventDefault(),
              onClick: () => void removePreset(preset),
            }, '×'))))
      }

      const canSavePreset = (rawUrl) => {
        if (!writable || !proxyValid(rawUrl)) return false
        return !savedPresets.includes(canonicalProxyKey(rawUrl))
      }

      const hasCustomRanges = draft.loopbackRules.length > 0 || draft.lanRules.length > 0

      const renderRangeEditor = (kind) => {
        const isLoopback = kind === 'loopback'
        const enabled = isLoopback ? draft.bypassLoopback : draft.bypassLan
        const customList = isLoopback ? draft.loopbackRules : draft.lanRules
        const defaults = isLoopback ? DEFAULT_LOOPBACK_RULES : DEFAULT_LAN_RULES
        const suggestions = isLoopback ? EXTRA_LOOPBACK_SUGGESTIONS : EXTRA_LAN_SUGGESTIONS
        const activeRules = customList.length > 0 ? customList : defaults
        const isCustom = customList.length > 0
        const inputValue = isLoopback ? newLoopbackRule : newLanRule
        const setInputValue = isLoopback ? setNewLoopbackRule : setNewLanRule
        const missingSuggestions = suggestions.filter((item) => !activeRules.includes(item))

        return h('div', { className: `dshp-rangeBlock${enabled ? '' : ' dshp-rangeDim'}` },
          h('div', { className: 'dshp-rangeHead' },
            h('span', { className: 'dshp-rangeTitleWrap' },
              h('span', { className: 'dshp-rangeTitle' }, t(isLoopback ? 'loopbackRangeTitle' : 'lanRangeTitle')),
              h('span', {
                className: `dshp-rangeBadge${isCustom ? ' dshp-rangeBadgeCustom' : ''}`,
              }, `${t(isCustom ? 'rangeCustomBadge' : 'rangeDefaultBadge')} · ${activeRules.length}`)),
            isCustom && h('button', {
              type: 'button',
              className: 'dshp-linkBtn',
              disabled: !writable || saving,
              onClick: () => void resetRangeRules(kind),
            }, t('rangeReset'))),
          !enabled && h('div', { className: 'dshp-hint' },
            t(isLoopback ? 'rangeLoopbackDisabled' : 'rangeLanDisabled')),
          h('div', { className: 'dshp-chips' },
            activeRules.map((rule) => h('span', { key: rule, className: 'dshp-token' },
              h('span', { className: 'dshp-tokenText' }, rule),
              h('button', {
                type: 'button',
                className: 'dshp-tokenDel',
                title: `${t('rangeRemoveRule')} ${rule}`,
                'aria-label': `${t('rangeRemoveRule')} ${rule}`,
                disabled: !writable || saving,
                onClick: () => void removeRangeRule(kind, rule),
              }, '×'))),
            missingSuggestions.map((item) => h('button', {
              key: `add-${item}`,
              type: 'button',
              className: 'dshp-suggestToken',
              disabled: !writable || saving,
              onClick: () => void addRangeRules(kind, item),
            }, `+ ${item}`))),
          h('div', { className: 'dshp-addRow' },
            h('input', {
              className: 'dshp-input dshp-inputSm dshp-inputMono',
              type: 'text',
              value: inputValue,
              placeholder: t(isLoopback ? 'loopbackAddPlaceholder' : 'lanAddPlaceholder'),
              spellCheck: false,
              autoComplete: 'off',
              disabled: !writable || saving,
              onChange: (event) => setInputValue(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void addRangeRules(kind, inputValue)
              },
            }),
            h('button', {
              type: 'button',
              className: 'dshp-btn',
              disabled: !writable || saving || !inputValue.trim(),
              onClick: () => void addRangeRules(kind, inputValue),
            }, t('providerAdd'))))
      }

      const available = Array.isArray(route.status?.availableProviders) ? route.status.availableProviders : []
      const availableById = new Map(available.map((entry) => [entry.id, entry]))
      const visibleMap = new Map()
      for (const entry of available) {
        if (entry.active) visibleMap.set(entry.id, { id: entry.id, name: entry.name || entry.id, active: true })
      }
      for (const id of [...Object.keys(provDrafts), ...extraProvIds]) {
        if (visibleMap.has(id)) continue
        const info = availableById.get(id)
        visibleMap.set(id, { id, name: info?.name || id, active: Boolean(info?.active) })
      }
      const visibleProviders = [...visibleMap.values()]
      const suggestions = available.filter((entry) => !visibleMap.has(entry.id))
      const provQuery = newProvId.trim().toLowerCase()
      const filteredSuggestions = provQuery
        ? suggestions.filter((entry) => entry.id.toLowerCase().includes(provQuery)
          || String(entry.name || '').toLowerCase().includes(provQuery))
        : suggestions
      const appliedProviders = route.status?.providers ?? {}

      const heading = asGroup ? t('modeLabel') : t('title')
      const restartMessage = getRestartMessage(t, route.status)
      const globalDotState = quickDotState(draft.mode, route.status, '')
      const globalStateText = globalDotState === 'active'
        ? t('statusBadgeActive')
        : globalDotState === 'error'
          ? t('statusBadgeError')
          : t('statusBadgeDirect')
      const activeOverrideCount = Object.keys(provDrafts).length
      const status = route.status
      const telemetryPrimary = route.loading
        ? t('loading')
        : !status
          ? t('statusUnavailable')
          : status.mode === 'direct' && status.code === 'direct'
            ? t('directSummary')
            : [
                status.source && status.source !== 'none' ? label(t, 'source', status.source) : (t(status.mode) || status.mode),
                status.code !== 'applied' ? label(t, 'code', status.code) : '',
              ].filter(Boolean).join(' · ')
      const telemetryEndpoint = !route.loading && status && status.route !== 'direct'
        ? `${status.route === 'socks5' ? 'SOCKS5' : 'HTTP'} · ${shortProxyLabel(status.httpEndpoint || status.httpsEndpoint) || '—'}`
        : ''
      const telemetryFlags = !route.loading && status && status.route !== 'direct'
        ? [
            `${status.noProxyCount} ${t('bypassCountLabel')}`,
            !status.bypassLoopback ? t('statusLoopbackOff') : '',
            status.bypassLan ? t('statusLanDirect') : '',
          ].filter(Boolean).join(' · ')
        : ''

      return h('div', { className: asGroup ? 'dshp-row' : 'dshp-row dshp-row-legacy' },
        restartMessage && h('div', { className: 'dshp-restartBanner', role: 'status' },
          `⚠ ${restartMessage}`),

        h('div', { className: 'dshp-card' },
          h('div', { className: 'dshp-headWrap' },
            h('div', { className: 'dshp-head' },
              h('div', { className: 'dshp-titleRow' },
                h('div', { className: 'dshp-title' }, heading),
                !route.loading && h('span', { className: 'dshp-badge', 'data-state': globalDotState },
                  h('span', { className: 'dshp-dot', 'data-state': globalDotState }),
                  globalStateText)),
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
            h('div', { className: 'dshp-hint' }, t('description'))),

          draft.mode !== 'direct' && h('div', { className: 'dshp-form' },
            draft.mode === 'manual' && h('div', { className: 'dshp-field' },
              h('span', { className: 'dshp-fieldLabel' }, t('proxy')),
              h('div', { className: 'dshp-inputRow' },
                h('input', {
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
                    void commitManual()
                  },
                  onBlur: () => void commitManual(),
                }),
                canSavePreset(draft.proxy) && h('button', {
                  type: 'button',
                  className: 'dshp-btn',
                  disabled: saving,
                  onMouseDown: (e) => e.preventDefault(),
                  onClick: () => void savePreset(draft.proxy),
                }, t('savePreset'))),
              renderProxyChips((picked) => void commitManual(picked))),
            field(
              draft.mode === 'system' ? t('bypassSystem') : t('bypass'),
              h('textarea', {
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
                onBlur: commitNoProxy,
              }),
              draft.mode === 'system' ? t('bypassSystemHint') : t('bypassHint'),
            )),

          h('div', { className: 'dshp-checks' },
            draft.mode !== 'direct' && checkbox(draft.exportEnv, !writable || saving, (event) => {
              toggleFlag('exportEnv', event.target.checked)
            }, t('exportEnv')),
            checkbox(draft.bypassLoopback, !writable || saving, (event) => {
              toggleFlag('bypassLoopback', event.target.checked)
            }, t('bypassLoopback')),
            checkbox(draft.bypassLan, !writable || saving, (event) => {
              toggleFlag('bypassLan', event.target.checked)
            }, t('bypassLan'), t('bypassLanTitle')),
            h('button', {
              type: 'button',
              className: 'dshp-pillBtn dshp-rangeToggle',
              'aria-expanded': rangesOpen,
              onClick: () => setRangesOpen((before) => !before),
            },
              t(hasCustomRanges ? 'customizeRangesModified' : 'customizeRanges'),
              h(ChevronIcon, { size: 12, up: rangesOpen }))),

          rangesOpen && h('div', { className: 'dshp-rangePanel' },
            renderRangeEditor('loopback'),
            renderRangeEditor('lan')),

          h('div', { className: 'dshp-telemetry' },
            h('div', { className: 'dshp-telemetryLeft', title: `${t('statusTitle')}: ${routeSummary(t, status)}` },
              h('div', { className: 'dshp-telemetryRow' },
                h('span', { className: 'dshp-dot', 'data-state': globalDotState }),
                h('span', { className: 'dshp-telemetryMain' }, telemetryPrimary),
                telemetryEndpoint && h('span', { className: 'dshp-monoPill' }, telemetryEndpoint)),
              telemetryFlags && h('div', { className: 'dshp-metaMuted' }, telemetryFlags)),
            h('span', { className: 'dshp-statusActions' },
              h(TargetDropdown, {
                value: testTargetId,
                disabled: globalTesting || saving,
                t,
                onChange: (nextId) => {
                  setTestTargetId(nextId)
                  setGlobalTestResult(null)
                },
              }),
              h('button', {
                type: 'button',
                className: 'dshp-pillBtn',
                disabled: globalTesting || saving,
                onMouseDown: (e) => e.preventDefault(),
                onClick: () => void runProbe(''),
              },
                h(PulseIcon, { size: 12 }),
                globalTesting ? t('testing') : t('testConnection')),
              h('button', {
                type: 'button',
                className: 'dshp-pillBtn dshp-pillBtnGhost',
                disabled: route.loading,
                title: t('refresh'),
                onClick: () => void route.refresh(true),
              },
                h(RefreshIcon, { size: 12 }),
                t('refresh')))),

          testTargetId === 'custom' && h('div', { className: 'dshp-testCustomRow' },
            h('input', {
              className: 'dshp-input dshp-inputSm',
              type: 'text',
              value: customTestUrl,
              placeholder: t('testCustomPlaceholder'),
              spellCheck: false,
              autoComplete: 'off',
              disabled: globalTesting || saving,
              onChange: (event) => setCustomTestUrl(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void runProbe('')
              },
            })),

          globalTestResult && h('div', {
            className: `dshp-testRes ${globalTestResult.ok ? 'dshp-testOk' : 'dshp-testErr'}`,
            role: 'status',
          }, formatTestResult(t, globalTestResult))),

        h('div', { className: 'dshp-section' },
          h('div', { className: 'dshp-sectionHead' },
            h('div', { className: 'dshp-text' },
              h('div', { className: 'dshp-titleRow' },
                h('div', { className: 'dshp-title' }, t('providersTitle')),
                activeOverrideCount > 0 && h('span', { className: 'dshp-badge' },
                  `${activeOverrideCount} ${t('quickOverrides')}`)),
              h('div', { className: 'dshp-hint' }, t('providersHint'))),
            visibleProviders.length > 0 && h('button', {
              type: 'button',
              className: 'dshp-pillBtn',
              disabled: testingAll || saving,
              onMouseDown: (e) => e.preventDefault(),
              onClick: () => void runProbeAll(visibleProviders),
            },
              h(PulseIcon, { size: 12 }),
              testingAll ? t('testing') : t('testAll'))),

          visibleProviders.length === 0
            ? h('div', { className: 'dshp-hint' }, t('providersEmpty'))
            : h('div', { className: 'dshp-provGroup' },
              visibleProviders.map((provider) => {
                const entry = provDrafts[provider.id] ?? { mode: 'inherit', proxy: '' }
                const isOverridden = entry.mode !== 'inherit' || expandedProvs.has(provider.id)
                const activeMode = entry.mode === 'inherit' ? (draft.mode === 'direct' ? 'manual' : 'direct') : entry.mode
                const appliedProv = appliedProviders[provider.id]
                const provDotState = !isOverridden
                  ? 'direct'
                  : !appliedProv
                    ? 'warn'
                    : appliedProv.code === 'applied' || appliedProv.code === 'direct'
                      ? 'active'
                      : 'error'
                const rowStatus = isOverridden
                  ? (providerStatusSummary(t, appliedProv) || t('providerPendingUrl'))
                  : `${t('providerInherit')} · ${t(draft.mode)}`
                const rowError = provErrors[provider.id] || ''
                const rowTest = provTestResults[provider.id] || null
                const isRowTesting = Boolean(provTesting[provider.id])
                const showId = provider.name !== provider.id
                return h('div', {
                  key: provider.id,
                  className: 'dshp-provRow',
                  'data-custom': isOverridden ? 'true' : undefined,
                },
                  h('div', { className: 'dshp-provHead' },
                    h('div', { className: 'dshp-provInfo' },
                      h('div', { className: 'dshp-provTitleLine' },
                        h('span', { className: 'dshp-provName' }, provider.name),
                        showId && h('span', { className: 'dshp-provId' }, provider.id)),
                      rowStatus && h('div', { className: 'dshp-provMeta' },
                        h('span', { className: 'dshp-dot', 'data-state': provDotState }),
                        h('span', null, rowStatus))),
                    h('div', { className: 'dshp-provControls' },
                      h('button', {
                        type: 'button',
                        className: 'dshp-pillBtn dshp-pillBtnGhost',
                        disabled: isRowTesting || saving,
                        onMouseDown: (e) => e.preventDefault(),
                        onClick: () => void runProbe(provider.id),
                      }, isRowTesting ? t('testing') : t('testShort')),
                      h('button', {
                        type: 'button',
                        role: 'switch',
                        'aria-checked': isOverridden,
                        'aria-label': `${provider.name} ${t('providerOverrideToggle')}`,
                        className: 'dshp-switchWrap',
                        disabled: !writable || saving,
                        onClick: () => toggleProviderOverride(provider.id, !isOverridden),
                      },
                        h('span', null, t('providerOverrideToggle')),
                        h('span', { className: 'dshp-switchTrack', 'aria-hidden': true },
                          h('span', { className: 'dshp-switchThumb' }))),
                      !provider.active && h('button', {
                        type: 'button',
                        className: 'dshp-iconBtn',
                        title: t('providerRemove'),
                        'aria-label': `${t('providerRemove')} ${provider.name}`,
                        disabled: !writable || saving,
                        onClick: () => removeCustomProvider(provider.id),
                      }, '×'))),

                  isOverridden && h('div', { className: 'dshp-provOverrideBody' },
                    h('div', { className: 'dshp-seg dshp-segSm', role: 'group', 'aria-label': provider.name },
                      MODES.map((mode) => h('button', {
                        key: mode,
                        type: 'button',
                        className: 'dshp-segBtn',
                        'data-active': activeMode === mode ? 'true' : undefined,
                        'aria-pressed': activeMode === mode,
                        disabled: !writable || saving,
                        onClick: () => changeProviderMode(provider.id, mode),
                      }, t(mode)))),

                    activeMode === 'manual' && h('div', { className: 'dshp-field' },
                      h('div', { className: 'dshp-inputRow' },
                        h('input', {
                          className: 'dshp-input dshp-inputSm',
                          type: 'text',
                          value: entry.proxy,
                          placeholder: t('placeholder'),
                          spellCheck: false,
                          autoComplete: 'off',
                          disabled: !writable || saving,
                          onChange: (event) => {
                            const nextUrl = event.target.value
                            setProvDrafts((before) => ({
                              ...before,
                              [provider.id]: { mode: 'manual', proxy: nextUrl },
                            }))
                            setDirtyProvs((before) => {
                              const copy = new Set(before)
                              copy.add(provider.id)
                              return copy
                            })
                            setProvErrors((before) => {
                              if (!before[provider.id]) return before
                              const copy = { ...before }
                              delete copy[provider.id]
                              return copy
                            })
                          },
                          onKeyDown: (event) => {
                            if (event.key !== 'Enter') return
                            event.preventDefault()
                            void commitProviderManual(provider.id)
                          },
                          onBlur: () => void commitProviderManual(provider.id),
                        }),
                        canSavePreset(entry.proxy) && h('button', {
                          type: 'button',
                          className: 'dshp-btn',
                          disabled: saving,
                          onMouseDown: (e) => e.preventDefault(),
                          onClick: () => void savePreset(entry.proxy),
                        }, t('savePreset'))),
                      renderProxyChips((picked) => void commitProviderManual(provider.id, picked)))),

                  rowTest && h('div', {
                    className: `dshp-testRes ${rowTest.ok ? 'dshp-testOk' : 'dshp-testErr'}`,
                    role: 'status',
                  }, formatTestResult(t, rowTest)),

                  rowError && h('div', { className: 'dshp-error', role: 'alert' }, rowError))
              })),

          h('div', { className: 'dshp-addRow' },
            h('input', {
              ref: provInputRef,
              className: 'dshp-input dshp-inputSm',
              type: 'text',
              value: newProvId,
              placeholder: t('providerPlaceholder'),
              spellCheck: false,
              autoComplete: 'off',
              disabled: !writable || saving,
              onFocus: () => {
                if (suggestions.length > 0) openProvSuggestions()
              },
              onClick: () => {
                if (suggestions.length > 0) openProvSuggestions()
              },
              onChange: (event) => {
                setNewProvId(event.target.value)
                if (suggestions.length > 0) openProvSuggestions()
              },
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                addCustomProvider()
              },
            }),
            provSuggestOpen && provSuggestPos && filteredSuggestions.length > 0 && h('div', {
              ref: provMenuRef,
              className: 'dshp-ddMenu dshp-ddMenuScroll',
              role: 'listbox',
              style: {
                left: `${provSuggestPos.left}px`,
                width: `${provSuggestPos.width}px`,
                ...(provSuggestPos.top !== undefined
                  ? { top: `${provSuggestPos.top}px` }
                  : { bottom: `${provSuggestPos.bottom}px` }),
              },
            }, filteredSuggestions.map((entry) => h('button', {
              key: entry.id,
              type: 'button',
              role: 'option',
              className: 'dshp-ddItem',
              onMouseDown: (e) => e.preventDefault(),
              onClick: () => addCustomProvider(entry.id),
            },
              h('span', { className: 'dshp-ddItemMain' },
                h('span', { className: 'dshp-ddItemTitle' }, entry.name || entry.id),
                entry.name && entry.name !== entry.id && h('span', { className: 'dshp-ddHost' }, entry.id))))),
            h('button', {
              type: 'button',
              className: 'dshp-btn',
              disabled: !writable || saving || !newProvId.trim(),
              onClick: () => addCustomProvider(),
            }, t('providerAdd')))),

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
      const [menuTesting, setMenuTesting] = React.useState(false)
      const [menuTestResult, setMenuTestResult] = React.useState(null)
      const button = React.useRef(null)
      const popup = React.useRef(null)

      const ready = snapshot.status === 'ready'
      const value = snapshot.value ?? {}
      const mode = ready && MODES.includes(value.mode) ? value.mode : 'direct'
      const overrideCount = ready ? Object.keys(readProviders(value.providers)).length : 0
      const route = useRouteStatus(snapshot.revision, STATUS_POLL_MS)
      const restartMessage = getRestartMessage(t, route.status)
      const dotState = ready ? quickDotState(mode, route.status, restartMessage) : 'direct'
      const menuStatus = ready ? quickMenuStatus(t, mode, route.status) : { text: t('loading'), isError: false }
      const description = ready ? routeSummary(t, route.status) : t('loading')
      const overrideNote = overrideCount > 0 ? ` (${overrideCount} ${t('quickOverrides')})` : ''
      const label = restartMessage
        ? `⚠ ${restartMessage} — ${t('quickLabel')}: ${t(mode)}${overrideNote}`
        : `${t('quickLabel')}: ${t(mode)}${overrideNote}. ${description}. ${t('quickHint')}`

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
        setOpen((before) => {
          const next = !before
          if (next) {
            setMenuTestResult(null)
            void route.refresh(false)
          }
          return next
        })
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
        setMenuTestResult(null)
        try {
          const accepted = await scope.set('mode', next)
          if (!accepted) setError(t('saveFailed'))
        } catch {
          setError(t('saveFailed'))
        } finally {
          setSaving(false)
        }
      }

      const runQuickTest = async () => {
        if (menuTesting) return
        setMenuTesting(true)
        try {
          const url = new URL(TEST_PATH, document.baseURI)
          const response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: '{}',
            signal: AbortSignal.timeout(12000),
          })
          const result = await response.json().catch(() => null)
          setMenuTestResult(result && typeof result === 'object'
            ? result
            : { ok: false, code: 'http-error', status: response.status, error: `HTTP ${response.status}` })
        } catch {
          setMenuTestResult({ ok: false, code: 'network-error', error: t('statusUnavailable') })
        } finally {
          setMenuTesting(false)
        }
      }

      return h('div', {
        className: 'dshp-quick',
        'data-mode': ready ? mode : 'loading',
        'data-state': dotState,
        'data-restart': restartMessage ? 'true' : undefined,
      },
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
          restartMessage && h('div', { className: 'dshp-menuRestart', role: 'status' },
            `⚠ ${restartMessage}`),
          h('div', { className: 'dshp-menuHeader' },
            h('div', { className: 'dshp-menuTitleRow' },
              h('span', { className: 'dshp-menuTitle' }, t('quickLabel')),
              overrideCount > 0 && h('span', { className: 'dshp-rangeBadge' }, `${overrideCount} ${t('quickOverrides')}`)),
            h('div', {
              className: `dshp-menuStatus${menuStatus.isError ? ' dshp-menuStatusErr' : ''}`,
            },
              h('span', { className: 'dshp-dot', 'data-state': dotState === 'restart' ? 'warn' : dotState }),
              h('span', null, menuStatus.text))),
          h('div', { className: 'dshp-menuSep' }),
          MODES.map((candidate) => h('button', {
            key: candidate,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': candidate === mode,
            className: 'dshp-menuItem',
            'data-active': candidate === mode ? 'true' : undefined,
            onClick: () => void select(candidate),
          },
            h('span', null, t(candidate)),
            h('span', { className: 'dshp-menuCheck', 'aria-hidden': true },
              candidate === mode && h(CheckIcon, { size: 13 })))),
          h('div', { className: 'dshp-menuSep' }),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'dshp-menuItem',
            disabled: menuTesting || saving,
            onClick: () => void runQuickTest(),
          },
            h('span', { className: 'dshp-menuItemLeft' },
              h('span', { className: 'dshp-menuIcon' }, h(PulseIcon, { size: 14 })),
              h('span', null, menuTesting ? t('testing') : t('menuTestConnection')))),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'dshp-menuItem',
            disabled: route.loading,
            onClick: () => {
              setMenuTestResult(null)
              void route.refresh(true)
            },
          },
            h('span', { className: 'dshp-menuItemLeft' },
              h('span', { className: 'dshp-menuIcon' }, h(RefreshIcon, { size: 14 })),
              h('span', null, t('menuRefreshSystem')))),
          menuTestResult && h('div', {
            className: `dshp-menuTestRes ${menuTestResult.ok ? 'dshp-testOk' : 'dshp-testErr'}`,
            role: 'status',
          }, formatTestResult(t, menuTestResult))),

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
