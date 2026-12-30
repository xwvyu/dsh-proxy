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
    const memo = typeof React.memo === 'function' ? React.memo : (comp) => comp
    const NS = 'dsh-proxy'
    const CLIENT_VERSION = '0.5.4'
    const STATUS_PATH = 'api/dsh-proxy/status'
    const TEST_PATH = 'api/dsh-proxy/test'
    const DIAGNOSE_PATH = 'api/dsh-proxy/diagnose'
    const COMMAND_PATH = 'api/dsh-proxy/command'
    const EMPTY_LIST = []
    const MODES = ['direct', 'system', 'manual']
    const PROVIDER_MODES = ['inherit', 'direct', 'system', 'manual']
    const LOG_FILTERS = ['all', 'proxied', 'direct', 'error']
    const DEFAULT_LOOPBACK_RULES = ['localhost', '127.0.0.0/8', '::1', '0.0.0.0']
    const DEFAULT_LAN_RULES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', 'fc00::/7', 'fe80::/10', '*.local']
    const EXTRA_LOOPBACK_SUGGESTIONS = ['host.docker.internal', '*.localhost']
    const EXTRA_LAN_SUGGESTIONS = ['100.64.0.0/10', 'host.docker.internal', '*.lan']
    const DEFAULT_EXIT_PROBES = [
      'https://ipinfo.io/json',
      'https://api.ip.sb/geoip',
      'https://www.cloudflare.com/cdn-cgi/trace',
    ]
    const EXTRA_EXIT_PROBE_SUGGESTIONS = [
      'https://ipwho.is/',
      'https://ipapi.co/json/',
      'https://api.ipify.org',
    ]
    const TEST_TARGETS = [
      { id: 'gstatic', url: 'https://www.gstatic.com/generate_204', label: 'gstatic (204)', host: 'gstatic.com' },
      { id: 'github', url: 'https://github.com', label: 'GitHub', host: 'github.com' },
      { id: 'openai', url: 'https://api.openai.com', label: 'OpenAI', host: 'api.openai.com' },
      { id: 'deepseek', url: 'https://api.deepseek.com', label: 'DeepSeek', host: 'api.deepseek.com' },
      { id: 'custom', url: '', label: null, labelKey: 'testTargetCustom', host: '' },
    ]
    const STATUS_POLL_ACTIVE_MS = 3_000
    const STATUS_POLL_IDLE_MS = 8_000
    const STATUS_POLL_DIRECT_MS = 30_000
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
        routingPolicyBypass: '默认走代理（排除直连）',
        routingPolicyOnly: '仅指定域名走代理',
        proxyHostsLabel: '仅走代理的地址',
        proxyHostsHint: '每行一个，未命中的请求全部直连',
        proxyHostsPlaceholder: 'api.openai.com\n.anthropic.com\n*.github.com',
        proxyHostsEmptyHint: '当前代理名单为空，所有全局请求均保持直连。',
        exportEnv: '子进程继承代理',
        exportEnvTitle: '将全局代理作为 HTTP(S)_PROXY / NO_PROXY 导出给之后启动的子进程（仅默认走代理模式生效）',
        exportEnvOnlyTitle: '「仅指定域名走代理」仅作用于本进程，操作系统环境变量不支持白名单规则',
        fallbackDirect: '端口离线回退直连',
        fallbackDirectTitle: '勾选：手动代理或系统代理残留端口离线/拒绝连接时自动回退直连，端口恢复后约 2 秒切回。取消勾选：严格代理模式（Fail-Closed），端口不可达时直接阻断报错，绝不泄漏本机直连 IP',
        fallbackStrictHint: '已关闭自动回退（严格代理模式）：代理端口离线时将直接阻断请求，不回退直连。注：跟随系统模式下若代理软件退出时关闭了系统代理开关，系统本身即为直连；单独设为「直连」的供应商仍保持直连。',
        agentTools: 'Agent 代理工具',
        agentToolsTitle: '在对话上下文同步当前代理状态，并向 Agent 提供 proxy_status / proxy_test / proxy_set 工具（用户始终可在聊天框使用 /proxy 命令）',
        bypassLoopback: '本地回环直连',
        bypassLoopbackTitle: '本地回环地址（localhost、127.0.0.0/8、::1、0.0.0.0）始终直连',
        bypassLan: '局域网直连',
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
        rangeLoopbackDisabled: '当前未勾选「本地回环直连」，以下规则暂不生效',
        rangeLanDisabled: '当前未勾选「局域网直连」，以下规则暂不生效',
        rangeRemoveRule: '移除规则',
        exitSourcesBtn: '出口源',
        exitSourcesBtnModified: '出口源（已改）',
        exitSourcesBtnOff: '出口源（已关）',
        exitSourcesTitle: '出口检测源',
        exitSourcesHint: '测试时并行竞速取最快结果，支持 JSON、Cloudflare trace 或纯文本 IP 接口。',
        exitSourcesEnable: '测试连接时自动检测出口地区 / IP',
        exitSourcesDisabled: '已关闭出口检测，测试连接将只检测目标可达性与延迟',
        exitSourcesPlaceholder: 'https://ipwho.is/, https://api.ipify.org',
        exitSourcesInvalid: '请输入有效的 http(s) 出口检测地址',
        statusLoopbackOff: '回环走代理',
        statusLanDirect: '局域网直连',
        placeholder: 'http://127.0.0.1:7890, socks5://127.0.0.1:1080',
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
        testSectionTitle: '连通性检测',
        routingSectionTitle: '分流与选项',
        testAll: '测试全部',
        testClearAll: '清空结果',
        testDismiss: '关闭测试结果',
        testShort: '测试',
        testing: '测试中…',
        testTargetExitIp: '出口地区 / IP',
        testTargetCustom: '自定义…',
        testCustomPlaceholder: 'https://api.anthropic.com',
        testOk: '连接正常',
        testExitLabel: '出口',
        testExitBtn: '查出口',
        testExitLoading: '探测出口…',
        testExitFailed: '出口不可达',
        testFallbackTag: '默认回退',
        testFailed: '连接失败',
        testVia: '经',
        testBypassed: '直连（绕过）',
        testFallbackDirect: '直连（已回退）',
        test_invalid_url: '测试地址无效',
        test_parse_error: '出口响应解析失败',
        test_proxy_auth: '代理需要鉴权 (407)',
        test_refused: '连接被拒绝',
        test_refused_proxy: '连接被拒绝（代理端口未启动？）',
        test_reset: '连接被重置',
        test_reset_proxy: '连接被重置（代理节点中断？）',
        test_timeout: '连接超时',
        test_dns: '域名解析失败',
        test_http_error: 'HTTP 响应异常',
        test_network_error: '网络错误',
        probeSource_custom: '自定义',
        probeSource_config: '已配置地址',
        probeSource_env: '环境变量',
        probeSource_default: '官方默认',
        probeSource_fallback: '未检测到接口，回退 gstatic',
        providerTestUrlLabel: '测试地址',
        providerTestUrlAuto: '留空自动测 {host}',
        providerTestUrlFallback: '留空将回退 gstatic.com',
        providerTestUrlPlaceholder: 'https://api.example.com',
        providerMetaCustomTarget: '测 {host}',
        providerMetaFallbackTarget: '未识别接口（测 gstatic）',
        noBypass: '无',
        quickLabel: '网络代理',
        quickOverrides: '个供应商覆盖',
        quickHint: '编辑地址、直连规则与按供应商覆盖：设置 → 通用设置 → 网络代理',
        menuRefreshSystem: '刷新系统',
        menuTestConnection: '测试连接',
        statusBadgeActive: '代理中',
        statusBadgeDirect: '直连',
        statusBadgeError: '异常',
        statusBadgeOffline: '网络断开',
        statusBadgeUnreachable: '代理不可达',
        statusBadgeFallback: '已回退直连',
        proxyUnreachable: '代理端口不可达',
        fallbackActiveNotice: '代理不可达，已自动回退直连',
        networkOffline: '本机网络已断开',
        bypassCountLabel: '条绕过',
        proxyHostsCountLabel: '条仅代理',
        proxyHostsListTitle: '当前仅走代理名单',
        bypassListTitle: '当前生效绕过规则',
        bypassListSystem: '系统代理自带',
        bypassListCustom: '额外直连地址',
        bypassListLoopback: '自定义本地回环',
        bypassListLan: '自定义局域网',
        bypassListEmpty: '当前没有绕过规则',
        bypassListHide: '收起',
        bypassListSummarySystem: '系统 {sys}',
        bypassListSummaryCustom: '自定义 {custom}',
        bypassListSummaryLoopback: '回环 {n}',
        bypassListSummaryLan: '局域网 {n}',
        bypassListExtraNote: '以下范围独立受下方开关控制：{flags}',
        bypassFlagLoopback: '本地回环直连',
        bypassFlagLan: '局域网直连',
        providersTitle: '按模型供应商覆盖',
        providersHint: '默认跟随全局代理，开启「单独配置」可独立指定路由。',
        providersEmpty: '未检测到已启用的模型供应商，可在下方手动输入供应商 ID 添加。',
        providerInherit: '同全局',
        providerOverrideToggle: '单独配置',
        providerPlaceholder: 'anthropic, openai, google...',
        providerAdd: '添加',
        providerRemove: '移除',
        providerManualTag: '手动添加',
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
        systemDirectSummary: '跟随系统 · 系统未开启代理，当前直连',
        code_applied: '已应用',
        code_system_unavailable: '系统未开启代理，当前直连',
        code_system_pac_only: '系统代理是 PAC 脚本，无法跟随',
        code_system_detection_error: '系统代理读取失败',
        code_system_apply_error: '系统代理应用失败',
        code_manual_missing: '缺少代理地址',
        code_manual_apply_error: '配置无效',
        code_uninitialized: '尚未初始化',
        diagSectionTitle: 'URL 连通测试与请求日志',
        diagSectionHint: '输入任意域名或 URL 实测连通性、延迟与出口地区，并查看进程内最近的出站请求日志。',
        diagToggleOpen: '展开测试与日志',
        diagToggleClose: '收起',
        diagCountBadge: '{n} 条请求',
        diagUrlTitle: '指定 URL 连通性测试',
        diagUrlHint: '发起真实连通性检测，显示实际路由、延迟与代理出口地区',
        diagUrlPlaceholder: 'api.openai.com, 192.168.1.1',
        diagScopeGlobal: '全局路由',
        diagRunBtn: '测试',
        diagTesting: '测试中…',
        diagInvalidUrl: '请输入有效的域名或 HTTP(S) URL',
        diagDecision_proxied: '未命中绕过规则 → 走代理转发',
        diagDecision_bypass_loopback: '命中本地回环直连',
        diagDecision_bypass_lan: '命中局域网直连',
        diagDecision_bypass_noproxy: '命中绕过规则',
        diagDecision_fallback_direct: '原代理不可达 → 已自动回退直连',
        diagDecision_provider_direct: '命中供应商覆盖 → 强制直连',
        diagDecision_system_direct: '跟随系统（系统未开启代理）→ 直连',
        diagDecision_direct_mode: '全局直连模式',
        logTitle: '最近出站请求日志',
        logPrivacyHint: '仅保存在内存（最近 80 条），自动剥离 URL 查询参数与代理凭据',
        logFilter_all: '全部',
        logFilter_proxied: '代理',
        logFilter_direct: '直连',
        logFilter_error: '异常',
        logClearBtn: '清空',
        logEmpty: '暂无出站请求记录（发起对话、测试连接或 web_fetch 后将在此实时显示）',
        logEmptyFiltered: '当前筛选条件下暂无记录',
        logPending: '进行中',
        logViaShort_proxied: '代理',
        logViaShort_bypass_loopback: '直连 · 回环',
        logViaShort_bypass_lan: '直连 · 局域网',
        logViaShort_bypass_noproxy: '直连 · 绕过',
        logViaShort_fallback_direct: '直连 · 已回退',
        logViaShort_provider_direct: '直连 · 供应商',
        logViaShort_system_direct: '直连 · 系统关',
        logViaShort_only_direct: '直连 · 未命中',
        logViaShort_direct_mode: '直连',
        cmdLabel: '网络代理',
        cmdDescription: '查看、测试、诊断或切换出站网络代理（status / why / log / direct / system / manual / test / fallback / provider）',
        cmdArgHint: 'status | test [url] | why <url> | log | direct | system | manual <url> | fallback <on|off> | provider <id> <mode>',
        cmdSearchPlaceholder: '选择代理操作…',
        cmdSearchEmpty: '无可用代理操作',
        cmdSearchNoResults: '没有匹配的代理操作',
        cmdGroupInspect: '状态与检测',
        cmdGroupMode: '切换全局模式',
        cmdGroupPolicy: '策略开关',
        cmdOptStatus: '查看代理状态',
        cmdOptStatusDetail: '显示当前模式、出口代理与绕过规则',
        cmdOptTest: '测试代理连通性',
        cmdOptTestDetail: '发起连通性检测并探测出口地区',
        cmdOptLog: '查看最近路由日志',
        cmdOptLogDetail: '列出最近的出站 HTTP(S) 请求路由',
        cmdOptDirect: '切换为直连',
        cmdOptDirectDetail: '关闭全局代理，所有流量直连',
        cmdOptSystem: '切换为跟随系统',
        cmdOptSystemDetail: '自动跟随操作系统代理设置',
        cmdOptManual: '切换为手动代理',
        cmdOptManualNeedUrl: '需先在设置中填写有效代理地址',
        cmdOptCurrentPrefix: '当前 · ',
        cmdOptFallbackOn: '开启端口离线回退直连',
        cmdOptFallbackOff: '关闭端口离线回退直连（严格模式）',
        cmdOptFallbackOnDetail: '代理离线时自动回退直连，恢复后切回',
        cmdOptFallbackOffDetail: '代理离线时直接阻断请求，不泄漏直连 IP',
        cmdToastEmptyTag: '新对话',
        cmdToastStreamingTag: '输出中',
        cmdToastExpand: '展开详情',
        cmdToastCollapse: '收起详情',
        cmdToastClose: '关闭',
        cmdToastOk: '执行完成',
        cmdToastErr: '执行失败',
        cmdToastTesting: '正在测试代理连通性…',
        cmdToastRunning: '正在执行 /proxy 命令…',
        cmdToastLogEmpty: '暂无出站路由日志',
        cmdToastLogTitle: '最近 {n} 条出站路由日志',
        cmdToastModeSwitched: '已切换全局代理模式：{mode}',
        cmdToastFallbackOn: '已开启端口离线自动回退直连',
        cmdToastFallbackOff: '已关闭端口离线回退直连（严格模式）',
        cmdToastStatusMode: '模式',
        cmdToastStatusRoute: '当前路由',
        cmdToastStatusOptions: '选项',
        cmdToastStatusSysProxy: '系统代理',
        cmdToastStatusProviders: '供应商覆盖',
        cmdToastStatusOn: '开',
        cmdToastStatusOff: '关',
        cmdToastStatusOnline: '端口在线',
        cmdToastStatusOffline: '端口离线',
        cmdToastStatusFallback: '已回退直连',
        cmdToastStatusBypass: '绕过规则',
        cmdToastStatusLoopback: '回环直连',
        cmdToastStatusLan: '局域网直连',
        cmdToastStatusEnv: '子进程环境变量',
        cmdToastTestOk: '连通正常',
        cmdToastTestFail: '连通失败',
        cmdToastTitleStatus: '代理状态',
        cmdToastTitleTest: '连通性测试',
        cmdToastTitleLog: '最近路由日志',
        cmdToastTitleMode: '代理模式已切换',
        cmdToastTitlePolicy: '策略已更新',
        cmdToastFieldExit: '出口节点',
        cmdToastFieldTarget: '探测目标',
        cmdToastFieldAsn: '运营商',
        cmdToastFieldProvider: '提供商',
        cmdToastLogCount: '{n} 条',
        cmdToastBypassCount: '绕过 {n} 条',
        cmdToastProxyHostsCount: '仅代理 {n} 条',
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
        routingPolicyBypass: 'Proxy all (bypass list)',
        routingPolicyOnly: 'Proxy listed hosts only',
        proxyHostsLabel: 'Hosts routed via proxy',
        proxyHostsHint: 'One per line; everything else goes direct',
        proxyHostsPlaceholder: 'api.openai.com\n.anthropic.com\n*.github.com',
        proxyHostsEmptyHint: 'Proxy list is empty — all global requests currently go direct.',
        exportEnv: 'Child process env',
        exportEnvTitle: 'Export global HTTP(S)_PROXY / NO_PROXY to child processes started later (bypass policy only)',
        exportEnvOnlyTitle: 'Allowlist mode applies in-process only; OS proxy env vars cannot express allowlists',
        fallbackDirect: 'Offline port fallback',
        fallbackDirectTitle: 'Checked: auto-fall back to direct when a manual or stale system proxy port is offline, and resume within ~2s once it recovers. Unchecked: strict fail-closed mode — blocks proxied traffic instead of leaking direct IP',
        fallbackStrictHint: 'Strict proxy mode (fail-closed): requests fail instead of falling back when the proxy port is offline. Note: in Follow System mode, if quitting your proxy app turns off OS system proxy, OS routing itself becomes direct; providers overridden to Direct remain direct.',
        agentTools: 'Agent proxy tools',
        agentToolsTitle: 'Share live proxy status in conversation runtime context and expose proxy_status / proxy_test / proxy_set tools (/proxy slash command is always available)',
        bypassLoopback: 'Loopback direct',
        bypassLoopbackTitle: 'Always keep loopback hosts (localhost, 127.0.0.0/8, ::1, 0.0.0.0) direct',
        bypassLan: 'LAN direct',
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
        exitSourcesBtn: 'Exit sources',
        exitSourcesBtnModified: 'Exit sources (edited)',
        exitSourcesBtnOff: 'Exit sources (off)',
        exitSourcesTitle: 'Exit-IP detection sources',
        exitSourcesHint: 'Raced in parallel for the fastest valid result. Supports JSON, Cloudflare trace, or plain-text IP endpoints.',
        exitSourcesEnable: 'Detect exit region / IP during connection tests',
        exitSourcesDisabled: 'Exit detection is off; tests will only check target reachability and latency',
        exitSourcesPlaceholder: 'https://ipwho.is/, https://api.ipify.org',
        exitSourcesInvalid: 'Enter a valid http(s) exit-IP probe URL',
        statusLoopbackOff: 'loopback proxied',
        statusLanDirect: 'LAN direct',
        placeholder: 'http://127.0.0.1:7890, socks5://127.0.0.1:1080',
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
        testSectionTitle: 'Connectivity test',
        routingSectionTitle: 'Routing & bypass',
        testAll: 'Test all',
        testClearAll: 'Clear',
        testDismiss: 'Dismiss result',
        testShort: 'Test',
        testing: 'Testing…',
        testTargetExitIp: 'Exit region / IP',
        testTargetCustom: 'Custom…',
        testCustomPlaceholder: 'https://api.anthropic.com',
        testOk: 'Reachable',
        testExitLabel: 'Exit',
        testExitBtn: 'Exit IP',
        testExitLoading: 'Checking exit…',
        testExitFailed: 'Exit unreachable',
        testFallbackTag: 'fallback',
        testFailed: 'Failed',
        testVia: 'via',
        testBypassed: 'Direct (bypass)',
        testFallbackDirect: 'Direct (fallback)',
        test_invalid_url: 'Invalid test URL',
        test_parse_error: 'Unexpected exit-IP response',
        test_proxy_auth: 'Proxy authentication required (407)',
        test_refused: 'Connection refused',
        test_refused_proxy: 'Connection refused (proxy port not running?)',
        test_reset: 'Connection reset',
        test_reset_proxy: 'Connection reset (proxy upstream dropped?)',
        test_timeout: 'Connection timed out',
        test_dns: 'DNS lookup failed',
        test_http_error: 'Unexpected HTTP status',
        test_network_error: 'Network error',
        probeSource_custom: 'custom',
        probeSource_config: 'configured URL',
        probeSource_env: 'env var',
        probeSource_default: 'official default',
        probeSource_fallback: 'no API URL detected, falling back to gstatic',
        providerTestUrlLabel: 'Test URL',
        providerTestUrlAuto: 'Blank = auto ({host})',
        providerTestUrlFallback: 'Blank = fallback gstatic.com',
        providerTestUrlPlaceholder: 'https://api.example.com',
        providerMetaCustomTarget: 'test {host}',
        providerMetaFallbackTarget: 'no URL detected (gstatic)',
        noBypass: 'none',
        quickLabel: 'Network proxy',
        quickOverrides: 'provider override(s)',
        quickHint: 'Edit URL, bypass rules, and per-provider overrides: Settings → General → Network proxy',
        menuRefreshSystem: 'Refresh',
        menuTestConnection: 'Test',
        statusBadgeActive: 'Proxying',
        statusBadgeDirect: 'Direct',
        statusBadgeError: 'Issue',
        statusBadgeOffline: 'Offline',
        statusBadgeUnreachable: 'Unreachable',
        statusBadgeFallback: 'Fallback direct',
        proxyUnreachable: 'proxy port unreachable',
        fallbackActiveNotice: 'proxy unreachable, fell back to direct',
        networkOffline: 'Network disconnected',
        bypassCountLabel: 'bypass',
        proxyHostsCountLabel: 'proxied',
        proxyHostsListTitle: 'Active proxy allowlist',
        bypassListTitle: 'Active bypass rules',
        bypassListSystem: 'From system proxy',
        bypassListCustom: 'Custom bypass hosts',
        bypassListLoopback: 'Custom loopback range',
        bypassListLan: 'Custom LAN range',
        bypassListEmpty: 'No bypass rules active',
        bypassListHide: 'Hide',
        bypassListSummarySystem: 'system {sys}',
        bypassListSummaryCustom: 'custom {custom}',
        bypassListSummaryLoopback: 'loopback {n}',
        bypassListSummaryLan: 'LAN {n}',
        bypassListExtraNote: 'Also active via toggles below: {flags}',
        bypassFlagLoopback: 'loopback direct',
        bypassFlagLan: 'LAN direct',
        providersTitle: 'Per-provider overrides',
        providersHint: 'Follows global proxy by default. Toggle Custom to override.',
        providersEmpty: 'No active model providers detected. Enter a provider ID below to add one.',
        providerInherit: 'Global',
        providerOverrideToggle: 'Custom',
        providerPlaceholder: 'anthropic, openai, google...',
        providerAdd: 'Add',
        providerRemove: 'Remove',
        providerManualTag: 'Added',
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
        systemDirectSummary: 'Follow system · System proxy off, routing direct',
        code_applied: 'applied',
        code_system_unavailable: 'system proxy off (routing direct)',
        code_system_pac_only: 'system proxy is a PAC script',
        code_system_detection_error: 'system proxy detection failed',
        code_system_apply_error: 'system proxy apply failed',
        code_manual_missing: 'missing proxy URL',
        code_manual_apply_error: 'invalid configuration',
        code_uninitialized: 'not initialized yet',
        diagSectionTitle: 'URL connectivity test & request log',
        diagSectionHint: 'Test live connectivity, latency, and exit region for any URL, and inspect recent outbound requests.',
        diagToggleOpen: 'Open test & logs',
        diagToggleClose: 'Hide',
        diagCountBadge: '{n} req(s)',
        diagUrlTitle: 'Custom URL connectivity test',
        diagUrlHint: 'Run a live connectivity probe to inspect route, latency, and proxy exit region',
        diagUrlPlaceholder: 'api.openai.com, 192.168.1.1',
        diagScopeGlobal: 'Global route',
        diagRunBtn: 'Test',
        diagTesting: 'Testing…',
        diagInvalidUrl: 'Enter a valid domain or HTTP(S) URL',
        diagDecision_proxied: 'No bypass matched → routed via proxy',
        diagDecision_bypass_loopback: 'Matched loopback bypass',
        diagDecision_bypass_lan: 'Matched LAN bypass',
        diagDecision_bypass_noproxy: 'Matched bypass rule',
        diagDecision_fallback_direct: 'Proxy unreachable → auto-fallback direct',
        diagDecision_provider_direct: 'Matched provider override → forced direct',
        diagDecision_system_direct: 'Follow system (OS proxy off) → direct',
        diagDecision_direct_mode: 'Global direct mode',
        logTitle: 'Recent outbound requests',
        logPrivacyHint: 'In-memory ring buffer (last 80); query strings & credentials stripped automatically',
        logFilter_all: 'All',
        logFilter_proxied: 'Proxied',
        logFilter_direct: 'Direct',
        logFilter_error: 'Errors',
        logClearBtn: 'Clear',
        logEmpty: 'No outbound requests recorded yet (chat, Test Connection, or web_fetch calls appear here live)',
        logEmptyFiltered: 'No requests match the selected filter',
        logPending: 'In flight',
        logViaShort_proxied: 'Proxied',
        logViaShort_bypass_loopback: 'Direct · Loopback',
        logViaShort_bypass_lan: 'Direct · LAN',
        logViaShort_bypass_noproxy: 'Direct · Bypass',
        logViaShort_fallback_direct: 'Direct · Fallback',
        logViaShort_provider_direct: 'Direct · Provider',
        logViaShort_system_direct: 'Direct · OS off',
        logViaShort_only_direct: 'Direct · Unlisted',
        logViaShort_direct_mode: 'Direct',
        cmdLabel: 'Network proxy',
        cmdDescription: 'Inspect, test, diagnose, or switch outbound proxy (status / why / log / direct / system / manual / test / fallback / provider)',
        cmdArgHint: 'status | test [url] | why <url> | log | direct | system | manual <url> | fallback <on|off> | provider <id> <mode>',
        cmdSearchPlaceholder: 'Choose proxy action…',
        cmdSearchEmpty: 'No proxy actions available',
        cmdSearchNoResults: 'No matching proxy actions',
        cmdGroupInspect: 'Status & Probe',
        cmdGroupMode: 'Global Proxy Mode',
        cmdGroupPolicy: 'Policy',
        cmdOptStatus: 'Inspect proxy status',
        cmdOptStatusDetail: 'Show active mode, proxy URL, and bypass rules',
        cmdOptTest: 'Test proxy connectivity',
        cmdOptTestDetail: 'Probe connectivity and exit IP region',
        cmdOptLog: 'View recent route log',
        cmdOptLogDetail: 'Show recent outbound HTTP(S) request routes',
        cmdOptDirect: 'Switch to Direct',
        cmdOptDirectDetail: 'Disable global proxy and connect directly',
        cmdOptSystem: 'Switch to Follow system',
        cmdOptSystemDetail: 'Follow OS proxy settings automatically',
        cmdOptManual: 'Switch to Manual proxy',
        cmdOptManualNeedUrl: 'Configure a valid proxy URL in Settings first',
        cmdOptCurrentPrefix: 'Current · ',
        cmdOptFallbackOn: 'Enable offline direct fallback',
        cmdOptFallbackOff: 'Disable offline fallback (fail-closed)',
        cmdOptFallbackOnDetail: 'Fall back to direct when proxy is unreachable',
        cmdOptFallbackOffDetail: 'Block requests when proxy is unreachable',
        cmdToastEmptyTag: 'New chat',
        cmdToastStreamingTag: 'Streaming',
        cmdToastExpand: 'Show details',
        cmdToastCollapse: 'Hide details',
        cmdToastClose: 'Close',
        cmdToastOk: 'Done',
        cmdToastErr: 'Failed',
        cmdToastTesting: 'Testing proxy connectivity…',
        cmdToastRunning: 'Running /proxy command…',
        cmdToastLogEmpty: 'No outbound request logs yet',
        cmdToastLogTitle: 'Recent {n} outbound request logs',
        cmdToastModeSwitched: 'Global proxy mode switched: {mode}',
        cmdToastFallbackOn: 'Offline direct fallback enabled',
        cmdToastFallbackOff: 'Offline direct fallback disabled (fail-closed)',
        cmdToastStatusMode: 'Mode',
        cmdToastStatusRoute: 'Active route',
        cmdToastStatusOptions: 'Options',
        cmdToastStatusSysProxy: 'OS proxy',
        cmdToastStatusProviders: 'Provider overrides',
        cmdToastStatusOn: 'on',
        cmdToastStatusOff: 'off',
        cmdToastStatusOnline: 'reachable',
        cmdToastStatusOffline: 'unreachable',
        cmdToastStatusFallback: 'fallback direct',
        cmdToastStatusBypass: 'bypass',
        cmdToastStatusLoopback: 'loopback',
        cmdToastStatusLan: 'LAN',
        cmdToastStatusEnv: 'child env',
        cmdToastTestOk: 'Connected',
        cmdToastTestFail: 'Connection failed',
        cmdToastTitleStatus: 'Proxy Status',
        cmdToastTitleTest: 'Connectivity Test',
        cmdToastTitleLog: 'Recent Route Log',
        cmdToastTitleMode: 'Proxy Mode Updated',
        cmdToastTitlePolicy: 'Policy Updated',
        cmdToastFieldExit: 'Exit node',
        cmdToastFieldTarget: 'Target',
        cmdToastFieldAsn: 'Network',
        cmdToastFieldProvider: 'Provider',
        cmdToastLogCount: '{n} entries',
        cmdToastBypassCount: '{n} bypass',
        cmdToastProxyHostsCount: 'only {n} hosts',
      },
    }

    const CSS = `
.dshp-row,.dshp-menu,.dshp-ddMenu,.dshp-cmdToast,.dshp-quick,.dshp-quickError{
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
  --dshp-glass-bg:rgb(255 255 255 / 72%);
  --dshp-glass-border:rgb(0 0 0 / 8%);
  --dshp-glass-shadow:inset 0 1px 0 rgb(255 255 255 / 92%),0 2px 10px -4px rgb(0 0 0 / 7%);
  --dshp-input-bg:var(--dsw-alias-bg-overlay);
  --dshp-input-focus-bg:var(--dsw-alias-bg-overlay);
  --dshp-warn-text:var(--dsw-alias-state-warn-primary,#b45309);
  font-family:var(--dshp-font-sans);
}
[data-ds-dark-theme] .dshp-row,[data-ds-dark-theme] .dshp-menu,[data-ds-dark-theme] .dshp-ddMenu,[data-ds-dark-theme] .dshp-cmdToast,[data-ds-dark-theme] .dshp-quick,[data-ds-dark-theme] .dshp-quickError,.dark .dshp-row,.dark .dshp-menu,.dark .dshp-ddMenu,.dark .dshp-cmdToast,.dark .dshp-quick,.dark .dshp-quickError{
  --dshp-fill-subtle:rgb(255 255 255 / 4%);
  --dshp-fill-control:rgb(255 255 255 / 7.5%);
  --dshp-fill-hover:rgb(255 255 255 / 12%);
  --dshp-hairline:rgb(255 255 255 / 8%);
  --dshp-hairline-strong:rgb(255 255 255 / 16%);
  --dshp-frost-bg:rgb(32 33 36 / 74%);
  --dshp-frost-border:rgb(255 255 255 / 10%);
  --dshp-frost-shadow:0 20px 48px -12px rgb(0 0 0 / 60%),0 4px 12px rgb(0 0 0 / 32%);
  --dshp-glass-bg:rgb(255 255 255 / 5%);
  --dshp-glass-border:rgb(255 255 255 / 10%);
  --dshp-glass-shadow:inset 0 1px 0 rgb(255 255 255 / 8%),0 8px 22px -8px rgb(0 0 0 / 45%);
  --dshp-input-bg:rgb(0 0 0 / 26%);
  --dshp-input-focus-bg:rgb(0 0 0 / 36%);
  --dshp-warn-text:var(--dsw-alias-state-warn-primary,#fbbf24);
}
.dshp-row{display:flex;flex-direction:column;gap:18px;padding:4px 0 8px;font-size:13px;color:var(--dsw-alias-label-primary)}
.dshp-row-legacy{padding:12px 0 20px;border-bottom:1px solid var(--dshp-hairline)}
.dshp-block{display:flex;flex-direction:column;gap:12px}
.dshp-blockDiv{padding-top:16px;border-top:1px solid var(--dshp-hairline)}
.dshp-headWrap{display:flex;flex-direction:column;gap:5px}
.dshp-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.dshp-text{display:flex;flex:1;min-width:200px;flex-direction:column;gap:4px}
.dshp-titleRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dshp-title{font-size:15px;font-weight:600;letter-spacing:0;line-height:22px;color:var(--dsw-alias-label-primary)}
.dshp-subTitle{font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}
.dshp-hint{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.dshp-statusStrip{display:flex;align-items:center;justify-content:space-between;gap:10px 14px;padding:9px 12px;border-radius:12px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-subtle);flex-wrap:wrap}
.dshp-statusMain{display:flex;align-items:center;gap:8px;min-width:0;flex:1;flex-wrap:wrap}
.dshp-statusMeta{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
.dshp-bypassBtn{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:7px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:17px;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,border-color .14s ease}
.dshp-bypassBtn:hover,.dshp-bypassBtn[aria-expanded="true"]{background:var(--dshp-fill-hover);border-color:var(--dshp-hairline-strong)}
.dshp-bypassBtn:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.dshp-ruleChip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:7px;border:1px solid var(--dshp-hairline);background:var(--dshp-glass-bg);font-family:var(--dshp-font-mono);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dshp-ruleGroupLabel{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);line-height:17px}
.dshp-testBar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dshp-testBarLeft{display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap}
.dshp-testBarRight{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.dshp-subHead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dshp-optList{display:flex;flex-direction:column;gap:8px}
.dshp-optRow{display:flex;align-items:center;gap:10px 20px;flex-wrap:wrap}
.dshp-optGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 16px}
.dshp-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:500;line-height:17px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dshp-badge[data-state="active"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 11%,transparent);color:var(--dsw-alias-state-success-primary,#16a34a)}
.dshp-badge[data-state="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 11%,transparent);color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-badge[data-state="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 12%,transparent);color:var(--dshp-warn-text)}
.dshp-monoPillMuted{opacity:.65;text-decoration:line-through}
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
.dshp-segBtn:focus-visible,.dshp-input:focus-visible,.dshp-textarea:focus-visible,.dshp-ddTrigger:focus-visible,.dshp-ddItem:focus-visible,.dshp-pillBtn:focus-visible,.dshp-linkBtn:focus-visible,.dshp-quickBtn:focus-visible,.dshp-menuItem:focus-visible,.dshp-btn:focus-visible,.dshp-iconBtn:focus-visible,.dshp-testClose:focus-visible,.dshp-tokenBtn:focus-visible,.dshp-tokenDel:focus-visible,.dshp-suggestToken:focus-visible,.dshp-check:has(.dshp-checkNative:focus-visible){outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.dshp-form{display:flex;flex-direction:column;gap:14px}
.dshp-field{display:flex;flex-direction:column;gap:7px}
.dshp-fieldHead{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dshp-fieldLabel{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500}
.dshp-fieldSub{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:12px;line-height:18px}
.dshp-inputRow{display:flex;align-items:center;gap:8px}
.dshp-inputRow .dshp-input{flex:1;min-width:0}
.dshp-input,.dshp-textarea{box-sizing:border-box;width:100%;padding:8px 11px;border:1px solid var(--dshp-hairline);border-radius:10px;background:var(--dshp-input-bg);color:var(--dsw-alias-label-primary);font-family:var(--dshp-font-mono);font-size:13px;line-height:20px;transition:border-color .15s ease,box-shadow .15s ease,background-color .15s ease}
.dshp-input:hover:not(:disabled),.dshp-textarea:hover:not(:disabled){border-color:var(--dshp-hairline-strong)}
.dshp-input:focus,.dshp-textarea:focus{outline:none;border-color:var(--dsw-alias-label-primary);background:var(--dshp-input-focus-bg);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dshp-input[data-invalid="true"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 45%,var(--dshp-hairline))}
.dshp-input::placeholder,.dshp-textarea::placeholder{font-family:var(--dshp-font-mono);font-size:13px;color:var(--dsw-alias-label-secondary);opacity:.65}
.dshp-inputSm{padding:7px 11px;font-size:13px;border-radius:9px}
.dshp-rangePanel .dshp-input{background:var(--dshp-input-bg)}
.dshp-textarea{min-height:66px;resize:vertical}
.dshp-dd{position:relative;display:inline-flex}
.dshp-ddTrigger{display:inline-flex;align-items:center;gap:5px;padding:5px 10px 5px 11px;border-radius:8px;border:0;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease}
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
.dshp-check{position:relative;display:inline-flex;align-items:center;gap:7px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:19px;cursor:pointer;user-select:none;transition:color .14s ease;border-radius:6px}
.dshp-check:hover,.dshp-check[data-checked="true"]{color:var(--dsw-alias-label-primary)}
.dshp-check[data-disabled="true"]{cursor:default;opacity:.55}
.dshp-checkNative{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
.dshp-checkBox{width:15px;height:15px;border-radius:5px;border:1px solid var(--dshp-hairline-strong);background:transparent;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary-inverted,#fff);transition:background-color .14s ease,border-color .14s ease}
.dshp-check[data-checked="true"] .dshp-checkBox{background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary)}
.dshp-rangeToggle{margin-left:0}
.dshp-rangePanel{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border-radius:12px;background:var(--dshp-fill-subtle);border:1px solid var(--dshp-hairline)}
.dshp-rangeBlock{display:flex;flex-direction:column;gap:8px}
.dshp-rangeBlock+.dshp-rangeBlock{padding-top:12px;border-top:1px solid var(--dshp-hairline)}
.dshp-rangeHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dshp-rangeTitleWrap{display:inline-flex;align-items:center;gap:7px}
.dshp-rangeTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshp-rangeBadge{font-size:12px;line-height:16px;padding:1px 8px;border-radius:999px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dshp-rangeBadgeCustom{color:var(--dsw-alias-label-primary);font-weight:500}
.dshp-rangeDim{opacity:.55}
.dshp-telemetryMain{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);line-height:19px}
.dshp-monoPill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:6px;background:var(--dshp-fill-control);font-family:var(--dshp-font-mono);font-size:12px;line-height:17px;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.dshp-pillBtn{display:inline-flex;align-items:center;gap:5px;padding:5px 11px;border-radius:8px;border:0;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease}
.dshp-pillBtn:hover:not(:disabled),.dshp-pillBtn[aria-expanded="true"]{background:var(--dshp-fill-hover)}
.dshp-pillBtn:disabled{opacity:.5;cursor:default}
.dshp-pillBtnGhost{background:transparent;color:var(--dsw-alias-label-secondary)}
.dshp-pillBtnGhost:hover:not(:disabled){background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary)}
.dshp-testCustomRow{display:flex;align-items:center;gap:8px}
.dshp-testCustomRow .dshp-input{flex:1;min-width:0}
.dshp-linkBtn{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;padding:3px 8px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease}
.dshp-linkBtn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dshp-fill-control)}
.dshp-linkBtn:disabled{opacity:.5;cursor:default}
.dshp-testRes{display:flex;flex-direction:column;gap:7px;padding:10px 13px;border-radius:12px;border:1px solid var(--dshp-glass-border);background:var(--dshp-glass-bg);box-shadow:var(--dshp-glass-shadow);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.dshp-testOk .dshp-dot{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 16%,transparent)}
.dshp-testErr{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 24%,var(--dshp-glass-border))}
.dshp-testErr .dshp-dot{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 18%,transparent)}
.dshp-testTop{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dshp-testStatus{display:inline-flex;align-items:center;gap:8px;font-family:var(--dshp-font-sans);font-size:13px;font-weight:550;line-height:18px;color:var(--dsw-alias-label-primary)}
.dshp-testErr .dshp-testStatus{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-testMetrics{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.dshp-testClose{border:0;width:20px;height:20px;padding:0;margin-left:2px;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;opacity:.55;transition:background-color .14s ease,color .14s ease,opacity .14s ease}
.dshp-testClose:hover{opacity:1;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary)}
.dshp-testChip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:7px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-subtle);font-family:var(--dshp-font-mono);font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dshp-testChipGeo{color:var(--dsw-alias-label-primary);background:var(--dshp-fill-control);font-weight:500}
.dshp-testChipMuted{font-family:var(--dshp-font-sans);color:var(--dsw-alias-label-secondary);opacity:.78}
.dshp-testChipWarn{font-family:var(--dshp-font-sans);color:var(--dshp-warn-text);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 24%,var(--dshp-hairline));background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 8%,transparent)}
.dshp-testSub{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;font-family:var(--dshp-font-mono);font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}
.dshp-testRoute{display:inline-flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap;word-break:break-all}
.dshp-testViaText{font-family:var(--dshp-font-sans)}
.dshp-testArrow{opacity:.45}
.dshp-testIp{color:var(--dsw-alias-label-primary);opacity:.82;white-space:nowrap}
.dshp-testTag{font-family:var(--dshp-font-sans);font-size:12px;color:var(--dsw-alias-label-secondary);opacity:.85}
.dshp-testDetailErr{font-family:var(--dshp-font-mono);font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dshp-error{display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 22%,var(--dshp-glass-border));background:var(--dshp-glass-bg);box-shadow:var(--dshp-glass-shadow);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
.dshp-error .dshp-dot{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 16%,transparent)}
.dshp-section{display:flex;flex-direction:column;gap:10px}
.dshp-sectionHead{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshp-provGroup{display:flex;flex-direction:column;gap:8px;border-radius:0;border:0;background:transparent;overflow:visible}
.dshp-provRow{position:relative;display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:14px;border:1px solid var(--dshp-hairline-strong);background:var(--dshp-glass-bg);box-shadow:var(--dshp-glass-shadow);transition:border-color .14s ease,background-color .14s ease,box-shadow .14s ease}
.dshp-provRow:hover{border-color:var(--dsw-alias-label-primary)}
.dshp-provTag{font-size:12px;line-height:16px;padding:1px 7px;border-radius:999px;border:1px solid var(--dshp-hairline-strong);color:var(--dsw-alias-label-primary);opacity:.86;font-family:var(--dshp-font-sans);white-space:nowrap}
.dshp-provRow[data-manual="true"] .dshp-iconBtn{border:1px solid var(--dshp-hairline);color:var(--dsw-alias-label-primary);opacity:.78}
.dshp-provRow[data-manual="true"] .dshp-iconBtn:hover:not(:disabled){opacity:1;border-color:var(--dshp-hairline-strong);background:var(--dshp-fill-hover)}
.dshp-provHead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshp-provInfo{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dshp-provTitleLine{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dshp-provName{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}
.dshp-provId{font-size:12px;line-height:17px;padding:1px 7px;border-radius:5px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);opacity:.86;font-family:var(--dshp-font-mono)}
.dshp-provMeta{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;letter-spacing:.01em;color:var(--dsw-alias-label-primary);opacity:.8}
.dshp-provRow[data-custom="true"] .dshp-provMeta{opacity:.94}
.dshp-provControls{display:flex;align-items:center;gap:10px;flex:none}
.dshp-provControls .dshp-pillBtnGhost{background:var(--dshp-fill-control);border:1px solid var(--dshp-hairline);color:var(--dsw-alias-label-primary)}
.dshp-provControls .dshp-pillBtnGhost:hover:not(:disabled){background:var(--dshp-fill-hover);border-color:var(--dshp-hairline-strong);color:var(--dsw-alias-label-primary)}
.dshp-provControls .dshp-switchWrap{color:var(--dsw-alias-label-primary);opacity:.82}
.dshp-provControls .dshp-switchWrap:hover:not(:disabled),.dshp-provControls .dshp-switchWrap[aria-checked="true"]{opacity:1}
.dshp-provControls .dshp-switchWrap[aria-checked="false"] .dshp-switchTrack{background:color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent)}
.dshp-provOverrideBody{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:11px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-subtle)}
.dshp-provOverrideBody .dshp-seg{background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent)}
.dshp-provOverrideBody .dshp-segBtn[data-active="true"]{box-shadow:0 1px 2px rgb(0 0 0 / 10%),0 0 0 1px var(--dshp-hairline-strong)}
.dshp-provOverrideBody .dshp-segBtn:not([data-active="true"]){color:var(--dsw-alias-label-primary);opacity:.72}
.dshp-provOverrideBody .dshp-fieldLabel{font-weight:600}
.dshp-provOverrideBody .dshp-fieldSub{color:var(--dsw-alias-label-secondary);opacity:.95}
.dshp-switchWrap{display:inline-flex;align-items:center;gap:7px;border:0;background:transparent;padding:2px 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap;transition:color .14s ease}
.dshp-switchWrap:hover:not(:disabled),.dshp-switchWrap[aria-checked="true"]{color:var(--dsw-alias-label-primary)}
.dshp-switchWrap:disabled{cursor:default;opacity:.5}
.dshp-switchTrack{position:relative;display:inline-block;width:30px;height:17px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent);transition:background-color .16s ease;flex:none}
.dshp-switchWrap[aria-checked="true"] .dshp-switchTrack{background:var(--dsw-alias-label-primary)}
.dshp-switchThumb{position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:var(--dsw-alias-label-primary-inverted,#fff);box-shadow:0 1px 2px rgb(0 0 0 / 20%);transition:transform .16s ease}
.dshp-switchWrap[aria-checked="true"] .dshp-switchThumb{transform:translateX(13px)}
.dshp-switchWrap:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px;border-radius:6px}
.dshp-restartBanner{display:flex;align-items:center;gap:8px;padding:9px 13px;border-radius:11px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 10%,transparent);color:var(--dshp-warn-text);font-size:12px;font-weight:500;line-height:17px}
.dshp-menuRestart{margin:2px 4px 4px;padding:7px 10px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 12%,transparent);color:var(--dshp-warn-text);font-size:12px;font-weight:500;line-height:17px}
.dshp-iconBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:15px;line-height:1;width:24px;height:24px;border-radius:50%;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background-color .14s ease,color .14s ease}
.dshp-iconBtn:hover:not(:disabled){background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary)}
.dshp-iconBtn:disabled{opacity:.45;cursor:default}
.dshp-addRow{display:flex;align-items:center;gap:8px}
.dshp-addRow .dshp-input{flex:1;min-width:0}
.dshp-addRow .dshp-btn{border-color:var(--dshp-hairline-strong)}
.dshp-btn{flex:none;padding:7px 14px;border:1px solid var(--dshp-hairline);border-radius:9px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:20px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease,border-color .14s ease}
.dshp-btn:hover:not(:disabled){background:var(--dshp-fill-hover);border-color:var(--dshp-hairline-strong)}
.dshp-btn:disabled{opacity:.45;cursor:default}
.dshp-quick{position:relative;display:flex;align-items:center;justify-content:center}
.dshp-quickBtn{display:flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;transition:background-color .15s ease}
.dshp-quickBtn:hover:not(:disabled),.dshp-quickBtn[aria-expanded="true"]{background:var(--dsw-alias-bg-layer-2)}
.dshp-quickBtn:disabled{cursor:default;opacity:.55}
.dshp-quickIcon{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px}
.dshp-quickDot{position:absolute;right:-1px;bottom:-1px;width:7px;height:7px;border-radius:50%;border:2px solid var(--dsw-specific-sidebar-fill,#fff);background:var(--dsw-alias-state-idle-primary,#9ca3af)}
.dshp-quick[data-state="active"] .dshp-quickDot{background:var(--dsw-alias-state-success-primary,#16a34a)}
.dshp-quick[data-state="error"] .dshp-quickDot{background:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-quick[data-state="restart"] .dshp-quickDot,.dshp-quick[data-state="warn"] .dshp-quickDot{background:var(--dsw-alias-state-warn-primary,#d97706)}
.dshp-quickError{position:absolute;bottom:44px;left:0;z-index:998;width:max-content;max-width:min(240px,calc(100vw - 24px));padding:7px 11px;border-radius:12px;background:var(--dshp-frost-bg);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border:1px solid var(--dshp-frost-border);color:var(--dsw-alias-state-error-primary,#dc2626);font-size:12px;line-height:17px;box-shadow:var(--dshp-frost-shadow);cursor:pointer}
.dshp-menu{position:fixed;z-index:999;min-width:236px;max-width:296px;max-height:calc(100vh - 16px);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:6px;border-radius:18px;border:1px solid var(--dshp-frost-border);background:var(--dshp-frost-bg);backdrop-filter:blur(32px) saturate(180%);-webkit-backdrop-filter:blur(32px) saturate(180%);box-shadow:var(--dshp-frost-shadow);display:flex;flex-direction:column}
.dshp-menuHeader{display:flex;flex-direction:column;gap:3px;padding:8px 12px 9px}
.dshp-menuTitleRow{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dshp-menuTitle{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;letter-spacing:-.01em;line-height:18px}
.dshp-menuStatus{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px;font-family:var(--dshp-font-mono);word-break:break-word}
.dshp-menuStatusErr{color:var(--dsw-alias-state-error-primary,#dc2626);font-family:var(--dshp-font-sans)}
.dshp-menuStatusWarn{color:var(--dshp-warn-text);font-family:var(--dshp-font-sans)}
.dshp-menuSep{height:1px;background:var(--dshp-hairline);margin:4px 10px}
.dshp-menuTestRes{margin:6px 6px 2px;padding:8px 10px}
.dshp-menuItem{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:9px 12px;border:0;border-radius:11px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:450;line-height:18px;text-align:left;cursor:pointer;transition:background-color .12s ease}
.dshp-menuItem:hover:not(:disabled){background:var(--dshp-fill-control)}
.dshp-menuItem:disabled{opacity:.45;cursor:default}
.dshp-menuItemLeft{display:inline-flex;align-items:center;gap:10px;min-width:0}
.dshp-menuIcon{width:15px;height:15px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary);opacity:.82}
.dshp-menuCheck{width:15px;height:15px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-label-primary)}
.dshp-diagPanel{display:flex;flex-direction:column;gap:14px;padding:13px;border-radius:13px;border:1px solid var(--dshp-glass-border);background:var(--dshp-fill-subtle)}
.dshp-diagBox{display:flex;flex-direction:column;gap:9px}
.dshp-diagRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dshp-diagRow .dshp-input{flex:1;min-width:200px}
.dshp-logHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:10px;border-top:1px solid var(--dshp-hairline)}
.dshp-logHeadLeft{display:flex;flex-direction:column;gap:2px}
.dshp-logControls{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.dshp-logList{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding-right:2px}
.dshp-logRow{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:9px;border:1px solid var(--dshp-hairline);background:var(--dshp-glass-bg);font-size:12px;line-height:17px}
.dshp-logMain{display:flex;align-items:flex-start;gap:7px;min-width:0}
.dshp-logMain .dshp-dot{margin-top:6px}
.dshp-logMethod{font-family:var(--dshp-font-mono);font-size:11px;font-weight:600;line-height:15px;padding:1px 5px;border-radius:5px;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary);flex:none}
.dshp-logUrl{font-family:var(--dshp-font-mono);font-size:12px;line-height:17px;color:var(--dsw-alias-label-primary);flex:1;min-width:0;word-break:break-all;white-space:normal}
.dshp-logMeta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-left:13px;font-variant-numeric:tabular-nums}
.dshp-logTime{font-family:var(--dshp-font-mono);font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);opacity:.78;flex:none;margin-left:auto;padding-left:6px;font-variant-numeric:tabular-nums}
.dshp-strictNote{font-size:12px;line-height:18px;color:var(--dshp-warn-text);padding:7px 10px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 9%,transparent)}
@keyframes dshpToastIn{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes dshpSpin{to{transform:rotate(360deg)}}
@keyframes dshpToastBar{from{transform:scaleX(1)}to{transform:scaleX(0)}}
.dshp-cmdToast{position:fixed;right:20px;bottom:84px;z-index:1000;width:min(388px,calc(100vw - 32px));padding:13px 15px;border-radius:16px;border:1px solid var(--dshp-frost-border);background:var(--dshp-frost-bg);backdrop-filter:blur(32px) saturate(190%);-webkit-backdrop-filter:blur(32px) saturate(190%);box-shadow:inset 0 1px 0 rgb(255 255 255 / 72%),var(--dshp-frost-shadow);color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:19px;overflow:hidden;animation:dshpToastIn .2s cubic-bezier(.16,1,.3,1) both}
.dshp-cmdToast[data-wide="true"]{width:min(436px,calc(100vw - 32px))}
[data-ds-dark-theme] .dshp-cmdToast,.dark .dshp-cmdToast{box-shadow:inset 0 1px 0 rgb(255 255 255 / 9%),var(--dshp-frost-shadow)}
.dshp-cmdToastHead{display:flex;align-items:center;justify-content:space-between;gap:10px}
.dshp-cmdToastLeft{display:flex;align-items:center;gap:9px;min-width:0;flex:1}
.dshp-cmdToastRight{display:inline-flex;align-items:center;gap:6px;flex:none}
.dshp-ctIcon{width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;background:var(--dshp-fill-control);color:var(--dsw-alias-label-secondary)}
.dshp-ctIcon[data-state="active"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 13%,transparent);color:var(--dsw-alias-state-success-primary,#16a34a)}
.dshp-ctIcon[data-state="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 13%,transparent);color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-ctIcon[data-state="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 14%,transparent);color:var(--dshp-warn-text)}
.dshp-ctSpinner{width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,currentColor 26%,transparent);border-top-color:currentColor;animation:dshpSpin .75s linear infinite}
.dshp-ctTitle{font-size:13px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshp-cmdToastClose{width:24px;height:24px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;justify-content:center;padding:0;cursor:pointer;transition:background-color .14s ease,color .14s ease}
.dshp-cmdToastClose:hover{background:var(--dshp-fill-hover);color:var(--dsw-alias-label-primary)}
.dshp-ctSub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dshp-ctErrText{font-size:13px;line-height:19px;color:var(--dsw-alias-state-error-primary,#dc2626);word-break:break-word}
.dshp-ctGrid{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:11px;border:1px solid var(--dshp-hairline);background:var(--dshp-glass-bg)}
.dshp-ctKv{display:flex;align-items:baseline;justify-content:space-between;gap:12px;font-size:12px;line-height:18px}
.dshp-ctKey{color:var(--dsw-alias-label-secondary);flex:none;white-space:nowrap}
.dshp-ctVal{color:var(--dsw-alias-label-primary);text-align:right;min-width:0;word-break:break-word;font-weight:500}
.dshp-ctMono{font-family:var(--dshp-font-mono);font-size:12px;font-variant-numeric:tabular-nums}
.dshp-ctMuted{color:var(--dsw-alias-label-secondary);font-weight:400}
.dshp-ctChips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dshp-ctChip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:7px;border:1px solid var(--dshp-hairline);background:var(--dshp-fill-subtle);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap;font-variant-numeric:tabular-nums}
.dshp-ctChip[data-on="true"]{color:var(--dsw-alias-label-primary);background:var(--dshp-fill-control)}
.dshp-ctLogList{display:flex;flex-direction:column;gap:5px;max-height:230px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding-right:2px}
.dshp-ctLogRow{display:flex;flex-direction:column;gap:3px;padding:7px 9px;border-radius:10px;border:1px solid var(--dshp-hairline);background:var(--dshp-glass-bg);font-size:12px;line-height:17px}
.dshp-ctLogTop{display:flex;align-items:center;gap:6px;min-width:0}
.dshp-ctLogHost{font-family:var(--dshp-font-mono);font-size:12px;color:var(--dsw-alias-label-primary);flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshp-ctLogBot{display:flex;align-items:center;gap:6px;padding-left:12px;font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dshp-ctLogTime{font-family:var(--dshp-font-mono);margin-left:auto;opacity:.76}
.dshp-cmdToastSummary{font-size:13px;line-height:19px;color:var(--dsw-alias-label-primary);word-break:break-word}
.dshp-cmdToastErr .dshp-cmdToastSummary{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshp-ctBarWrap{position:absolute;left:0;right:0;bottom:0;height:2px;background:transparent;pointer-events:none}
.dshp-ctBar{height:100%;width:100%;transform-origin:left center;background:color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent);animation-name:dshpToastBar;animation-timing-function:linear;animation-fill-mode:forwards}
.dshp-cmdToast:hover .dshp-ctBar{animation-play-state:paused}
`

    /** Normalize a raw providers dict from config snapshot. */
    function readProviders(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const out = {}
      for (const [rawId, entry] of Object.entries(raw)) {
        const id = String(rawId ?? '').trim()
        if (!id || !entry || typeof entry !== 'object') continue
        const mode = PROVIDER_MODES.includes(entry.mode) ? entry.mode : 'inherit'
        const testUrl = typeof entry.testUrl === 'string' ? entry.testUrl.trim() : ''
        if (mode === 'inherit' && !testUrl) continue
        out[id] = {
          mode,
          proxy: typeof entry.proxy === 'string' ? entry.proxy : '',
          testUrl,
        }
      }
      return out
    }

    /** Lightweight client-side check for local/LAN hosts (built-in + user-configured loopback/LAN rules). */
    function isClientLocalOrLanHost(hostname, port = null, customRules = []) {
      let host = String(hostname ?? '').toLowerCase().replace(/^\[(.+)\]$/, '$1')
      if (!host) return false
      if (host.endsWith('.') && !host.endsWith('..')) host = host.slice(0, -1)
      if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || host === '0:0:0:0:0:0:0:1') return true
      if (!host.includes('.') && !host.includes(':')) return true
      if (host.endsWith('.local') || host.endsWith('.lan')) return true
      let ipv4Text = host
      if (host.startsWith('::ffff:')) {
        const tail = host.slice(7)
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tail)) {
          ipv4Text = tail
        } else {
          const hexParts = tail.split(':')
          if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
            const hi = Number.parseInt(hexParts[0], 16)
            const lo = Number.parseInt(hexParts[1], 16)
            ipv4Text = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
          }
        }
      }
      const ipv4 = ipv4Text.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
      if (ipv4) {
        const a = Number(ipv4[1])
        const b = Number(ipv4[2])
        if (a === 0 && b === 0 && Number(ipv4[3]) === 0 && Number(ipv4[4]) === 0) return true
        if (a === 127 || a === 10) return true
        if (a === 172 && b >= 16 && b <= 31) return true
        if (a === 192 && b === 168) return true
        if (a === 169 && b === 254) return true
      }
      if (host.includes(':')) {
        const head = host.split(':')[0]
        if (/^f[cd][0-9a-f]{2}$/.test(head) || /^fe[89ab][0-9a-f]$/.test(head)) return true
      }
      for (const rawRule of customRules ?? []) {
        let rule = String(rawRule ?? '').trim().toLowerCase()
        if (!rule) continue
        let rulePort = null
        const portIdx = rule.lastIndexOf(':')
        if (portIdx > 0 && !rule.endsWith(']') && /^\d+$/.test(rule.slice(portIdx + 1))) {
          const maybeHost = rule.slice(0, portIdx)
          if (!maybeHost.includes(':') || (maybeHost.startsWith('[') && maybeHost.endsWith(']'))) {
            rulePort = Number(rule.slice(portIdx + 1))
            rule = maybeHost.replace(/^\[(.+)\]$/, '$1')
          }
        }
        // Port-scoped rule must only match when the host actually targets that port.
        if (rulePort !== null && rulePort !== port) continue
        if (rule.includes('/')) {
          const [net, bitsStr] = rule.split('/')
          const bits = Number(bitsStr)
          const netM = net.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
          if (ipv4 && netM && Number.isInteger(bits) && bits >= 0 && bits <= 32) {
            const toInt = (m) => (((Number(m[1]) << 24) >>> 0) | (Number(m[2]) << 16) | (Number(m[3]) << 8) | Number(m[4])) >>> 0
            const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
            if ((toInt(ipv4) & mask) === (toInt(netM) & mask)) return true
          }
          continue
        }
        if (rule.startsWith('*.')) {
          const suffix = rule.slice(1)
          if (host.endsWith(suffix) && host.length > suffix.length) return true
        } else if (rule.startsWith('.')) {
          if (host === rule.slice(1) || host.endsWith(rule)) return true
        } else if (rule.endsWith('.*')) {
          if (host.startsWith(rule.slice(0, -1))) return true
        } else if (host === rule || ipv4Text === rule) {
          return true
        }
      }
      return false
    }

    /** Validate an optional http(s) probe URL (bare local/LAN hosts auto-prefixed as http://, public hosts as https://). */
    function normalizeClientProbeUrl(raw, localRules = []) {
      let text = String(raw ?? '').trim()
      if (!text) return ''
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) {
        let scheme = 'https://'
        try {
          const probe = new URL(`https://${text}`)
          const portNum = probe.port ? Number(probe.port) : null
          if (isClientLocalOrLanHost(probe.hostname, portNum, localRules)) scheme = 'http://'
        } catch {
          // Fall through to validation below.
        }
        text = `${scheme}${text}`
      }
      try {
        const parsed = new URL(text)
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null
        return parsed.href.replace(/\/$/, '')
      } catch {
        return null
      }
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

    /** Compact display label for an exit-IP endpoint URL (host + short path). */
    function shortExitProbeLabel(url) {
      try {
        const parsed = new URL(url)
        const host = parsed.hostname.replace(/^www\./, '')
        const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : ''
        return `${host}${path}`
      } catch {
        return String(url ?? '')
      }
    }

    /** Canonicalize an exit-IP probe URL preserving explicit trailing slashes (matching server `normalizeExitProbes`). */
    function canonicalExitProbeHref(raw) {
      let text = String(raw ?? '').trim()
      if (!text) return ''
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `https://${text}`
      try {
        const parsed = new URL(text)
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return ''
        return parsed.href
      } catch {
        return ''
      }
    }

    /** Deduplicate and normalize exit-IP probe URLs. */
    function readExitProbeList(raw) {
      if (!Array.isArray(raw)) return []
      const seen = new Set()
      const out = []
      for (const item of raw) {
        const href = canonicalExitProbeHref(item)
        if (!href || seen.has(href)) continue
        seen.add(href)
        out.push(href)
      }
      return out
    }

    /** Read a resolved value defensively: the Host may still be composing it. */
    function fromSnapshot(snapshot) {
      const value = snapshot?.value ?? {}
      const rules = Array.isArray(value.noProxy) ? value.noProxy : []
      const allowHosts = Array.isArray(value.proxyHosts) ? value.proxyHosts : []
      return {
        mode: MODES.includes(value.mode) ? value.mode : 'direct',
        proxy: typeof value.proxy === 'string' ? value.proxy : '',
        noProxy: rules.join('\n'),
        routingPolicy: value.routingPolicy === 'only' ? 'only' : 'bypass',
        proxyHosts: allowHosts.join('\n'),
        exportEnv: value.exportEnv !== false,
        fallbackDirect: value.fallbackDirect !== false,
        agentTools: value.agentTools !== false,
        bypassLoopback: value.bypassLoopback !== false,
        loopbackRules: readRuleList(value.loopbackRules),
        bypassLan: value.bypassLan !== false,
        lanRules: readRuleList(value.lanRules),
        detectExitIp: value.detectExitIp !== false,
        exitProbes: readExitProbeList(value.exitProbes),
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
        if (url.port === '0') return false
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

    /** Shared status store so ProxyRow and ProxyQuick share one coalesced fetch stream, one adaptive poll timer, ETag 304 short-circuiting, and zero re-render flicker. */
    const routeStore = (() => {
      const NOT_MODIFIED = Symbol('not-modified')
      const readOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)
      let state = { status: null, loading: true, refreshing: false, online: readOnline() }
      const listeners = new Set()
      const pollers = new Map()
      let nextPollerId = 1
      let pollTimer = null
      let activePollMs = 0
      let inFlight = null
      let inFlightForced = false
      let consecutiveFailures = 0
      let lastEtag = ''
      let lastStatusJson = ''
      let lastAutoTriggerAt = 0
      let globalListenersAttached = false

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch {}
        }
      }

      const stopPollTimer = () => {
        if (pollTimer !== null) {
          window.clearInterval(pollTimer)
          pollTimer = null
          activePollMs = 0
        }
      }

      const syncPollTimer = () => {
        if (typeof window === 'undefined') return
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stopPollTimer()
          return
        }
        let minMs = 0
        for (const ms of pollers.values()) {
          if (ms > 0 && (minMs === 0 || ms < minMs)) minMs = ms
        }
        if (minMs <= 0) {
          stopPollTimer()
          return
        }
        if (pollTimer !== null && activePollMs === minMs) return
        stopPollTimer()
        activePollMs = minMs
        pollTimer = window.setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            stopPollTimer()
            return
          }
          void refresh(false, true)
        }, minMs)
      }

      const fetchOnce = async (forceRedetect) => {
        const url = new URL(STATUS_PATH, document.baseURI)
        if (forceRedetect) url.searchParams.set('refresh', '1')
        const headers = lastEtag && !forceRedetect ? { 'if-none-match': lastEtag } : undefined
        const response = await fetch(url, {
          credentials: 'same-origin',
          cache: 'no-store',
          ...(headers ? { headers } : {}),
          signal: AbortSignal.timeout(8000),
        })
        if (response.status === 304) return { kind: NOT_MODIFIED, etag: '' }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const etag = response.headers?.get?.('etag') || ''
        return { kind: 'ok', etag, data: await response.json() }
      }

      let latestReqSeq = 0

      const refresh = (forceRedetect = false, silent = false) => {
        if (inFlight && (!forceRedetect || inFlightForced)) return inFlight
        const seq = ++latestReqSeq
        inFlightForced = Boolean(forceRedetect)
        if (!silent || state.status === null) {
          emit({ ...state, refreshing: true, loading: state.status === null })
        }
        const run = (async () => {
          let result = null
          let ok = false
          const maxAttempts = silent ? 1 : 2
          for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            try {
              result = await fetchOnce(forceRedetect)
              ok = true
              break
            } catch {
              if (attempt === 0 && maxAttempts > 1) {
                await new Promise((resolve) => window.setTimeout(resolve, 600))
              }
            }
          }
          // Ignore stale response if a newer refresh already started.
          if (seq !== latestReqSeq) return state.status
          const onlineNow = readOnline()
          if (ok && result?.kind === NOT_MODIFIED && state.status !== null) {
            consecutiveFailures = 0
            if (state.online === onlineNow && !state.loading && !state.refreshing) return state.status
            emit({ status: state.status, loading: false, refreshing: false, online: onlineNow })
            return state.status
          }
          const next = result?.data
          if (ok && next && typeof next === 'object') {
            const prevEtag = lastEtag
            if (result.etag) lastEtag = result.etag
            consecutiveFailures = 0
            let unchanged = false
            if (result.etag && prevEtag) {
              unchanged = Boolean(result.etag === prevEtag && state.status !== null && state.online === onlineNow)
            } else if (!result.etag) {
              let nextJson = ''
              try { nextJson = JSON.stringify(next) } catch {}
              unchanged = Boolean(nextJson && nextJson === lastStatusJson && state.status !== null && state.online === onlineNow)
              lastStatusJson = nextJson
            }
            if (unchanged && !state.loading && !state.refreshing) return state.status
            emit({
              status: unchanged ? state.status : next,
              loading: false,
              refreshing: false,
              online: onlineNow,
            })
            return unchanged ? state.status : next
          }
          consecutiveFailures += 1
          const keepExisting = state.status !== null && consecutiveFailures < 2
          if (!keepExisting) {
            lastStatusJson = ''
            lastEtag = ''
          }
          emit({
            status: keepExisting ? state.status : null,
            loading: false,
            refreshing: false,
            online: onlineNow,
          })
          return keepExisting ? state.status : null
        })().finally(() => {
          if (inFlight === run) {
            inFlight = null
            inFlightForced = false
          }
        })
        inFlight = run
        return run
      }

      const triggerLiveSync = () => {
        const now = Date.now()
        if (now - lastAutoTriggerAt < 800) return
        lastAutoTriggerAt = now
        const cur = state.status
        const needsForceRedetect = cur === null
          || cur.mode === 'system'
          || Object.values(cur.providers ?? {}).some((p) => p?.mode === 'system')
        void refresh(needsForceRedetect, true)
      }

      const onOnline = () => {
        if (!state.online) emit({ ...state, online: true })
        triggerLiveSync()
      }
      const onOffline = () => {
        if (state.online) emit({ ...state, online: false })
      }
      const onFocus = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        triggerLiveSync()
      }
      const onVisibility = () => {
        syncPollTimer()
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') triggerLiveSync()
      }

      const attachGlobal = () => {
        if (globalListenersAttached || typeof window === 'undefined') return
        globalListenersAttached = true
        const onlineNow = readOnline()
        if (state.online !== onlineNow) {
          state = { ...state, online: onlineNow }
        }
        window.addEventListener('online', onOnline)
        window.addEventListener('offline', onOffline)
        window.addEventListener('focus', onFocus)
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
      }

      const detachGlobal = () => {
        if (!globalListenersAttached || typeof window === 'undefined') return
        globalListenersAttached = false
        stopPollTimer()
        window.removeEventListener('online', onOnline)
        window.removeEventListener('offline', onOffline)
        window.removeEventListener('focus', onFocus)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      }

      const registerPoller = (ms) => {
        if (!ms || ms <= 0) return () => {}
        const id = nextPollerId++
        pollers.set(id, ms)
        syncPollTimer()
        return () => {
          pollers.delete(id)
          syncPollTimer()
        }
      }

      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener)
          if (listeners.size === 1) attachGlobal()
          return () => {
            listeners.delete(listener)
            if (listeners.size === 0) detachGlobal()
          }
        },
        registerPoller,
        refresh,
      }
    })()

    /** The applied-route snapshot, shared across settings & sidebar with one adaptive poll timer and zero loading flicker. */
    function useRouteStatus(revision, pollMs = 0) {
      const snap = React.useSyncExternalStore(routeStore.subscribe, routeStore.getSnapshot, routeStore.getSnapshot)
      const refresh = React.useCallback((forceRedetect = false) => routeStore.refresh(forceRedetect, false), [])
      React.useEffect(() => {
        void routeStore.refresh(false, true)
      }, [revision])
      React.useEffect(() => routeStore.registerPoller(pollMs), [pollMs])
      return React.useMemo(() => ({ ...snap, refresh }), [snap, refresh])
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

    /** Route-aware human reason for a failed probe (never blames proxy on direct routes). */
    function probeErrorLabel(t, res) {
      const code = res?.code
      if (!code) return res?.error || t('testFailed')
      const viaProxy = Boolean(res?.route && res.route !== 'direct')
      if (viaProxy && (code === 'refused' || code === 'reset')) {
        return label(t, 'test', `${code}_proxy`) || label(t, 'test', code) || res?.error || t('testFailed')
      }
      return label(t, 'test', code) || res?.error || t('testFailed')
    }

    /** Keyboard ArrowUp/ArrowDown/Home/End focus helper for custom listbox/menu overlays. */
    function handleMenuKeyNav(event, containerEl) {
      if (!containerEl) return false
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return false
      const items = [...containerEl.querySelectorAll('button:not(:disabled)')]
      if (!items.length) return false
      event.preventDefault()
      event.stopPropagation()
      const idx = items.indexOf(document.activeElement)
      let nextIdx = 0
      if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = items.length - 1
      else if (event.key === 'ArrowDown') nextIdx = idx === -1 ? 0 : (idx + 1) % items.length
      else nextIdx = idx <= 0 ? items.length - 1 : idx - 1
      items[nextIdx]?.focus?.()
      return true
    }

    /** Structured frosted-glass card for global, per-provider, and sidebar probe results. */
    const TestResultCard = memo(function TestResultCard({ t, res, compact = false, onDismiss = null }) {
      if (!res) return null
      const exitData = res.kind === 'exit-ip' ? res : res.exit
      const geoParts = []
      if (exitData?.country) geoParts.push(exitData.country)
      if (exitData?.city) geoParts.push(exitData.city)
      else if (exitData?.colo) geoParts.push(`CF ${exitData.colo}`)
      const geoLabel = geoParts.join(' · ')
      const exitIp = exitData?.ip || ''
      const exitTooltip = [exitData?.org, exitData?.source ? `via ${exitData.source}` : ''].filter(Boolean).join(' · ')
      const ms = typeof res.latencyMs === 'number' ? `${res.latencyMs} ms` : ''
      const isDirectVia = res.route === 'direct' || !res.endpoint
      const viaLabel = isDirectVia
        ? (res.fallbackActive ? t('testFallbackDirect') : (res.bypassed ? t('testBypassed') : t('direct')))
        : shortProxyLabel(res.endpoint)
      const host = res.kind === 'exit-ip' ? '' : (res.target ? displayHost(res.target) : '')
      const statusText = res.ok
        ? (res.kind === 'exit-ip' ? (geoLabel ? `${t('testExitLabel')} ${geoLabel}` : t('testOk')) : t('testOk'))
        : probeErrorLabel(t, res)

      return h('div', {
        className: `dshp-testRes ${res.ok ? 'dshp-testOk' : 'dshp-testErr'}${compact ? ' dshp-menuTestRes' : ''}`,
        role: 'status',
      },
        h('div', { className: 'dshp-testTop' },
          h('span', { className: 'dshp-testStatus' },
            h('span', { className: 'dshp-dot', 'data-state': res.ok ? (res.fallbackActive ? 'warn' : 'active') : 'error' }),
            h('span', null, statusText)),
          h('span', { className: 'dshp-testMetrics' },
            res.ok && res.status && res.kind !== 'exit-ip' && h('span', { className: 'dshp-testChip' }, `HTTP ${res.status}`),
            ms && h('span', { className: 'dshp-testChip' }, ms),
            res.exitLoading && res.kind !== 'exit-ip' && h('span', {
              className: 'dshp-testChip dshp-testChipMuted',
            }, t('testExitLoading')),
            !res.exitLoading && geoLabel && res.kind !== 'exit-ip' && h('span', {
              className: 'dshp-testChip dshp-testChipGeo',
              title: exitTooltip || undefined,
            },
              h(GlobeIcon, { size: 11 }),
              h('span', null, geoLabel)),
            !res.exitLoading && !geoLabel && res.ok && res.exitError && res.kind !== 'exit-ip' && h('span', {
              className: 'dshp-testChip dshp-testChipWarn',
              title: [
                res.exitError.code ? label(t, 'test', res.exitError.code) : '',
                res.exitError.error || '',
              ].filter(Boolean).join(' · ') || undefined,
            }, t('testExitFailed')),
            onDismiss && h('button', {
              type: 'button',
              className: 'dshp-testClose',
              title: t('testDismiss'),
              'aria-label': t('testDismiss'),
              onClick: onDismiss,
            }, '×'))),
        h('div', { className: 'dshp-testSub' },
          h('span', { className: 'dshp-testRoute' },
            h('span', isDirectVia ? { className: 'dshp-testViaText' } : null, viaLabel),
            host && h('span', { className: 'dshp-testArrow', 'aria-hidden': true }, '→'),
            host && h('span', null, host),
            host && res.targetSource === 'fallback' && h('span', { className: 'dshp-testTag' }, `(${t('testFallbackTag')})`)),
          exitIp && h('span', {
            className: 'dshp-testIp',
            title: exitTooltip || undefined,
          }, exitIp)),
        !res.ok && res.code === 'network-error' && res.error && h('div', { className: 'dshp-testDetailErr' }, res.error))
    })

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
    const TargetDropdown = memo(function TargetDropdown({ value, disabled, t, onChange }) {
      const [open, setOpen] = React.useState(false)
      const [pos, setPos] = React.useState(null)
      const trigger = React.useRef(null)
      const menu = React.useRef(null)
      const current = TEST_TARGETS.find((item) => item.id === value) ?? TEST_TARGETS[0]
      const currentLabel = current.label || t(current.labelKey || 'testTargetCustom')

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (trigger.current?.contains(event.target) || menu.current?.contains(event.target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (handleMenuKeyNav(event, menu.current)) return
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation?.()
          setOpen(false)
          trigger.current?.focus?.()
        }
        const close = () => setOpen(false)
        const onScroll = (event) => {
          if (menu.current?.contains(event.target)) return
          setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', close)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', close)
          window.removeEventListener('scroll', onScroll, true)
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
                h('span', { className: 'dshp-ddItemTitle' }, item.label || t(item.labelKey || 'testTargetCustom')),
                item.host && h('span', { className: 'dshp-ddHost' }, item.host)),
              h('span', { className: 'dshp-ddCheck', 'aria-hidden': true },
                active && h(CheckIcon, { size: 13 })))
          })))
    })

    /** Determine the sidebar globe dot visual state from real Host routing and live liveness. */
    function quickDotState(mode, status, restartMessage, online = true) {
      if (!online) return 'error'
      if (restartMessage) return 'restart'
      if (!status) return 'direct'
      if (status.fallbackActive) return 'warn'
      if (status.route && status.route !== 'direct') {
        if (status.proxyReachable === false || status.proxyDegraded) return 'error'
        return 'active'
      }
      if (mode === 'system' && status.code === 'system-unavailable') return 'direct'
      if (mode !== 'direct' && status.code && status.code !== 'applied' && status.code !== 'direct') return 'error'
      return 'direct'
    }

    /** Short status line inside the sidebar quick popover. */
    function quickMenuStatus(t, mode, status, online = true) {
      if (!online) return { text: t('networkOffline'), isError: true }
      if (!status) return { text: t('loading'), isError: false }
      if (status.fallbackActive) {
        const proto = status.configuredRoute === 'socks5' ? 'SOCKS5' : 'HTTP'
        const ep = displayEndpoint(status.configuredEndpoint) || '—'
        return { text: `${proto} → ${ep} · ${t('fallbackActiveNotice')}`, isError: false, isWarn: true }
      }
      if (status.route && status.route !== 'direct') {
        const proto = status.route === 'socks5' ? 'SOCKS5' : 'HTTP'
        const ep = displayEndpoint(status.httpEndpoint || status.httpsEndpoint) || '—'
        if (status.proxyReachable === false) {
          return { text: `${proto} → ${ep} · ${t('proxyUnreachable')}`, isError: true }
        }
        if (status.proxyDegraded) {
          const reason = label(t, 'test', status.proxyDegraded.code) || t('testFailed')
          return { text: `${proto} → ${ep} · ${reason}`, isError: true }
        }
        return { text: `${proto} → ${ep}`, isError: false }
      }
      if (mode === 'system' && status.code === 'system-unavailable') {
        return { text: t('systemDirectSummary'), isError: false }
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
      if (status.mode === 'system' && status.code === 'system-unavailable') {
        return t('systemDirectSummary')
      }
      const parts = [t(status.mode) || status.mode]
      if (status.source && status.source !== 'none') parts.push(label(t, 'source', status.source))
      if (status.fallbackActive) {
        if (status.configuredEndpoint) {
          parts.push(`${status.configuredRoute === 'socks5' ? 'SOCKS5' : 'HTTP'} → ${displayEndpoint(status.configuredEndpoint) || '—'}`)
        }
        parts.push(t('fallbackActiveNotice'))
        return parts.filter(Boolean).join(' · ')
      }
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
        const ep = entryStatus.configuredEndpoint || entryStatus.endpoint
        const proto = (entryStatus.configuredRoute || entryStatus.route) === 'socks5' ? 'SOCKS5' : 'HTTP'
        if (ep) parts.push(`${proto} → ${displayEndpoint(ep)}`)
        if (entryStatus.fallbackActive) parts.push(t('statusBadgeFallback'))
        else if (entryStatus.reachable === false) parts.push(t('proxyUnreachable'))
        return parts.filter(Boolean).join(' · ')
      }
      return `${label(t, 'code', entryStatus.code)} · ${t('providerFallback')}`
    }

    /** Memoized request log list so typing in Settings inputs never re-reconciles up to 80 rows per keystroke. */
    const RequestLogList = memo(function RequestLogList({ t, entries, filter }) {
      const filteredLogs = React.useMemo(() => {
        if (!Array.isArray(entries) || entries.length === 0) return EMPTY_LIST
        if (filter === 'all') return entries
        return entries.filter((item) => {
          if (filter === 'proxied') return item.route && item.route !== 'direct'
          if (filter === 'direct') return !item.route || item.route === 'direct'
          if (filter === 'error') return item.ok === false || Boolean(item.error)
          return true
        })
      }, [entries, filter])

      if (filteredLogs.length === 0) {
        return h('div', { className: 'dshp-hint' },
          entries.length === 0 ? t('logEmpty') : t('logEmptyFiltered'))
      }

      const formatClock = (ts) => {
        if (!ts) return ''
        const d = new Date(ts)
        const pad = (n) => String(n).padStart(2, '0')
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      }
      const shortLogTarget = (item) => {
        try {
          const u = new URL(item.url)
          return `${u.host}${u.pathname === '/' ? '' : u.pathname}`
        } catch {
          return item.url || item.host || '—'
        }
      }

      return h('div', { className: 'dshp-logList' },
        filteredLogs.map((item) => {
          const rowDot = item.ok === null
            ? 'direct'
            : item.ok === false || item.error
              ? 'error'
              : item.decision === 'fallback-direct'
                ? 'warn'
                : 'active'
          const viaBadge = item.route && item.route !== 'direct'
            ? shortProxyLabel(item.endpoint) || t('logViaShort_proxied')
            : (label(t, 'logViaShort', item.decision) || t('direct'))
          const statusChip = item.error
            ? item.error
            : (item.status !== null ? `HTTP ${item.status}` : t('logPending'))
          const ms = typeof item.latencyMs === 'number' ? `${item.latencyMs} ms` : ''
          const rowTooltip = [
            `${item.method} ${item.url}`,
            item.provider ? `provider: ${item.provider}` : '',
            item.matchedRule ? `rule: ${item.matchedRule}` : '',
            item.fallbackReason ? `fallback: ${item.fallbackReason}` : '',
          ].filter(Boolean).join(' · ')
          return h('div', {
            key: `req-${item.id}`,
            className: 'dshp-logRow',
            title: rowTooltip,
          },
            h('div', { className: 'dshp-logMain' },
              h('span', { className: 'dshp-dot', 'data-state': rowDot }),
              h('span', { className: 'dshp-logMethod' }, item.method || 'GET'),
              h('span', { className: 'dshp-logUrl' }, shortLogTarget(item)),
              h('span', { className: 'dshp-logTime' }, formatClock(item.at))),
            h('div', { className: 'dshp-logMeta' },
              h('span', { className: 'dshp-testChip' }, viaBadge),
              h('span', {
                className: `dshp-testChip${item.ok === false || item.error ? ' dshp-testChipWarn' : ''}`,
              }, [statusChip, ms].filter(Boolean).join(' · ')),
              item.provider && h('span', { className: 'dshp-provId' }, item.provider)))
        }))
    })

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
      const manualInputRef = React.useRef(null)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState('')
      const [globalTesting, setGlobalTesting] = React.useState(false)
      const [globalTestResult, setGlobalTestResult] = React.useState(null)
      const [testTargetId, setTestTargetId] = React.useState('gstatic')
      const [customTestUrl, setCustomTestUrl] = React.useState('')
      const [rangesOpen, setRangesOpen] = React.useState(false)
      const [bypassListOpen, setBypassListOpen] = React.useState(false)
      const [newLoopbackRule, setNewLoopbackRule] = React.useState('')
      const [newLanRule, setNewLanRule] = React.useState('')
      const [exitSourcesOpen, setExitSourcesOpen] = React.useState(false)
      const [newExitProbe, setNewExitProbe] = React.useState('')
      const [exitProbeError, setExitProbeError] = React.useState('')
      const [testingAll, setTestingAll] = React.useState(false)
      const [provTesting, setProvTesting] = React.useState(() => ({}))
      const [provTestResults, setProvTestResults] = React.useState(() => ({}))
      const [diagOpen, setDiagOpen] = React.useState(false)
      const [diagUrl, setDiagUrl] = React.useState('')
      const [diagScope, setDiagScope] = React.useState('')
      const [diagScopeOpen, setDiagScopeOpen] = React.useState(false)
      const [diagScopePos, setDiagScopePos] = React.useState(null)
      const diagScopeBtnRef = React.useRef(null)
      const diagScopeMenuRef = React.useRef(null)
      const [diagResult, setDiagResult] = React.useState(null)
      const [diagLoading, setDiagLoading] = React.useState(false)
      const [logEntries, setLogEntries] = React.useState(() => [])
      const [logLoading, setLogLoading] = React.useState(false)
      const [logFilter, setLogFilter] = React.useState('all')
      const probeSeqRef = React.useRef({})
      const probeControllersRef = React.useRef(new Map())
      const savingRef = React.useRef(false)
      const commitChainRef = React.useRef(Promise.resolve())
      const route = useRouteStatus(snapshot.revision, STATUS_POLL_ACTIVE_MS)

      const registerProbeController = React.useCallback((key, controller) => {
        const prev = probeControllersRef.current.get(key)
        if (prev) prev.abort()
        if (controller) probeControllersRef.current.set(key, controller)
        else probeControllersRef.current.delete(key)
      }, [])

      const abortProbeKey = React.useCallback((key) => {
        const ctrl = probeControllersRef.current.get(key)
        if (ctrl) {
          probeControllersRef.current.delete(key)
          ctrl.abort()
        }
      }, [])

      React.useEffect(() => () => {
        for (const ctrl of probeControllersRef.current.values()) ctrl.abort()
        probeControllersRef.current.clear()
      }, [])

      const fetchRequestLogs = React.useCallback(async (silent = false) => {
        if (!silent) setLogLoading(true)
        try {
          const url = new URL(DIAGNOSE_PATH, document.baseURI)
          const res = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'logs', limit: 80 }),
            signal: AbortSignal.timeout(5000),
          })
          const payload = await res.json().catch(() => null)
          if (payload?.ok && Array.isArray(payload.entries)) {
            setLogEntries(payload.entries)
          }
        } catch {
          // Ignore transient log read failures.
        } finally {
          if (!silent) setLogLoading(false)
        }
      }, [])

      const clearRequestLogs = async () => {
        setLogLoading(true)
        try {
          const url = new URL(DIAGNOSE_PATH, document.baseURI)
          const res = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'clear-logs' }),
            signal: AbortSignal.timeout(5000),
          })
          const payload = await res.json().catch(() => null)
          if (payload?.ok) {
            setLogEntries([])
            void route.refresh(false)
          }
        } catch {
          // Ignore transient failures.
        } finally {
          setLogLoading(false)
        }
      }

      const dismissDiagResult = React.useCallback(() => {
        probeSeqRef.current.customUrl = (probeSeqRef.current.customUrl ?? 0) + 1
        abortProbeKey('customUrl')
        setDiagResult(null)
      }, [abortProbeKey])

      const runUrlDiagnosis = React.useCallback(async (overrideUrl, overrideProvider) => {
        const target = String(overrideUrl !== undefined ? overrideUrl : diagUrl).trim()
        const prov = overrideProvider !== undefined ? overrideProvider : diagScope
        if (!target) {
          dismissDiagResult()
          return
        }
        const seq = (probeSeqRef.current.customUrl ?? 0) + 1
        probeSeqRef.current.customUrl = seq
        const wantExit = Boolean(draft.detectExitIp)
        const url = new URL(TEST_PATH, document.baseURI)
        const probeAbort = new AbortController()
        registerProbeController('customUrl', probeAbort)
        const speculativeAbort = wantExit ? new AbortController() : null
        const fetchDiagExit = (explicitVia = '', parentAbort = probeAbort) => {
          const reqAbort = new AbortController()
          const timeoutTimer = window.setTimeout(() => reqAbort.abort(), 10_000)
          const onParentAbort = () => reqAbort.abort()
          const onProbeAbort = () => reqAbort.abort()
          if (parentAbort?.signal.aborted || probeAbort.signal.aborted) reqAbort.abort()
          else {
            if (parentAbort && parentAbort !== probeAbort) {
              parentAbort.signal.addEventListener('abort', onParentAbort, { once: true })
            }
            probeAbort.signal.addEventListener('abort', onProbeAbort, { once: true })
          }
          return fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode: 'exit-ip',
              url: target,
              ...(prov ? { provider: prov } : {}),
              ...(explicitVia ? { via: explicitVia, force: true } : {}),
            }),
            signal: reqAbort.signal,
          })
            .then((r) => r.json().catch(() => null))
            .catch(() => null)
            .finally(() => {
              window.clearTimeout(timeoutTimer)
              if (parentAbort && parentAbort !== probeAbort) {
                parentAbort.signal.removeEventListener('abort', onParentAbort)
              }
              probeAbort.signal.removeEventListener('abort', onProbeAbort)
            })
        }
        const exitPromise = wantExit ? fetchDiagExit('', speculativeAbort) : null

        setDiagLoading(true)
        const connAbort = new AbortController()
        const connTimer = window.setTimeout(() => connAbort.abort(), 12_000)
        const onConnParentAbort = () => connAbort.abort()
        probeAbort.signal.addEventListener('abort', onConnParentAbort, { once: true })
        try {
          const payload = { url: target }
          if (prov) payload.provider = prov
          if (wantExit) payload.includeExit = false
          const res = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: connAbort.signal,
          })
          const result = await res.json().catch(() => null)
          const resolved = result && typeof result === 'object'
            ? result
            : { ok: false, code: 'http-error', status: res.status, error: `HTTP ${res.status}` }
          if (probeSeqRef.current.customUrl !== seq) {
            speculativeAbort?.abort()
            return
          }
          const attachExitLater = Boolean(wantExit && resolved.ok)
          setDiagResult(attachExitLater ? { ...resolved, exitLoading: true } : resolved)
          void fetchRequestLogs(true)
          if (!resolved.ok && (resolved.code === 'refused' || resolved.code === 'reset')) {
            void route.refresh(true)
          }
          if (!attachExitLater) {
            speculativeAbort?.abort()
          } else if (exitPromise) {
            const finalExitPromise = resolved.fallbackActive
              ? (speculativeAbort?.abort(), fetchDiagExit('direct', probeAbort))
              : exitPromise
            const applyExitPayload = (exitRes) => {
              setDiagResult((current) => {
                if (!current) return current
                if (exitRes?.skipped) {
                  return { ...current, exitLoading: false, exitError: null }
                }
                if (exitRes?.ok) {
                  return {
                    ...current,
                    exitLoading: false,
                    exitError: null,
                    exit: {
                      ip: exitRes.ip ?? null,
                      country: exitRes.country ?? null,
                      region: exitRes.region ?? null,
                      city: exitRes.city ?? null,
                      org: exitRes.org ?? null,
                      colo: exitRes.colo ?? null,
                      source: exitRes.source ?? null,
                    },
                  }
                }
                return {
                  ...current,
                  exitLoading: false,
                  exitError: {
                    code: exitRes?.code ?? 'timeout',
                    error: exitRes?.error ?? '',
                  },
                }
              })
            }
            void finalExitPromise.then((exitRes) => {
              if (probeSeqRef.current.customUrl !== seq) return
              if (resolved.route !== 'direct' && exitRes?.route === 'direct' && !exitRes?.skipped) {
                void fetchDiagExit('proxy', probeAbort).then((retryRes) => {
                  if (probeSeqRef.current.customUrl !== seq) return
                  applyExitPayload(retryRes)
                })
                return
              }
              applyExitPayload(exitRes)
            })
          }
        } catch {
          speculativeAbort?.abort()
          if (probeSeqRef.current.customUrl === seq) {
            setDiagResult({ ok: false, code: 'network-error', error: t('statusUnavailable') })
          }
        } finally {
          window.clearTimeout(connTimer)
          probeAbort.signal.removeEventListener('abort', onConnParentAbort)
          if (probeSeqRef.current.customUrl === seq) setDiagLoading(false)
        }
      }, [diagUrl, diagScope, draft.detectExitIp, dismissDiagResult, fetchRequestLogs, registerProbeController, route, t])

      React.useEffect(() => {
        if (!diagOpen) return
        void fetchRequestLogs(true)
      }, [diagOpen, route.status?.requestLogSeq, fetchRequestLogs])

      React.useEffect(() => {
        if (!diagScopeOpen) return undefined
        const onPointerDown = (event) => {
          if (diagScopeBtnRef.current?.contains(event.target) || diagScopeMenuRef.current?.contains(event.target)) return
          setDiagScopeOpen(false)
        }
        const onKeyDown = (event) => {
          if (handleMenuKeyNav(event, diagScopeMenuRef.current)) return
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation?.()
          setDiagScopeOpen(false)
          diagScopeBtnRef.current?.focus?.()
        }
        const close = () => setDiagScopeOpen(false)
        const onScroll = (event) => {
          if (diagScopeMenuRef.current?.contains(event.target)) return
          setDiagScopeOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', close)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', close)
          window.removeEventListener('scroll', onScroll, true)
        }
      }, [diagScopeOpen])

      const dismissGlobalTest = React.useCallback(() => {
        probeSeqRef.current.global = (probeSeqRef.current.global ?? 0) + 1
        abortProbeKey('global')
        setGlobalTestResult(null)
      }, [abortProbeKey])

      const dismissProviderTest = React.useCallback((providerId) => {
        const key = `p:${providerId}`
        probeSeqRef.current[key] = (probeSeqRef.current[key] ?? 0) + 1
        abortProbeKey(key)
        setProvTestResults((before) => {
          if (!before[providerId]) return before
          const copy = { ...before }
          delete copy[providerId]
          return copy
        })
      }, [abortProbeKey])

      const clearAllProviderTests = React.useCallback(() => {
        for (const key of Object.keys(probeSeqRef.current)) {
          if (key.startsWith('p:')) {
            probeSeqRef.current[key] = (probeSeqRef.current[key] ?? 0) + 1
            abortProbeKey(key)
          }
        }
        setProvTestResults({})
      }, [abortProbeKey])

      const handleTargetChange = React.useCallback((nextId) => {
        setTestTargetId(nextId)
        dismissGlobalTest()
      }, [dismissGlobalTest])

      const resolveGlobalTestUrl = () => {
        if (testTargetId === 'custom') return customTestUrl.trim()
        const hit = TEST_TARGETS.find((entry) => entry.id === testTargetId)
        return hit?.url || ''
      }

      const executeProbeRequest = async (providerId, options = {}) => {
        const isProvider = Boolean(providerId)
        const seqKey = isProvider ? `p:${providerId}` : 'global'
        const seq = (probeSeqRef.current[seqKey] ?? 0) + 1
        probeSeqRef.current[seqKey] = seq
        const probeMode = options.mode || ''
        const overrideUrl = options.url || ''
        const wantExit = !probeMode && draft.detectExitIp !== false
        if (isProvider) {
          if (provTesting[providerId]) return
          setProvTesting((before) => ({ ...before, [providerId]: true }))
        } else {
          if (globalTesting) return
          setGlobalTesting(true)
        }
        const setTargetResult = (updater) => {
          if (probeSeqRef.current[seqKey] !== seq) return
          if (isProvider) {
            setProvTestResults((before) => ({
              ...before,
              [providerId]: typeof updater === 'function' ? updater(before[providerId]) : updater,
            }))
          } else {
            setGlobalTestResult((before) => (typeof updater === 'function' ? updater(before) : updater))
          }
        }
        const url = new URL(TEST_PATH, document.baseURI)
        const probeAbort = new AbortController()
        registerProbeController(seqKey, probeAbort)
        const speculativeAbort = wantExit ? new AbortController() : null
        const fetchExitProbe = (explicitVia = '', parentAbort = probeAbort) => {
          const reqAbort = new AbortController()
          const timeoutTimer = window.setTimeout(() => reqAbort.abort(), 10_000)
          const onParentAbort = () => reqAbort.abort()
          const onProbeAbort = () => reqAbort.abort()
          if (parentAbort?.signal.aborted || probeAbort.signal.aborted) reqAbort.abort()
          else {
            if (parentAbort && parentAbort !== probeAbort) {
              parentAbort.signal.addEventListener('abort', onParentAbort, { once: true })
            }
            probeAbort.signal.addEventListener('abort', onProbeAbort, { once: true })
          }
          return fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode: 'exit-ip',
              ...(isProvider ? { provider: providerId } : {}),
              ...(overrideUrl ? { url: overrideUrl } : {}),
              ...(explicitVia ? { via: explicitVia, force: true } : {}),
            }),
            signal: reqAbort.signal,
          })
            .then((r) => r.json().catch(() => null))
            .catch(() => null)
            .finally(() => {
              window.clearTimeout(timeoutTimer)
              if (parentAbort && parentAbort !== probeAbort) {
                parentAbort.signal.removeEventListener('abort', onParentAbort)
              }
              probeAbort.signal.removeEventListener('abort', onProbeAbort)
            })
        }
        const exitPromise = wantExit ? fetchExitProbe('', speculativeAbort) : null

        const connAbort = new AbortController()
        const connTimer = window.setTimeout(() => connAbort.abort(), 12_000)
        const onConnParentAbort = () => connAbort.abort()
        probeAbort.signal.addEventListener('abort', onConnParentAbort, { once: true })

        try {
          const payload = {}
          if (isProvider) payload.provider = providerId
          if (probeMode) payload.mode = probeMode
          if (overrideUrl) payload.url = overrideUrl
          if (wantExit) payload.includeExit = false
          const response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: connAbort.signal,
          })
          const result = await response.json().catch(() => null)
          const resolved = result && typeof result === 'object'
            ? result
            : { ok: false, code: 'http-error', status: response.status, error: `HTTP ${response.status}` }

          const attachExitLater = Boolean(wantExit && resolved.ok)
          setTargetResult(attachExitLater ? { ...resolved, exitLoading: true } : resolved)

          if (!isProvider || (!resolved.ok && (resolved.code === 'refused' || resolved.code === 'reset'))) {
            void routeStore.refresh(true, true)
          }

          if (!attachExitLater) {
            speculativeAbort?.abort()
          } else if (exitPromise) {
            const finalExitPromise = resolved.fallbackActive
              ? (speculativeAbort?.abort(), fetchExitProbe('direct', probeAbort))
              : exitPromise
            void finalExitPromise.then((exitRes) => {
              if (probeSeqRef.current[seqKey] !== seq) return
              // If proxy just recovered mid-probe while the speculative exit probe went direct, re-probe via proxy.
              if (resolved.route !== 'direct' && exitRes?.route === 'direct' && !exitRes?.skipped) {
                void fetchExitProbe('proxy', probeAbort).then((retryRes) => {
                  if (probeSeqRef.current[seqKey] !== seq) return
                  setTargetResult((current) => {
                    if (!current) return current
                    if (retryRes?.ok) {
                      return {
                        ...current,
                        exitLoading: false,
                        exitError: null,
                        exit: {
                          ip: retryRes.ip ?? null,
                          country: retryRes.country ?? null,
                          region: retryRes.region ?? null,
                          city: retryRes.city ?? null,
                          org: retryRes.org ?? null,
                          colo: retryRes.colo ?? null,
                          source: retryRes.source ?? null,
                        },
                      }
                    }
                    return {
                      ...current,
                      exitLoading: false,
                      exitError: { code: retryRes?.code ?? 'timeout', error: retryRes?.error ?? '' },
                    }
                  })
                })
                return
              }
              setTargetResult((current) => {
                if (!current) return current
                if (exitRes?.skipped) {
                  return { ...current, exitLoading: false, exitError: null }
                }
                if (exitRes?.ok) {
                  return {
                    ...current,
                    exitLoading: false,
                    exitError: null,
                    exit: {
                      ip: exitRes.ip ?? null,
                      country: exitRes.country ?? null,
                      region: exitRes.region ?? null,
                      city: exitRes.city ?? null,
                      org: exitRes.org ?? null,
                      colo: exitRes.colo ?? null,
                      source: exitRes.source ?? null,
                    },
                  }
                }
                return {
                  ...current,
                  exitLoading: false,
                  exitError: {
                    code: exitRes?.code ?? 'timeout',
                    error: exitRes?.error ?? '',
                  },
                }
              })
            })
          }
        } catch {
          speculativeAbort?.abort()
          setTargetResult({ ok: false, code: 'network-error', error: t('statusUnavailable') })
        } finally {
          window.clearTimeout(connTimer)
          probeAbort.signal.removeEventListener('abort', onConnParentAbort)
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

      const enqueueCommit = (task) => {
        const next = commitChainRef.current.then(task)
        commitChainRef.current = next.catch(() => {})
        return next
      }

      const commit = (patch, options = {}) => enqueueCommit(async () => {
        const preserveDraft = Boolean(options?.preserveDraft)
        savingRef.current = true
        setSaving(true)
        setError('')
        try {
          const latest = scope.getSnapshot()
          const ops = Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value }))
          const accepted = await scope.mutate(ops, latest.revision)
          if (!accepted) {
            if (!preserveDraft) {
              setDraft(fromSnapshot(scope.getSnapshot()))
              setDirty(false)
            }
            setError(t('saveFailed'))
            return false
          }
          const committedSnap = fromSnapshot(scope.getSnapshot())
          if (preserveDraft) {
            setDraft((before) => {
              const merged = { ...before }
              for (const key of Object.keys(patch)) {
                if (key in committedSnap) merged[key] = committedSnap[key]
              }
              return merged
            })
          } else {
            setDraft(committedSnap)
            setDirty(false)
          }
          dismissGlobalTest()
          if ('mode' in patch || 'proxy' in patch) {
            setProvTestResults((before) => {
              const keys = Object.keys(before)
              if (!keys.length) return before
              const next = {}
              for (const id of keys) {
                const entry = provDrafts[id]
                if (entry && entry.mode !== 'inherit') {
                  next[id] = before[id]
                } else {
                  const pKey = `p:${id}`
                  probeSeqRef.current[pKey] = (probeSeqRef.current[pKey] ?? 0) + 1
                  abortProbeKey(pKey)
                }
              }
              return Object.keys(next).length === keys.length ? before : next
            })
          }
          void route.refresh(false)
          return true
        } catch {
          if (!preserveDraft) {
            setDraft(fromSnapshot(scope.getSnapshot()))
            setDirty(false)
          }
          setError(t('saveFailed'))
          return false
        } finally {
          savingRef.current = false
          setSaving(false)
        }
      })

      const commitProviders = (providerId, nextEntry, options = {}) => enqueueCommit(async () => {
        const keepDirty = Boolean(options?.keepDirty)
        savingRef.current = true
        setSaving(true)
        setError('')
        const rollbackProvider = () => {
          const persisted = readProviders(scope.getSnapshot()?.value?.providers)
          setProvDrafts((before) => {
            const copy = { ...before }
            if (persisted[providerId]) copy[providerId] = persisted[providerId]
            else delete copy[providerId]
            return copy
          })
          setDirtyProvs((before) => {
            if (!before.has(providerId)) return before
            const copy = new Set(before)
            copy.delete(providerId)
            return copy
          })
        }
        try {
          const latest = scope.getSnapshot()
          const nextMap = readProviders(latest?.value?.providers)
          const prevPersisted = nextMap[providerId]
          const cleanTestUrl = String(nextEntry?.testUrl ?? '').trim()
          const nextMode = nextEntry && PROVIDER_MODES.includes(nextEntry.mode) ? nextEntry.mode : 'inherit'
          if (!nextEntry || (nextMode === 'inherit' && !cleanTestUrl)) {
            delete nextMap[providerId]
          } else {
            const preservedProxy = nextMode === 'manual'
              ? String(nextEntry.proxy ?? '').trim()
              : String(nextEntry.proxy ?? prevPersisted?.proxy ?? '').trim()
            nextMap[providerId] = {
              mode: nextMode,
              proxy: preservedProxy,
              ...(cleanTestUrl ? { testUrl: cleanTestUrl } : {}),
            }
          }
          const accepted = await scope.mutate(
            [{ op: 'set', path: ['providers'], value: nextMap }],
            latest.revision,
          )
          if (!accepted) {
            rollbackProvider()
            setError(t('saveFailed'))
            return false
          }
          if (!keepDirty) {
            setDirtyProvs((before) => {
              if (!before.has(providerId)) return before
              const copy = new Set(before)
              copy.delete(providerId)
              return copy
            })
          }
          setProvErrors((before) => {
            if (!before[providerId]) return before
            const copy = { ...before }
            delete copy[providerId]
            return copy
          })
          dismissProviderTest(providerId)
          void route.refresh(false)
          return true
        } catch {
          rollbackProvider()
          setError(t('saveFailed'))
          return false
        } finally {
          savingRef.current = false
          setSaving(false)
        }
      })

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
          manualInputRef.current?.focus?.()
          return false
        }
        setDraft((before) => ({ ...before, mode: 'manual', proxy: url }))
        return commit({
          mode: 'manual',
          proxy: url,
          noProxy: splitRules(draft.noProxy),
          routingPolicy: draft.routingPolicy,
          proxyHosts: splitRules(draft.proxyHosts),
          exportEnv: draft.exportEnv,
          fallbackDirect: draft.fallbackDirect,
          agentTools: draft.agentTools,
          bypassLoopback: draft.bypassLoopback,
          bypassLan: draft.bypassLan,
          detectExitIp: draft.detectExitIp,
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

      const commitProxyHosts = () => {
        if (!dirty || saving) return
        if (draft.mode === 'manual') {
          void commitManual()
          return
        }
        void commit({ proxyHosts: splitRules(draft.proxyHosts) })
      }

      const changeRoutingPolicy = (nextPolicy) => {
        if (!ready || saving || nextPolicy === draft.routingPolicy) return
        setDraft((before) => ({ ...before, routingPolicy: nextPolicy }))
        if (draft.mode !== 'manual') {
          void commit({ routingPolicy: nextPolicy })
          return
        }
        if (proxyValid(draft.proxy)) {
          const url = normalizeClientProxy(draft.proxy)
          void commit(dirty ? {
            mode: 'manual',
            proxy: url,
            noProxy: splitRules(draft.noProxy),
            routingPolicy: nextPolicy,
            proxyHosts: splitRules(draft.proxyHosts),
            exportEnv: draft.exportEnv,
            fallbackDirect: draft.fallbackDirect,
            agentTools: draft.agentTools,
            bypassLoopback: draft.bypassLoopback,
            bypassLan: draft.bypassLan,
            detectExitIp: draft.detectExitIp,
          } : { routingPolicy: nextPolicy })
          return
        }
        setDirty(true)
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
            routingPolicy: draft.routingPolicy,
            proxyHosts: splitRules(draft.proxyHosts),
            exportEnv: key === 'exportEnv' ? next : draft.exportEnv,
            fallbackDirect: key === 'fallbackDirect' ? next : draft.fallbackDirect,
            agentTools: key === 'agentTools' ? next : draft.agentTools,
            bypassLoopback: key === 'bypassLoopback' ? next : draft.bypassLoopback,
            bypassLan: key === 'bypassLan' ? next : draft.bypassLan,
            detectExitIp: key === 'detectExitIp' ? next : draft.detectExitIp,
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
        await commit({ presets: [...existing, key] }, { preserveDraft: true })
      }

      const removePreset = async (targetKey) => {
        if (!writable || saving) return
        const latest = scope.getSnapshot()
        const existing = readPresets(latest?.value?.presets)
        const next = existing.filter((item) => item !== targetKey)
        if (next.length === existing.length) return
        await commit({ presets: next }, { preserveDraft: true })
      }

      const updateRangeRules = async (kind, nextRules) => {
        if (!writable || saving) return
        const rulesKey = kind === 'loopback' ? 'loopbackRules' : 'lanRules'
        const flagKey = kind === 'loopback' ? 'bypassLoopback' : 'bypassLan'
        const defaults = kind === 'loopback' ? DEFAULT_LOOPBACK_RULES : DEFAULT_LAN_RULES
        const cleaned = readRuleList(nextRules)
        if (cleaned.length === 0) {
          await commit({ [flagKey]: false, [rulesKey]: [] }, { preserveDraft: true })
          return
        }
        const matchesDefault = cleaned.length === defaults.length
          && cleaned.every((rule, i) => rule === defaults[i])
        await commit({ [rulesKey]: matchesDefault ? [] : cleaned }, { preserveDraft: true })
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
        await commit({ [rulesKey]: [] }, { preserveDraft: true })
      }

      const updateExitProbes = async (nextUrls) => {
        if (!writable || saving) return
        const cleaned = readExitProbeList(nextUrls)
        setExitProbeError('')
        if (cleaned.length === 0) {
          await commit({ detectExitIp: false, exitProbes: [] }, { preserveDraft: true })
          return
        }
        const matchesDefault = cleaned.length === DEFAULT_EXIT_PROBES.length
          && cleaned.every((url, i) => url === DEFAULT_EXIT_PROBES[i])
        await commit({ exitProbes: matchesDefault ? [] : cleaned }, { preserveDraft: true })
      }

      const addExitProbes = async (rawInput) => {
        const parts = String(rawInput ?? '').split(/[\n,\s]+/).map((s) => s.trim()).filter(Boolean)
        if (!parts.length) return
        const valid = []
        for (const p of parts) {
          const href = canonicalExitProbeHref(p)
          if (!href) {
            setExitProbeError(t('exitSourcesInvalid'))
            return
          }
          valid.push(href)
        }
        const current = draft.exitProbes.length ? draft.exitProbes : DEFAULT_EXIT_PROBES
        setNewExitProbe('')
        setExitProbeError('')
        await updateExitProbes([...current, ...valid])
      }

      const removeExitProbe = async (targetUrl) => {
        const current = draft.exitProbes.length ? draft.exitProbes : DEFAULT_EXIT_PROBES
        await updateExitProbes(current.filter((url) => url !== targetUrl))
      }

      const resetExitProbes = async () => {
        if (!writable || saving) return
        setExitProbeError('')
        await commit({ exitProbes: [], detectExitIp: true }, { preserveDraft: true })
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
            setProvDrafts((before) => {
              const copy = { ...before }
              delete copy[id]
              return copy
            })
            const persisted = readProviders(scope.getSnapshot()?.value?.providers)
            if (persisted[id]) void commitProviders(id, null)
          }
          return
        }
        const existingProxy = provDrafts[id]?.proxy ?? ''
        const existingTestUrl = provDrafts[id]?.testUrl ?? ''
        if (draft.mode === 'direct') {
          setExpandedProvs((before) => {
            const copy = new Set(before)
            copy.add(id)
            return copy
          })
          setProvDrafts((before) => ({
            ...before,
            [id]: { mode: 'manual', proxy: existingProxy, testUrl: existingTestUrl },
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
        const current = provDrafts[id] ?? { mode: 'inherit', proxy: '', testUrl: '' }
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
        const nextEntry = { mode, proxy: current.proxy ?? '', testUrl: current.testUrl ?? '' }
        setProvDrafts((before) => {
          const copy = { ...before }
          if (mode === 'inherit' && !nextEntry.testUrl) delete copy[id]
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
        if (overrideProxy === undefined && !dirtyProvs.has(id)) return true
        const raw = overrideProxy !== undefined ? overrideProxy : current?.proxy
        if (overrideProxy === undefined && (!current || current.mode !== 'manual')) return true
        const url = normalizeClientProxy(raw)
        if (!proxyValid(url)) {
          setProvErrors((before) => ({ ...before, [id]: t('invalid') }))
          return false
        }
        const localRules = [...(draft.loopbackRules || []), ...(draft.lanRules || [])]
        const rawTestUrl = String(current?.testUrl ?? '').trim()
        const normalizedTestUrl = rawTestUrl ? normalizeClientProbeUrl(rawTestUrl, localRules) : ''
        if (rawTestUrl && !normalizedTestUrl) {
          setProvErrors((before) => ({ ...before, [id]: t('test_invalid_url') }))
          return false
        }
        const nextEntry = { mode: 'manual', proxy: url, testUrl: normalizedTestUrl || '' }
        setProvDrafts((before) => ({ ...before, [id]: nextEntry }))
        setExpandedProvs((before) => {
          if (!before.has(id)) return before
          const copy = new Set(before)
          copy.delete(id)
          return copy
        })
        return commitProviders(id, nextEntry)
      }

      const commitProviderTestUrl = async (id) => {
        if (saving) return false
        if (!dirtyProvs.has(id)) return true
        const current = provDrafts[id] ?? { mode: 'inherit', proxy: '', testUrl: '' }
        const raw = String(current.testUrl ?? '').trim()
        const localRules = [...(draft.loopbackRules || []), ...(draft.lanRules || [])]
        const normalized = normalizeClientProbeUrl(raw, localRules)
        if (raw && !normalized) {
          setProvErrors((before) => ({ ...before, [id]: t('test_invalid_url') }))
          return false
        }
        const nextTestUrl = normalized || ''
        const hasValidManual = current.mode === 'manual' && proxyValid(current.proxy)
        const midManualEntry = current.mode === 'manual' && !hasValidManual
        const effectiveMode = midManualEntry ? 'inherit' : current.mode
        const effectiveProxy = effectiveMode === 'manual' ? normalizeClientProxy(current.proxy) : ''
        const nextEntry = { mode: effectiveMode, proxy: effectiveProxy, testUrl: nextTestUrl }
        setProvDrafts((before) => {
          const copy = { ...before }
          if (midManualEntry) {
            // Keep manual panel open if user was mid-entry on proxy, while persisting testUrl.
            copy[id] = { mode: 'manual', proxy: current.proxy ?? '', testUrl: nextTestUrl }
          } else if (effectiveMode === 'inherit' && !nextTestUrl) {
            delete copy[id]
          } else {
            copy[id] = nextEntry
          }
          return copy
        })
        return commitProviders(id, nextEntry, { keepDirty: midManualEntry })
      }

      const flushPendingForProbe = async (providerId) => {
        if (!providerId) {
          if (!dirty) return true
          if (draft.mode === 'manual') return commitManual()
          return commit(
            draft.routingPolicy === 'only'
              ? { proxyHosts: splitRules(draft.proxyHosts) }
              : { noProxy: splitRules(draft.noProxy) },
          )
        }
        if (!dirtyProvs.has(providerId)) return true
        const current = provDrafts[providerId]
        if (current?.mode === 'manual') {
          if (current.proxy?.trim()) return commitProviderManual(providerId)
          if (current.testUrl?.trim()) return commitProviderTestUrl(providerId)
          return true
        }
        if (current?.testUrl !== undefined) {
          return commitProviderTestUrl(providerId)
        }
        return true
      }

      const runProbe = async (providerId) => {
        const isProvider = Boolean(providerId)
        const flushed = await flushPendingForProbe(providerId)
        if (!flushed) return
        if (!isProvider) {
          const targetUrl = resolveGlobalTestUrl()
          if (testTargetId === 'custom' && !targetUrl) {
            setGlobalTestResult({ ok: false, code: 'invalid-url', error: t('test_invalid_url') })
            return
          }
          await executeProbeRequest('', { url: targetUrl })
          return
        }
        await executeProbeRequest(providerId)
      }

      const runProbeAll = async (providers) => {
        if (testingAll || saving || !providers.length) return
        setTestingAll(true)
        try {
          const readyProviders = []
          for (const p of providers) {
            const flushed = await flushPendingForProbe(p.id)
            if (flushed) readyProviders.push(p)
          }
          await Promise.all(readyProviders.map((p) => executeProbeRequest(p.id)))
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
        const existing = provDrafts[id]
        if (!existing || existing.mode === 'inherit') {
          toggleProviderOverride(id, true)
        }
      }

      const openProvSuggestions = () => {
        const rect = provInputRef.current?.getBoundingClientRect()
        if (!rect) return
        const menuHeight = 248
        const width = Math.min(Math.max(220, Math.round(rect.width)), Math.max(220, window.innerWidth - 16))
        const left = Math.max(8, Math.min(Math.round(rect.left), Math.max(8, window.innerWidth - width - 8)))
        const spaceBelow = window.innerHeight - rect.bottom
        const openUp = spaceBelow < menuHeight && rect.top > spaceBelow
        setProvSuggestPos({
          left,
          width,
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
          if (handleMenuKeyNav(event, provMenuRef.current)) return
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation?.()
          setProvSuggestOpen(false)
          provInputRef.current?.focus?.()
        }
        const close = () => setProvSuggestOpen(false)
        const onScroll = (event) => {
          if (provMenuRef.current?.contains(event.target)) return
          setProvSuggestOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', close)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', close)
          window.removeEventListener('scroll', onScroll, true)
        }
      }, [provSuggestOpen])

      const removeCustomProvider = (id) => {
        setExtraProvIds((before) => before.filter((item) => item !== id))
        if (diagScope === id) setDiagScope('')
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

      const available = Array.isArray(route.status?.availableProviders) ? route.status.availableProviders : EMPTY_LIST
      const { visibleProviders, suggestions } = React.useMemo(() => {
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
        return {
          visibleProviders: [...visibleMap.values()],
          suggestions: available.filter((entry) => !visibleMap.has(entry.id)),
        }
      }, [available, provDrafts, extraProvIds])
      const filteredSuggestions = React.useMemo(() => {
        const provQuery = newProvId.trim().toLowerCase()
        if (!provQuery) return suggestions
        return suggestions.filter((entry) => entry.id.toLowerCase().includes(provQuery)
          || String(entry.name || '').toLowerCase().includes(provQuery))
      }, [suggestions, newProvId])

      React.useEffect(() => {
        if (!diagScope) return
        if (!visibleProviders.some((p) => p.id === diagScope)) {
          setDiagScope('')
        }
      }, [diagScope, visibleProviders])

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
      const hasCustomExitProbes = draft.exitProbes.length > 0

      const renderExitSourcesEditor = () => {
        const enabled = draft.detectExitIp
        const activeList = draft.exitProbes.length > 0 ? draft.exitProbes : DEFAULT_EXIT_PROBES
        const activeCanonicalSet = new Set(activeList.map((u) => canonicalExitProbeHref(u)).filter(Boolean))
        const isCustom = draft.exitProbes.length > 0
        const missingSuggestions = EXTRA_EXIT_PROBE_SUGGESTIONS.filter((url) => !activeCanonicalSet.has(canonicalExitProbeHref(url)))

        return h('div', { className: 'dshp-rangePanel' },
          h('div', { className: 'dshp-rangeBlock' },
            h('div', { className: 'dshp-rangeHead' },
              h('span', { className: 'dshp-rangeTitleWrap' },
                h('span', { className: 'dshp-rangeTitle' }, t('exitSourcesTitle')),
                h('span', {
                  className: `dshp-rangeBadge${isCustom ? ' dshp-rangeBadgeCustom' : ''}`,
                }, `${t(isCustom ? 'rangeCustomBadge' : 'rangeDefaultBadge')} · ${activeList.length}`)),
              (isCustom || !enabled) && h('button', {
                type: 'button',
                className: 'dshp-linkBtn',
                disabled: !writable || saving,
                onClick: () => void resetExitProbes(),
              }, t('rangeReset'))),
            h('div', { className: 'dshp-hint' }, t('exitSourcesHint')),
            checkbox(enabled, !writable || saving, (event) => {
              toggleFlag('detectExitIp', event.target.checked)
            }, t('exitSourcesEnable')),
            !enabled && h('div', { className: 'dshp-hint' }, t('exitSourcesDisabled')),
            h('div', { className: `dshp-rangeBlock${enabled ? '' : ' dshp-rangeDim'}` },
              h('div', { className: 'dshp-chips' },
                activeList.map((url) => h('span', { key: url, className: 'dshp-token', title: url },
                  h('span', { className: 'dshp-tokenText' }, shortExitProbeLabel(url)),
                  h('button', {
                    type: 'button',
                    className: 'dshp-tokenDel',
                    title: `${t('rangeRemoveRule')} ${url}`,
                    'aria-label': `${t('rangeRemoveRule')} ${url}`,
                    disabled: !writable || saving,
                    onClick: () => void removeExitProbe(url),
                  }, '×'))),
                missingSuggestions.map((url) => h('button', {
                  key: `add-${url}`,
                  type: 'button',
                  className: 'dshp-suggestToken',
                  title: url,
                  disabled: !writable || saving,
                  onClick: () => void addExitProbes(url),
                }, `+ ${shortExitProbeLabel(url)}`))),
              h('div', { className: 'dshp-addRow' },
                h('input', {
                  className: 'dshp-input dshp-inputSm',
                  type: 'text',
                  value: newExitProbe,
                  placeholder: t('exitSourcesPlaceholder'),
                  spellCheck: false,
                  autoComplete: 'off',
                  disabled: !writable || saving,
                  onChange: (event) => {
                    setNewExitProbe(event.target.value)
                    if (exitProbeError) setExitProbeError('')
                  },
                  onKeyDown: (event) => {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    void addExitProbes(newExitProbe)
                  },
                }),
                h('button', {
                  type: 'button',
                  className: 'dshp-btn',
                  disabled: !writable || saving || !newExitProbe.trim(),
                  onClick: () => void addExitProbes(newExitProbe),
                }, t('providerAdd'))),
              exitProbeError && h('div', { className: 'dshp-error', role: 'alert' },
                h('span', { className: 'dshp-dot', 'data-state': 'error' }),
                h('span', null, exitProbeError)))))
      }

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
              className: 'dshp-input dshp-inputSm',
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

      const appliedProviders = route.status?.providers ?? {}
      const probeTargets = route.status?.probeTargets ?? {}

      const heading = asGroup ? t('modeLabel') : t('title')
      const restartMessage = getRestartMessage(t, route.status)
      const status = route.status
      const globalDotState = quickDotState(draft.mode, status, '', route.online)
      const globalStateText = !route.online
        ? t('statusBadgeOffline')
        : status && status.fallbackActive
          ? t('statusBadgeFallback')
          : status && status.route !== 'direct' && status.proxyReachable === false
            ? t('statusBadgeUnreachable')
            : globalDotState === 'active'
              ? t('statusBadgeActive')
              : globalDotState === 'error'
                ? t('statusBadgeError')
                : t('statusBadgeDirect')
      const activeOverrideCount = Object.values(provDrafts).filter((e) => e.mode !== 'inherit').length
      const telemetryPrimary = !route.online
        ? t('networkOffline')
        : route.loading
          ? t('loading')
          : !status
            ? t('statusUnavailable')
            : status.fallbackActive
              ? [
                  status.source && status.source !== 'none' ? label(t, 'source', status.source) : (t(status.mode) || status.mode),
                  t('fallbackActiveNotice'),
                ].filter(Boolean).join(' · ')
              : status.mode === 'direct' && status.code === 'direct'
                ? t('directSummary')
                : status.mode === 'system' && status.code === 'system-unavailable'
                  ? t('systemDirectSummary')
                  : [
                    status.source && status.source !== 'none' ? label(t, 'source', status.source) : (t(status.mode) || status.mode),
                    status.code !== 'applied' ? label(t, 'code', status.code) : '',
                    status.route !== 'direct' && status.proxyReachable === false
                      ? t('proxyUnreachable')
                      : status.route !== 'direct' && status.proxyDegraded
                        ? (label(t, 'test', status.proxyDegraded.code) || t('testFailed'))
                        : '',
                  ].filter(Boolean).join(' · ')
      const telemetryEndpointMuted = Boolean(!route.loading && status?.fallbackActive && status?.configuredEndpoint)
      const telemetryEndpoint = !route.loading && status && status.route !== 'direct'
        ? `${status.route === 'socks5' ? 'SOCKS5' : 'HTTP'} · ${shortProxyLabel(status.httpEndpoint || status.httpsEndpoint) || '—'}`
        : telemetryEndpointMuted
          ? `${status.configuredRoute === 'socks5' ? 'SOCKS5' : 'HTTP'} · ${shortProxyLabel(status.configuredEndpoint) || '—'}`
          : ''
      const {
        isOnlyPolicy,
        activeProxyHostsList,
        systemNoProxyList,
        customNoProxyList,
        activeCustomLoopback,
        activeCustomLan,
        bypassGroupCount,
        noProxyDisplayCount,
        ruleCountLabel,
        extraTelemetryFlags,
        activeBypassExtras,
        canExpandBypass,
        bypassBadgeText,
      } = React.useMemo(() => {
        const only = !route.loading && status?.routingPolicy === 'only'
        const proxied = !route.loading && status && status.route !== 'direct'
        const proxyHostsList = only && proxied
          ? (Array.isArray(status.proxyHosts) ? status.proxyHosts : splitRules(draft.proxyHosts))
          : EMPTY_LIST
        const noProxyList = proxied && !only
          ? (Array.isArray(status.noProxy) ? status.noProxy : splitRules(draft.noProxy))
          : EMPTY_LIST
        const sysNoProxy = proxied && !only && Array.isArray(status.systemNoProxy)
          ? status.systemNoProxy
          : EMPTY_LIST
        const sysSet = sysNoProxy.length ? new Set(sysNoProxy) : null
        const customNoProxy = sysSet
          ? noProxyList.filter((rule) => !sysSet.has(rule))
          : noProxyList
        const customLoopback = proxied && Array.isArray(status.activeLoopbackRules)
          ? status.activeLoopbackRules
          : EMPTY_LIST
        const customLan = proxied && Array.isArray(status.activeLanRules)
          ? status.activeLanRules
          : EMPTY_LIST
        const groupCount = (only
          ? [proxyHostsList, customLoopback, customLan]
          : [sysNoProxy, customNoProxy, customLoopback, customLan]
        ).filter((list) => list.length > 0).length
        const totalUnique = only
          ? proxyHostsList.length
          : new Set([...noProxyList, ...customLoopback, ...customLan]).size
        const displayCount = proxied
          ? (only
              ? (proxyHostsList.length || (typeof status.proxyHostsCount === 'number' ? status.proxyHostsCount : 0))
              : (totalUnique > 0 ? totalUnique : (typeof status.noProxyCount === 'number' ? status.noProxyCount : 0)))
          : 0
        const extraFlags = proxied
          ? [
              !status.bypassLoopback ? t('statusLoopbackOff') : '',
              status.bypassLan ? t('statusLanDirect') : '',
            ].filter(Boolean).join(' · ')
          : ''
        const bypassExtras = proxied
          ? [
              status.bypassLoopback && customLoopback.length === 0 ? t('bypassFlagLoopback') : '',
              status.bypassLan && customLan.length === 0 ? t('bypassFlagLan') : '',
            ].filter(Boolean)
          : EMPTY_LIST
        const summaryParts = []
        if (!only && sysNoProxy.length > 0) {
          summaryParts.push(t('bypassListSummarySystem').replace('{sys}', String(sysNoProxy.length)))
        }
        if (!only && customNoProxy.length > 0) {
          summaryParts.push(t('bypassListSummaryCustom').replace('{custom}', String(customNoProxy.length)))
        }
        if (!only && customLoopback.length > 0) {
          summaryParts.push(t('bypassListSummaryLoopback').replace('{n}', String(customLoopback.length)))
        }
        if (!only && customLan.length > 0) {
          summaryParts.push(t('bypassListSummaryLan').replace('{n}', String(customLan.length)))
        }
        return {
          isOnlyPolicy: only,
          activeProxyHostsList: proxyHostsList,
          systemNoProxyList: sysNoProxy,
          customNoProxyList: customNoProxy,
          activeCustomLoopback: customLoopback,
          activeCustomLan: customLan,
          bypassGroupCount: groupCount,
          noProxyDisplayCount: displayCount,
          ruleCountLabel: only ? t('proxyHostsCountLabel') : t('bypassCountLabel'),
          extraTelemetryFlags: extraFlags,
          activeBypassExtras: bypassExtras,
          canExpandBypass: Boolean(proxied && (only ? proxyHostsList.length > 0 : totalUnique > 0)),
          bypassBadgeText: only
            ? `${displayCount} ${t('proxyHostsCountLabel')}`
            : (summaryParts.length > 0
                ? summaryParts.join(' · ')
                : `${displayCount} ${t('bypassCountLabel')}`),
        }
      }, [route.loading, status, draft.noProxy, draft.proxyHosts, t])

      return h('div', { className: asGroup ? 'dshp-row' : 'dshp-row dshp-row-legacy' },
        restartMessage && h('div', { className: 'dshp-restartBanner', role: 'status' },
          `⚠ ${restartMessage}`),

        // 1. Global proxy mode, live status strip, and manual proxy URL
        h('div', { className: 'dshp-block' },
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

          h('div', {
            className: 'dshp-statusStrip',
            title: `${t('statusTitle')}: ${routeSummary(t, status)}`,
          },
            h('div', { className: 'dshp-statusMain' },
              h('span', { className: 'dshp-dot', 'data-state': globalDotState }),
              h('span', { className: 'dshp-telemetryMain' }, telemetryPrimary),
              telemetryEndpoint && h('span', { className: `dshp-monoPill${telemetryEndpointMuted ? ' dshp-monoPillMuted' : ''}` }, telemetryEndpoint),
              !route.loading && status && status.route !== 'direct' && (canExpandBypass
                ? h('button', {
                  type: 'button',
                  className: 'dshp-bypassBtn',
                  'aria-expanded': bypassListOpen,
                  onClick: () => setBypassListOpen((before) => !before),
                },
                  h('span', null, `${noProxyDisplayCount} ${ruleCountLabel}`),
                  h(ChevronIcon, { size: 11, up: bypassListOpen }))
                : h('span', { className: 'dshp-statusMeta' }, `${noProxyDisplayCount} ${ruleCountLabel}`)),
              extraTelemetryFlags && h('span', { className: 'dshp-statusMeta' }, extraTelemetryFlags)),
            h('button', {
              type: 'button',
              className: 'dshp-pillBtn dshp-pillBtnGhost',
              disabled: route.refreshing,
              title: t('refresh'),
              onClick: () => void route.refresh(true),
            },
              h(RefreshIcon, { size: 12 }),
              t('refresh'))),

          bypassListOpen && canExpandBypass && h('div', { className: 'dshp-rangePanel' },
            h('div', { className: 'dshp-rangeHead' },
              h('span', { className: 'dshp-rangeTitleWrap' },
                h('span', { className: 'dshp-rangeTitle' }, isOnlyPolicy ? t('proxyHostsListTitle') : t('bypassListTitle')),
                h('span', { className: 'dshp-rangeBadge' }, bypassBadgeText)),
              h('button', {
                type: 'button',
                className: 'dshp-linkBtn',
                onClick: () => setBypassListOpen(false),
              }, t('bypassListHide'))),
            isOnlyPolicy && activeProxyHostsList.length > 0 && h('div', { className: 'dshp-rangeBlock' },
              bypassGroupCount > 1 && h('div', { className: 'dshp-ruleGroupLabel' }, t('proxyHostsLabel')),
              h('div', { className: 'dshp-chips' },
                activeProxyHostsList.map((rule) => h('span', { key: `only-${rule}`, className: 'dshp-ruleChip' }, rule)))),
            !isOnlyPolicy && systemNoProxyList.length > 0 && h('div', { className: 'dshp-rangeBlock' },
              bypassGroupCount > 1 && h('div', { className: 'dshp-ruleGroupLabel' }, t('bypassListSystem')),
              h('div', { className: 'dshp-chips' },
                systemNoProxyList.map((rule) => h('span', { key: `sys-${rule}`, className: 'dshp-ruleChip' }, rule)))),
            !isOnlyPolicy && customNoProxyList.length > 0 && h('div', { className: 'dshp-rangeBlock' },
              bypassGroupCount > 1 && h('div', { className: 'dshp-ruleGroupLabel' }, t('bypassListCustom')),
              h('div', { className: 'dshp-chips' },
                customNoProxyList.map((rule) => h('span', { key: `usr-${rule}`, className: 'dshp-ruleChip' }, rule)))),
            activeCustomLoopback.length > 0 && h('div', { className: 'dshp-rangeBlock' },
              (isOnlyPolicy || bypassGroupCount > 1) && h('div', { className: 'dshp-ruleGroupLabel' }, t('bypassListLoopback')),
              h('div', { className: 'dshp-chips' },
                activeCustomLoopback.map((rule) => h('span', { key: `lb-${rule}`, className: 'dshp-ruleChip' }, rule)))),
            activeCustomLan.length > 0 && h('div', { className: 'dshp-rangeBlock' },
              (isOnlyPolicy || bypassGroupCount > 1) && h('div', { className: 'dshp-ruleGroupLabel' }, t('bypassListLan')),
              h('div', { className: 'dshp-chips' },
                activeCustomLan.map((rule) => h('span', { key: `lan-${rule}`, className: 'dshp-ruleChip' }, rule)))),
            activeBypassExtras.length > 0 && h('div', { className: 'dshp-hint' },
              t('bypassListExtraNote').replace('{flags}', activeBypassExtras.join(' · ')))),

          draft.mode === 'manual' && h('div', { className: 'dshp-field' },
            h('span', { className: 'dshp-fieldLabel' }, t('proxy')),
            h('div', { className: 'dshp-inputRow' },
              h('input', {
                ref: manualInputRef,
                className: 'dshp-input',
                'data-invalid': error && draft.mode === 'manual' ? 'true' : undefined,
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

          (error || (!snapshot.writable && ready)) && h('div', { className: 'dshp-error', role: 'alert' },
            h('span', { className: 'dshp-dot', 'data-state': 'error' }),
            h('span', null, error || t('readOnly')))),

        // 2. Connectivity & exit-IP testing
        h('div', { className: 'dshp-block dshp-blockDiv' },
          h('div', { className: 'dshp-testBar' },
            h('div', { className: 'dshp-testBarLeft' },
              h('span', { className: 'dshp-subTitle' }, t('testSectionTitle')),
              h(TargetDropdown, {
                value: testTargetId,
                disabled: globalTesting || saving,
                t,
                onChange: handleTargetChange,
              })),
            h('div', { className: 'dshp-testBarRight' },
              h('button', {
                type: 'button',
                className: 'dshp-pillBtn dshp-pillBtnGhost dshp-exitToggle',
                'aria-expanded': exitSourcesOpen,
                onClick: () => setExitSourcesOpen((before) => !before),
              },
                t(!draft.detectExitIp
                  ? 'exitSourcesBtnOff'
                  : hasCustomExitProbes
                    ? 'exitSourcesBtnModified'
                    : 'exitSourcesBtn'),
                h(ChevronIcon, { size: 12, up: exitSourcesOpen })),
              h('button', {
                type: 'button',
                className: 'dshp-pillBtn',
                disabled: globalTesting || saving,
                onMouseDown: (e) => e.preventDefault(),
                onClick: () => void runProbe(''),
              },
                h(PulseIcon, { size: 12 }),
                globalTesting ? t('testing') : t('testConnection')))),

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

          exitSourcesOpen && renderExitSourcesEditor(),

          globalTestResult && h(TestResultCard, { t, res: globalTestResult, onDismiss: dismissGlobalTest })),

        // 3. Routing, bypass rules & advanced flags
        h('div', { className: 'dshp-block dshp-blockDiv' },
          h('div', { className: 'dshp-subHead' },
            h('span', { className: 'dshp-subTitle' }, t('routingSectionTitle')),
            h('button', {
              type: 'button',
              className: 'dshp-pillBtn dshp-pillBtnGhost dshp-rangeToggle',
              'aria-expanded': rangesOpen,
              onClick: () => setRangesOpen((before) => !before),
            },
              t(hasCustomRanges ? 'customizeRangesModified' : 'customizeRanges'),
              h(ChevronIcon, { size: 12, up: rangesOpen }))),

          draft.mode !== 'direct' && h('div', { className: 'dshp-optRow' },
            h('div', { className: 'dshp-seg dshp-segSm', role: 'group', 'aria-label': t('routingSectionTitle') },
              ['bypass', 'only'].map((policy) => h('button', {
                key: policy,
                type: 'button',
                className: 'dshp-segBtn',
                'data-active': draft.routingPolicy === policy ? 'true' : undefined,
                'aria-pressed': draft.routingPolicy === policy,
                disabled: !writable || saving,
                onClick: () => changeRoutingPolicy(policy),
              }, t(policy === 'only' ? 'routingPolicyOnly' : 'routingPolicyBypass'))))),

          draft.mode !== 'direct' && (draft.routingPolicy === 'only'
            ? field(
              t('proxyHostsLabel'),
              h('textarea', {
                className: 'dshp-textarea',
                rows: 3,
                value: draft.proxyHosts,
                placeholder: t('proxyHostsPlaceholder'),
                spellCheck: false,
                disabled: !writable || saving,
                onChange: (event) => {
                  setDraft((before) => ({ ...before, proxyHosts: event.target.value }))
                  setDirty(true)
                  setError('')
                },
                onBlur: commitProxyHosts,
              }),
              t('proxyHostsHint'),
            )
            : field(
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

          draft.mode !== 'direct' && draft.routingPolicy === 'only' && splitRules(draft.proxyHosts).length === 0 && h('div', {
            className: 'dshp-fieldSub',
          }, t('proxyHostsEmptyHint')),

          h('div', { className: 'dshp-optList' },
            h('div', { className: 'dshp-optGrid' },
              checkbox(draft.bypassLoopback, !writable || saving, (event) => {
                toggleFlag('bypassLoopback', event.target.checked)
              }, t('bypassLoopback'), t('bypassLoopbackTitle')),
              checkbox(draft.bypassLan, !writable || saving, (event) => {
                toggleFlag('bypassLan', event.target.checked)
              }, t('bypassLan'), t('bypassLanTitle')),
              (draft.mode !== 'direct' || activeOverrideCount > 0) && checkbox(draft.fallbackDirect, !writable || saving, (event) => {
                toggleFlag('fallbackDirect', event.target.checked)
              }, t('fallbackDirect'), t('fallbackDirectTitle')),
              draft.mode !== 'direct' && checkbox(
                draft.routingPolicy === 'only' ? false : draft.exportEnv,
                !writable || saving || draft.routingPolicy === 'only',
                (event) => {
                  toggleFlag('exportEnv', event.target.checked)
                },
                t('exportEnv'),
                draft.routingPolicy === 'only' ? t('exportEnvOnlyTitle') : t('exportEnvTitle'),
              ),
              checkbox(draft.agentTools, !writable || saving, (event) => {
                toggleFlag('agentTools', event.target.checked)
              }, t('agentTools'), t('agentToolsTitle'))),
            !draft.fallbackDirect && (draft.mode !== 'direct' || activeOverrideCount > 0) && h('div', {
              className: 'dshp-strictNote',
            }, t('fallbackStrictHint'))),

          rangesOpen && h('div', { className: 'dshp-rangePanel' },
            renderRangeEditor('loopback'),
            renderRangeEditor('lan'))),

        // 4. Per-provider overrides
        h('div', { className: 'dshp-section dshp-blockDiv' },
          h('div', { className: 'dshp-sectionHead' },
            h('div', { className: 'dshp-text' },
              h('div', { className: 'dshp-titleRow' },
                h('div', { className: 'dshp-title' }, t('providersTitle')),
                activeOverrideCount > 0 && h('span', { className: 'dshp-badge' },
                  `${activeOverrideCount} ${t('quickOverrides')}`)),
              h('div', { className: 'dshp-hint' }, t('providersHint'))),
            visibleProviders.length > 0 && h('span', { className: 'dshp-testBarRight' },
              Object.keys(provTestResults).length > 0 && h('button', {
                type: 'button',
                className: 'dshp-pillBtn dshp-pillBtnGhost',
                disabled: testingAll,
                onClick: clearAllProviderTests,
              }, t('testClearAll')),
              h('button', {
                type: 'button',
                className: 'dshp-pillBtn',
                disabled: testingAll || saving,
                onMouseDown: (e) => e.preventDefault(),
                onClick: () => void runProbeAll(visibleProviders),
              },
                h(PulseIcon, { size: 12 }),
                testingAll ? t('testing') : t('testAll')))),

          visibleProviders.length === 0
            ? h('div', { className: 'dshp-hint' }, t('providersEmpty'))
            : h('div', { className: 'dshp-provGroup' },
              visibleProviders.map((provider) => {
                const entry = provDrafts[provider.id] ?? { mode: 'inherit', proxy: '', testUrl: '' }
                const isOverridden = entry.mode !== 'inherit' || Boolean(entry.testUrl) || expandedProvs.has(provider.id)
                const activeMode = entry.mode === 'inherit'
                  ? (expandedProvs.has(provider.id) && draft.mode === 'direct' ? 'manual' : 'inherit')
                  : entry.mode
                const appliedProv = appliedProviders[provider.id]
                const probeTarget = probeTargets[provider.id] ?? null
                const probeHost = probeTarget?.url ? displayHost(probeTarget.url) : ''
                const probeSourceText = probeTarget?.source ? label(t, 'probeSource', probeTarget.source) : ''
                const testTooltip = probeHost
                  ? `${t('testShort')}: ${probeHost}${probeSourceText ? ` (${probeSourceText})` : ''}`
                  : t('testShort')
                const provDotState = !route.online
                  ? 'error'
                  : !isOverridden || entry.mode === 'inherit'
                    ? 'direct'
                    : !appliedProv
                      ? 'warn'
                      : appliedProv.fallbackActive
                        ? 'warn'
                        : appliedProv.reachable === false
                          ? 'error'
                          : appliedProv.code === 'applied' || appliedProv.code === 'direct'
                            ? 'active'
                            : appliedProv.code === 'system-unavailable'
                              ? 'direct'
                              : 'error'
                const baseRowStatus = entry.mode !== 'inherit'
                  ? (providerStatusSummary(t, appliedProv) || t('providerPendingUrl'))
                  : `${t('providerInherit')} · ${t(draft.mode)}`
                const targetHint = probeTarget?.source === 'custom' && probeHost
                  ? t('providerMetaCustomTarget').replace('{host}', probeHost)
                  : probeTarget?.source === 'fallback'
                    ? t('providerMetaFallbackTarget')
                    : ''
                const rowStatus = [baseRowStatus, targetHint].filter(Boolean).join(' · ')
                const autoTargetUrl = probeTarget?.autoUrl || (probeTarget?.source !== 'custom' ? probeTarget?.url : '')
                const autoTargetSource = probeTarget?.autoSource || (probeTarget?.source !== 'custom' ? probeTarget?.source : 'fallback')
                const autoTargetHost = autoTargetUrl ? displayHost(autoTargetUrl) : ''
                const testUrlHint = autoTargetHost && autoTargetSource !== 'fallback'
                  ? t('providerTestUrlAuto').replace('{host}', autoTargetHost)
                  : t('providerTestUrlFallback')
                const rowError = provErrors[provider.id] || ''
                const rowTest = provTestResults[provider.id] || null
                const isRowTesting = Boolean(provTesting[provider.id])
                const showId = provider.name !== provider.id
                return h('div', {
                  key: provider.id,
                  className: 'dshp-provRow',
                  'data-custom': isOverridden ? 'true' : undefined,
                  'data-manual': provider.active ? undefined : 'true',
                },
                  h('div', { className: 'dshp-provHead' },
                    h('div', { className: 'dshp-provInfo' },
                      h('div', { className: 'dshp-provTitleLine' },
                        h('span', { className: 'dshp-provName' }, provider.name),
                        showId && h('span', { className: 'dshp-provId' }, provider.id),
                        !provider.active && h('span', { className: 'dshp-provTag' }, t('providerManualTag'))),
                      rowStatus && h('div', { className: 'dshp-provMeta' },
                        h('span', { className: 'dshp-dot', 'data-state': provDotState }),
                        h('span', null, rowStatus))),
                    h('div', { className: 'dshp-provControls' },
                      h('button', {
                        type: 'button',
                        className: 'dshp-pillBtn dshp-pillBtnGhost',
                        title: testTooltip,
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
                              [provider.id]: { ...entry, mode: 'manual', proxy: nextUrl },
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
                      renderProxyChips((picked) => void commitProviderManual(provider.id, picked))),

                    field(
                      t('providerTestUrlLabel'),
                      h('input', {
                        className: 'dshp-input dshp-inputSm',
                        type: 'text',
                        value: entry.testUrl ?? '',
                        placeholder: t('providerTestUrlPlaceholder'),
                        spellCheck: false,
                        autoComplete: 'off',
                        disabled: !writable || saving,
                        onChange: (event) => {
                          const nextTest = event.target.value
                          setProvDrafts((before) => ({
                            ...before,
                            [provider.id]: { ...entry, testUrl: nextTest },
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
                          void commitProviderTestUrl(provider.id)
                        },
                        onBlur: () => void commitProviderTestUrl(provider.id),
                      }),
                      testUrlHint,
                    )),

                  rowTest && h(TestResultCard, {
                    t,
                    res: rowTest,
                    onDismiss: () => dismissProviderTest(provider.id),
                  }),

                  rowError && h('div', { className: 'dshp-error', role: 'alert' },
                    h('span', { className: 'dshp-dot', 'data-state': 'error' }),
                    h('span', null, rowError)))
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
                if (suggestions.length > 0 && !provSuggestOpen) openProvSuggestions()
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

        // 5. URL Route-Hit Diagnostics & Recent Outbound Request Log
        (() => {
          const logCount = diagOpen ? logEntries.length : (route.status?.requestLogCount ?? logEntries.length)
          const selectedScopeProv = diagScope
            ? (visibleProviders.find((p) => p.id === diagScope) ?? { id: diagScope, name: diagScope })
            : null
          const scopeLabel = selectedScopeProv ? selectedScopeProv.name : t('diagScopeGlobal')
          const toggleDiagScopeMenu = () => {
            if (diagScopeOpen) {
              setDiagScopeOpen(false)
              return
            }
            const rect = diagScopeBtnRef.current?.getBoundingClientRect()
            if (!rect) return
            const spaceBelow = window.innerHeight - rect.bottom
            const openUp = spaceBelow < 240 && rect.top > spaceBelow
            setDiagScopePos(openUp
              ? { right: Math.max(8, Math.round(window.innerWidth - rect.right)), bottom: Math.round(window.innerHeight - rect.top + 6) }
              : { right: Math.max(8, Math.round(window.innerWidth - rect.right)), top: Math.round(rect.bottom + 6) })
            setDiagScopeOpen(true)
          }

          return h('div', { className: 'dshp-section dshp-blockDiv' },
            h('div', { className: 'dshp-sectionHead' },
              h('div', { className: 'dshp-text' },
                h('div', { className: 'dshp-titleRow' },
                  h('div', { className: 'dshp-title' }, t('diagSectionTitle')),
                  logCount > 0 && h('span', { className: 'dshp-badge' },
                    t('diagCountBadge').replace('{n}', String(logCount)))),
                h('div', { className: 'dshp-hint' }, t('diagSectionHint'))),
              h('button', {
                type: 'button',
                className: 'dshp-pillBtn dshp-pillBtnGhost',
                'aria-expanded': diagOpen,
                onClick: () => setDiagOpen((before) => !before),
              },
                h('span', null, diagOpen ? t('diagToggleClose') : t('diagToggleOpen')),
                h(ChevronIcon, { size: 11, up: diagOpen }))),

            diagOpen && h('div', { className: 'dshp-diagPanel' },
              // Part A: URL Route Hit Check
              h('div', { className: 'dshp-diagBox' },
                h('div', { className: 'dshp-logHeadLeft' },
                  h('span', { className: 'dshp-subTitle' }, t('diagUrlTitle')),
                  h('span', { className: 'dshp-fieldSub' }, t('diagUrlHint'))),
                h('div', { className: 'dshp-diagRow' },
                  h('input', {
                    className: 'dshp-input dshp-inputSm',
                    type: 'text',
                    value: diagUrl,
                    placeholder: t('diagUrlPlaceholder'),
                    spellCheck: false,
                    autoComplete: 'off',
                    onChange: (event) => {
                      setDiagUrl(event.target.value)
                      if (!event.target.value.trim()) setDiagResult(null)
                    },
                    onKeyDown: (event) => {
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      void runUrlDiagnosis()
                    },
                  }),
                  visibleProviders.length > 0 && h('div', { className: 'dshp-dd' },
                    h('button', {
                      ref: diagScopeBtnRef,
                      type: 'button',
                      className: 'dshp-ddTrigger',
                      'aria-haspopup': 'listbox',
                      'aria-expanded': diagScopeOpen,
                      onMouseDown: (e) => e.preventDefault(),
                      onClick: toggleDiagScopeMenu,
                    },
                      h('span', null, scopeLabel),
                      h(ChevronIcon, { size: 11, up: diagScopeOpen })),
                    diagScopeOpen && diagScopePos && h('div', {
                      ref: diagScopeMenuRef,
                      className: 'dshp-ddMenu dshp-ddMenuScroll',
                      role: 'listbox',
                      style: {
                        right: `${diagScopePos.right}px`,
                        ...(diagScopePos.top !== undefined ? { top: `${diagScopePos.top}px` } : { bottom: `${diagScopePos.bottom}px` }),
                      },
                    },
                      [{ id: '', name: t('diagScopeGlobal'), sub: '' }, ...visibleProviders.map((p) => ({
                        id: p.id,
                        name: p.name || p.id,
                        sub: p.name && p.name !== p.id ? p.id : '',
                      }))].map((opt) => {
                        const active = opt.id === diagScope
                        return h('button', {
                          key: `scope-${opt.id || 'global'}`,
                          type: 'button',
                          role: 'option',
                          'aria-selected': active,
                          className: 'dshp-ddItem',
                          'data-active': active ? 'true' : undefined,
                          onMouseDown: (e) => e.preventDefault(),
                          onClick: () => {
                            setDiagScopeOpen(false)
                            setDiagScope(opt.id)
                            dismissDiagResult()
                          },
                        },
                          h('span', { className: 'dshp-ddItemMain' },
                            h('span', { className: 'dshp-ddItemTitle' }, opt.name),
                            opt.sub && h('span', { className: 'dshp-ddHost' }, opt.sub)),
                          h('span', { className: 'dshp-ddCheck', 'aria-hidden': true },
                            active && h(CheckIcon, { size: 13 })))
                      }))),
                  h('button', {
                    type: 'button',
                    className: 'dshp-btn',
                    disabled: diagLoading || !diagUrl.trim(),
                    onClick: () => void runUrlDiagnosis(),
                  }, diagLoading ? t('diagTesting') : t('diagRunBtn'))),

                diagResult && h(TestResultCard, {
                  t,
                  res: diagResult,
                  onDismiss: dismissDiagResult,
                })),

              // Part B: Recent Outbound Request Log
              h('div', { className: 'dshp-diagBox' },
                h('div', { className: 'dshp-logHead' },
                  h('div', { className: 'dshp-logHeadLeft' },
                    h('span', { className: 'dshp-subTitle' }, t('logTitle')),
                    h('span', { className: 'dshp-fieldSub' }, t('logPrivacyHint'))),
                  h('div', { className: 'dshp-logControls' },
                    h('div', { className: 'dshp-seg dshp-segSm', role: 'group', 'aria-label': t('logTitle') },
                      LOG_FILTERS.map((flt) => h('button', {
                        key: flt,
                        type: 'button',
                        className: 'dshp-segBtn',
                        'data-active': logFilter === flt ? 'true' : undefined,
                        'aria-pressed': logFilter === flt,
                        onClick: () => setLogFilter(flt),
                      }, t(`logFilter_${flt}`)))),
                    h('button', {
                      type: 'button',
                      className: 'dshp-pillBtn dshp-pillBtnGhost',
                      disabled: logLoading,
                      onClick: () => void fetchRequestLogs(false),
                    },
                      h(RefreshIcon, { size: 11 }),
                      t('refresh')),
                    logEntries.length > 0 && h('button', {
                      type: 'button',
                      className: 'dshp-pillBtn dshp-pillBtnGhost',
                      disabled: logLoading,
                      onClick: () => void clearRequestLogs(),
                    }, t('logClearBtn')))),

                h(RequestLogList, { t, entries: logEntries, filter: logFilter }))))
        })())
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
      const menuTestSeqRef = React.useRef(0)
      const quickAbortRef = React.useRef(null)
      const button = React.useRef(null)
      const popup = React.useRef(null)

      const abortQuickProbe = React.useCallback(() => {
        if (quickAbortRef.current) {
          quickAbortRef.current.abort()
          quickAbortRef.current = null
        }
      }, [])

      const dismissMenuTest = React.useCallback(() => {
        menuTestSeqRef.current += 1
        abortQuickProbe()
        setMenuTestResult(null)
      }, [abortQuickProbe])

      React.useEffect(() => () => { abortQuickProbe() }, [abortQuickProbe])

      React.useEffect(() => {
        if (!open) abortQuickProbe()
      }, [open, abortQuickProbe])

      const ready = snapshot.status === 'ready'
      const value = snapshot.value ?? {}
      const mode = ready && MODES.includes(value.mode) ? value.mode : 'direct'
      const overrideCount = ready
        ? Object.values(readProviders(value.providers)).filter((e) => e.mode !== 'inherit').length
        : 0
      const quickPollMs = open
        ? STATUS_POLL_ACTIVE_MS
        : (mode === 'direct' && overrideCount === 0 ? STATUS_POLL_DIRECT_MS : STATUS_POLL_IDLE_MS)
      const route = useRouteStatus(snapshot.revision, quickPollMs)
      const restartMessage = getRestartMessage(t, route.status)
      const dotState = ready ? quickDotState(mode, route.status, restartMessage, route.online) : 'direct'
      const menuStatus = ready ? quickMenuStatus(t, mode, route.status, route.online) : { text: t('loading'), isError: false }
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
          if (handleMenuKeyNav(event, popup.current)) return
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation?.()
          setOpen(false)
          button.current?.focus?.()
        }
        const close = () => setOpen(false)
        const onScroll = (event) => {
          if (popup.current?.contains(event.target)) return
          setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', close)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', close)
          window.removeEventListener('scroll', onScroll, true)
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

      const writable = ready && snapshot.writable

      const show = () => {
        const rect = button.current?.getBoundingClientRect()
        if (!rect) return
        setError('')
        const next = !open
        if (next) {
          const menuW = 296
          const clampedLeft = Math.max(8, Math.min(Math.round(rect.left), Math.max(8, window.innerWidth - menuW - 8)))
          const clampedBottom = Math.max(8, Math.min(Math.round(window.innerHeight - rect.top + 8), Math.max(8, window.innerHeight - 160)))
          setAnchor({ left: clampedLeft, bottom: clampedBottom })
          dismissMenuTest()
          void route.refresh(true)
        } else {
          abortQuickProbe()
        }
        setOpen(next)
      }

      const select = async (next) => {
        setOpen(false)
        if (!writable || saving || next === mode) return
        if (next === 'manual' && !proxyValid(value.proxy)) {
          setError(t('manualMissing'))
          return
        }
        setSaving(true)
        setError('')
        dismissMenuTest()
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
        const seq = menuTestSeqRef.current + 1
        menuTestSeqRef.current = seq
        const wantExit = value.detectExitIp !== false
        setMenuTesting(true)
        const url = new URL(TEST_PATH, document.baseURI)
        abortQuickProbe()
        const quickAbort = new AbortController()
        quickAbortRef.current = quickAbort
        const speculativeAbort = wantExit ? new AbortController() : null
        const fetchQuickExit = (explicitVia = '', parentAbort = quickAbort) => {
          const reqAbort = new AbortController()
          const timer = window.setTimeout(() => reqAbort.abort(), 10_000)
          const onParentAbort = () => reqAbort.abort()
          const onQuickAbort = () => reqAbort.abort()
          if (parentAbort?.signal.aborted || quickAbort.signal.aborted) reqAbort.abort()
          else {
            if (parentAbort && parentAbort !== quickAbort) {
              parentAbort.signal.addEventListener('abort', onParentAbort, { once: true })
            }
            quickAbort.signal.addEventListener('abort', onQuickAbort, { once: true })
          }
          return fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode: 'exit-ip',
              ...(explicitVia ? { via: explicitVia, force: true } : {}),
            }),
            signal: reqAbort.signal,
          })
            .then((r) => r.json().catch(() => null))
            .catch(() => null)
            .finally(() => {
              window.clearTimeout(timer)
              if (parentAbort && parentAbort !== quickAbort) {
                parentAbort.signal.removeEventListener('abort', onParentAbort)
              }
              quickAbort.signal.removeEventListener('abort', onQuickAbort)
            })
        }
        const exitPromise = wantExit ? fetchQuickExit('', speculativeAbort) : null

        const connAbort = new AbortController()
        const connTimer = window.setTimeout(() => connAbort.abort(), 12_000)
        const onConnParentAbort = () => connAbort.abort()
        quickAbort.signal.addEventListener('abort', onConnParentAbort, { once: true })

        try {
          const response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(wantExit ? { includeExit: false } : {}),
            signal: connAbort.signal,
          })
          const result = await response.json().catch(() => null)
          const resolved = result && typeof result === 'object'
            ? result
            : { ok: false, code: 'http-error', status: response.status, error: `HTTP ${response.status}` }
          const attachExitLater = Boolean(wantExit && resolved.ok)
          if (menuTestSeqRef.current === seq) {
            setMenuTestResult(attachExitLater ? { ...resolved, exitLoading: true } : resolved)
          }
          void routeStore.refresh(true, true)
          if (!attachExitLater) {
            speculativeAbort?.abort()
          } else if (exitPromise) {
            const finalExitPromise = resolved.fallbackActive
              ? (speculativeAbort?.abort(), fetchQuickExit('direct', quickAbort))
              : exitPromise
            void finalExitPromise.then((exitRes) => {
              if (menuTestSeqRef.current !== seq) return
              if (resolved.route !== 'direct' && exitRes?.route === 'direct' && !exitRes?.skipped) {
                void fetchQuickExit('proxy', quickAbort).then((retryRes) => {
                  if (menuTestSeqRef.current !== seq) return
                  setMenuTestResult((current) => {
                    if (!current) return current
                    if (retryRes?.ok) {
                      return {
                        ...current,
                        exitLoading: false,
                        exitError: null,
                        exit: {
                          ip: retryRes.ip ?? null,
                          country: retryRes.country ?? null,
                          region: retryRes.region ?? null,
                          city: retryRes.city ?? null,
                          org: retryRes.org ?? null,
                          colo: retryRes.colo ?? null,
                          source: retryRes.source ?? null,
                        },
                      }
                    }
                    return {
                      ...current,
                      exitLoading: false,
                      exitError: { code: retryRes?.code ?? 'timeout', error: retryRes?.error ?? '' },
                    }
                  })
                })
                return
              }
              setMenuTestResult((current) => {
                if (!current) return current
                if (exitRes?.skipped) {
                  return { ...current, exitLoading: false, exitError: null }
                }
                if (exitRes?.ok) {
                  return {
                    ...current,
                    exitLoading: false,
                    exitError: null,
                    exit: {
                      ip: exitRes.ip ?? null,
                      country: exitRes.country ?? null,
                      region: exitRes.region ?? null,
                      city: exitRes.city ?? null,
                      org: exitRes.org ?? null,
                      colo: exitRes.colo ?? null,
                      source: exitRes.source ?? null,
                    },
                  }
                }
                return {
                  ...current,
                  exitLoading: false,
                  exitError: {
                    code: exitRes?.code ?? 'timeout',
                    error: exitRes?.error ?? '',
                  },
                }
              })
            })
          }
        } catch {
          speculativeAbort?.abort()
          if (menuTestSeqRef.current === seq) {
            setMenuTestResult({ ok: false, code: 'network-error', error: t('statusUnavailable') })
          }
        } finally {
          window.clearTimeout(connTimer)
          quickAbort.signal.removeEventListener('abort', onConnParentAbort)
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
              className: `dshp-menuStatus${menuStatus.isError ? ' dshp-menuStatusErr' : (menuStatus.isWarn ? ' dshp-menuStatusWarn' : '')}`,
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
            disabled: !writable || saving,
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
            disabled: route.refreshing,
            onClick: () => {
              dismissMenuTest()
              void route.refresh(true)
            },
          },
            h('span', { className: 'dshp-menuItemLeft' },
              h('span', { className: 'dshp-menuIcon' }, h(RefreshIcon, { size: 14 })),
              h('span', null, t('menuRefreshSystem')))),
          menuTestResult && h(TestResultCard, {
            t,
            res: menuTestResult,
            compact: true,
            onDismiss: dismissMenuTest,
          })),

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

      // Floating fallback card for `/proxy` when DSH's Chat view suppresses or folds
      // command cards (empty new conversation where `chatViewDefinition.isActive`
      // excludes `command` nodes, or mid-turn streaming where commands fold into the
      // active turn's process group).
      let toastEl = null
      let toastTimer = null
      let toastHovered = false
      let toastEscHandler = null
      let toastSeq = 0
      let pluginDisposed = false

      const clearToastTimer = () => {
        if (toastTimer !== null) {
          window.clearTimeout(toastTimer)
          toastTimer = null
        }
      }

      const dismissCommandToast = () => {
        toastSeq += 1
        clearToastTimer()
        if (toastEscHandler) {
          window.removeEventListener('keydown', toastEscHandler, true)
          toastEscHandler = null
        }
        if (toastEl) {
          toastEl.remove()
          toastEl = null
        }
        toastHovered = false
      }

      const scheduleToastDismiss = (delayMs = 8000) => {
        clearToastTimer()
        if (toastHovered || !delayMs || delayMs <= 0) return
        toastTimer = window.setTimeout(() => {
          dismissCommandToast()
        }, delayMs)
      }

      const makeSvgIcon = (kind) => {
        const NS_SVG = 'http://www.w3.org/2000/svg'
        const svg = document.createElementNS(NS_SVG, 'svg')
        svg.setAttribute('width', '13')
        svg.setAttribute('height', '13')
        svg.setAttribute('viewBox', '0 0 16 16')
        svg.setAttribute('fill', 'none')
        svg.setAttribute('aria-hidden', 'true')
        const path = document.createElementNS(NS_SVG, 'path')
        path.setAttribute('stroke', 'currentColor')
        path.setAttribute('stroke-width', '1.8')
        path.setAttribute('stroke-linecap', 'round')
        path.setAttribute('stroke-linejoin', 'round')
        if (kind === 'check') path.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 5')
        else if (kind === 'error') path.setAttribute('d', 'M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5')
        else if (kind === 'warn') path.setAttribute('d', 'M8 4.5V8.5M8 11.3H8.01')
        else path.setAttribute('d', 'M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5')
        svg.appendChild(path)
        return svg
      }

      const mountToastShell = ({
        title,
        state = 'active',
        loading = false,
        badgeText = '',
        badgeState = '',
        wide = false,
        sticky = false,
        delayMs = 8000,
        bodyNodes = [],
      }) => {
        if (pluginDisposed || typeof document === 'undefined' || !document.body) return
        dismissCommandToast()

        const el = document.createElement('div')
        el.className = `dshp-cmdToast${state === 'error' ? ' dshp-cmdToastErr' : ''}`
        if (wide) el.setAttribute('data-wide', 'true')
        el.setAttribute('role', state === 'error' ? 'alert' : 'status')

        const head = document.createElement('div')
        head.className = 'dshp-cmdToastHead'

        const left = document.createElement('div')
        left.className = 'dshp-cmdToastLeft'

        const iconWrap = document.createElement('span')
        iconWrap.className = 'dshp-ctIcon'
        iconWrap.setAttribute('data-state', loading ? 'warn' : state)
        if (loading) {
          const spinner = document.createElement('span')
          spinner.className = 'dshp-ctSpinner'
          iconWrap.appendChild(spinner)
        } else {
          iconWrap.appendChild(makeSvgIcon(state === 'error' ? 'error' : (state === 'warn' ? 'warn' : 'check')))
        }
        left.appendChild(iconWrap)

        const titleEl = document.createElement('span')
        titleEl.className = 'dshp-ctTitle'
        titleEl.textContent = title || '/proxy'
        left.appendChild(titleEl)

        const right = document.createElement('div')
        right.className = 'dshp-cmdToastRight'

        if (badgeText) {
          const badge = document.createElement('span')
          badge.className = 'dshp-badge'
          if (badgeState) badge.setAttribute('data-state', badgeState)
          badge.textContent = badgeText
          right.appendChild(badge)
        }

        const closeBtn = document.createElement('button')
        closeBtn.type = 'button'
        closeBtn.className = 'dshp-cmdToastClose'
        closeBtn.setAttribute('aria-label', t('cmdToastClose'))
        closeBtn.title = t('cmdToastClose')
        closeBtn.appendChild(makeSvgIcon('close'))
        closeBtn.addEventListener('click', dismissCommandToast)
        right.appendChild(closeBtn)

        head.appendChild(left)
        head.appendChild(right)
        el.appendChild(head)

        for (const node of bodyNodes) {
          if (node) el.appendChild(node)
        }

        const autoDismiss = !loading && !sticky && delayMs > 0
        let barEl = null
        if (autoDismiss) {
          const barWrap = document.createElement('div')
          barWrap.className = 'dshp-ctBarWrap'
          const bar = document.createElement('div')
          bar.className = 'dshp-ctBar'
          bar.style.animationDuration = `${delayMs}ms`
          barWrap.appendChild(bar)
          el.appendChild(barWrap)
          barEl = bar
        }

        el.addEventListener('mouseenter', () => {
          toastHovered = true
          clearToastTimer()
        })
        el.addEventListener('mouseleave', () => {
          toastHovered = false
          if (autoDismiss) {
            if (barEl) {
              barEl.style.animation = 'none'
              const targetBar = barEl
              window.requestAnimationFrame(() => {
                if (toastEl !== el) return
                targetBar.style.animation = ''
                targetBar.style.animationDuration = `${delayMs}ms`
              })
            }
            scheduleToastDismiss(delayMs)
          }
        })

        toastEscHandler = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation?.()
          dismissCommandToast()
        }
        window.addEventListener('keydown', toastEscHandler, true)
        document.body.appendChild(el)
        toastEl = el
        if (autoDismiss) scheduleToastDismiss(delayMs)
      }

      const makeKvRow = (key, value, { mono = false, sub = '' } = {}) => {
        const row = document.createElement('div')
        row.className = 'dshp-ctKv'
        const k = document.createElement('span')
        k.className = 'dshp-ctKey'
        k.textContent = key
        const v = document.createElement('span')
        v.className = `dshp-ctVal${mono ? ' dshp-ctMono' : ''}`
        v.textContent = value
        if (sub) {
          const s = document.createElement('span')
          s.className = 'dshp-ctMuted'
          s.textContent = ` · ${sub}`
          v.appendChild(s)
        }
        row.appendChild(k)
        row.appendChild(v)
        return row
      }

      const makeChip = (text, on = false) => {
        const chip = document.createElement('span')
        chip.className = 'dshp-ctChip'
        if (on) chip.setAttribute('data-on', 'true')
        chip.textContent = text
        return chip
      }

      const showCommandToast = (result, _reason, options = {}) => {
        const isError = result?.kind === 'error'
        const rawText = String(result?.text ?? '').trim()
        const lines = rawText ? rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []
        const firstLine = lines[0] || (isError ? t('cmdToastErr') : t('cmdToastOk'))
        const restLines = lines.slice(1)

        const kvRows = []
        const plainLines = []
        for (const line of restLines) {
          const m = line.match(/^([^:：]{1,18})[:：]\s*(.+)$/)
          if (m) kvRows.push([m[1].trim(), m[2].trim()])
          else plainLines.push(line)
        }

        const nodes = []
        const summary = document.createElement('div')
        summary.className = isError ? 'dshp-ctErrText' : 'dshp-cmdToastSummary'
        summary.textContent = firstLine
        nodes.push(summary)

        if (kvRows.length > 0) {
          const grid = document.createElement('div')
          grid.className = 'dshp-ctGrid'
          for (const [k, v] of kvRows) {
            const isMono = /https?:\/\/|socks5:\/\/|\d+\.\d+\.\d+\.\d+|^\d+\s*ms\b/i.test(v)
            grid.appendChild(makeKvRow(k, v, { mono: isMono }))
          }
          nodes.push(grid)
        }

        if (plainLines.length > 0) {
          const list = document.createElement('div')
          list.className = 'dshp-ctGrid'
          for (const line of plainLines) {
            const p = document.createElement('div')
            p.className = 'dshp-ctSub'
            p.textContent = line
            list.appendChild(p)
          }
          nodes.push(list)
        }

        const hasDetails = kvRows.length > 0 || plainLines.length > 0
        const inferredTitle = /^URL 路由诊断/.test(firstLine)
          ? t('diagUrlTitle')
          : /^出站网络代理命令用法/.test(firstLine)
            ? '/proxy help'
            : /^代理不可达自动回退/.test(firstLine)
              ? t('fallbackDirect')
              : t('cmdToastTitleStatus')
        mountToastShell({
          title: options?.title || (isError ? t('cmdToastErr') : inferredTitle),
          state: isError ? 'error' : 'active',
          loading: Boolean(options?.loading),
          sticky: hasDetails,
          delayMs: options?.delayMs || 6000,
          bodyNodes: nodes,
        })
      }

      const detectCommandFeedbackReason = (sessionId) => {
        try {
          const sessions = ctx.get?.('sessions')
          const binding = sessions?.binding?.(sessionId)
          const snap = binding?.session?.getSnapshot?.()
          if (snap?.running === true) return 'streaming'
        } catch {}
        try {
          const uiConv = ctx.get?.('uiConversation')
          const convBinding = uiConv?.binding?.(sessionId) ?? uiConv?.for?.(sessionId)
          const convSnap = convBinding?.snapshot?.getSnapshot?.()
          const targets = convSnap?.activeTargets
          if (targets && typeof targets.has === 'function') {
            if (!targets.has('chat')) return 'empty'
            return null
          }
        } catch {}
        try {
          if (typeof document !== 'undefined' && !document.querySelector('[data-conversation-scroll]')) {
            return 'empty'
          }
        } catch {}
        return null
      }

      const parseHostTestOutput = (rawText, isError) => {
        const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        const head = lines[0] || ''
        const ok = !isError && /^连通性测试成功/.test(head)
        const msMatch = head.match(/(\d+)\s*ms/)
        const statusMatch = head.match(/HTTP\s+(\d{3})/)
        const routeMatch = head.match(/(?:http\(s\)|socks5|http|https)\s*→\s*([^\s·]+)/i)
        const exitMatch = head.match(/出口[:：]\s*(.+?)(?:\s*\(([^)]+)\))?(?:\s*\[([^\]]+)\])?$/)
        let targetUrl = ''
        let errMsg = ''
        let providerId = ''
        for (const l of lines.slice(1)) {
          const tm = l.match(/^(?:目标地址|目标|探测目标|URL)[:：]\s*([^\s(]+)/i)
          if (tm) targetUrl = tm[1].trim()
          const pm = l.match(/供应商[:：]\s*([^,，)]+)/)
          if (pm) providerId = pm[1].trim()
          const em = l.match(/^(?:错误|原因)[:：]\s*(.+)$/i)
          if (em) errMsg = em[1].trim()
        }
        if (!ok && !errMsg) {
          const parts = head.split('·').map((s) => s.trim())
          errMsg = parts[parts.length - 1] || head
        }
        const exit = exitMatch
          ? {
              country: exitMatch[1]?.trim() || '',
              ip: exitMatch[2]?.trim() || '',
              org: exitMatch[3]?.trim() || '',
            }
          : null
        const fallbackActive = head.includes('已自动回退')
        const bypassed = head.includes('命中绕过规则')
        return {
          ok,
          provider: providerId,
          latencyMs: msMatch ? Number(msMatch[1]) : undefined,
          status: statusMatch ? Number(statusMatch[1]) : undefined,
          route: routeMatch ? (head.match(/(socks5|http\(s\)|https?)\s*→/i)?.[1] || 'http') : 'direct',
          endpoint: routeMatch ? routeMatch[1] : '',
          fallbackActive,
          bypassed,
          exit,
          url: targetUrl,
          error: errMsg,
        }
      }

      const renderCommandOutputHud = (result, reason = null, expectedSeq = null) => {
        if (pluginDisposed || !result || typeof result !== 'object') return
        if (expectedSeq !== null && toastSeq !== expectedSeq) return
        const rawText = String(result.text ?? '').trim()
        const statusRefreshPromise = routeStore.refresh(false, true)

        // Route structured outputs into matching glassmorphism HUD cards.
        if (result.kind !== 'error' && /^模式[:：]/.test(rawText) && !rawText.includes('URL 路由诊断')) {
          const cached = routeStore.getSnapshot()?.status
          if (cached) showStatusHud(cached)
          const seqAfterCached = toastSeq
          void statusRefreshPromise
            .then((st) => {
              if (!pluginDisposed && st && toastSeq === seqAfterCached) showStatusHud(st)
            })
            .catch(() => {})
          return
        }
        if (/^连通性测试(?:成功|失败)/.test(rawText)) {
          showTestHud(parseHostTestOutput(rawText, result.kind === 'error'))
          return
        }
        if (result.kind !== 'error' && (/^最近出站请求日志/.test(rawText) || /^最近\s*\d+\s*条出站/.test(rawText) || /^暂无出站/.test(rawText))) {
          const seqBefore = toastSeq
          const url = new URL(DIAGNOSE_PATH, document.baseURI)
          fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'logs', limit: 15 }),
            signal: AbortSignal.timeout(8000),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (!pluginDisposed && toastSeq === seqBefore) {
                showLogHud(Array.isArray(data?.entries) ? data.entries : [])
              }
            })
            .catch(() => {
              if (!pluginDisposed && toastSeq === seqBefore) {
                showCommandToast(result, reason, { title: t('cmdToastTitleLog') })
              }
            })
          return
        }
        if (result.kind !== 'error' && /^已(?:切换|开启|关闭|清空|更新|设置)/.test(rawText)) {
          const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
          showSwitchHud(lines[0], lines[1] || '', 'active')
          return
        }
        showCommandToast(result, reason)
      }

      const handleProxyCommandResult = (sessionId, result) => {
        if (!result || typeof result !== 'object') return
        const reason = detectCommandFeedbackReason(sessionId)
        const shouldShow = reason !== null || result.kind === 'error'
        void routeStore.refresh(false, true)
        if (!shouldShow) return
        renderCommandOutputHud(result, reason)
      }

      ctx.effect(() => {
        const disposeListener = ctx.on('command/executed', (sessionId, name, result) => {
          if (name !== 'proxy') return
          handleProxyCommandResult(sessionId, result)
        })
        return () => {
          pluginDisposed = true
          disposeListener?.()
          dismissCommandToast()
        }
      }, 'dsh-proxy: /proxy fallback toast')

      const showStatusHud = (st) => {
        if (!st || typeof st !== 'object') {
          mountToastShell({ title: t('cmdToastTitleStatus'), state: 'error', delayMs: 6000, bodyNodes: [] })
          return
        }
        const isProxy = Boolean(st.route && st.route !== 'direct')
        const isDirectError = !isProxy
          && st.mode !== 'direct'
          && st.code
          && st.code !== 'direct'
          && st.code !== 'applied'
          && !(st.mode === 'system' && st.code === 'system-unavailable')
        let state = 'active'
        let badgeText = t('direct')
        let badgeState = ''
        if (st.fallbackActive) {
          state = 'warn'
          badgeText = t('cmdToastStatusFallback')
          badgeState = 'warn'
        } else if (isProxy) {
          if (st.proxyReachable === false || st.proxyDegraded) {
            state = 'error'
            badgeText = st.proxyReachable === false
              ? t('cmdToastStatusOffline')
              : (label(t, 'test', st.proxyDegraded.code) || t('cmdToastStatusOffline'))
            badgeState = 'error'
          } else {
            state = 'active'
            badgeText = t('cmdToastStatusOnline')
            badgeState = 'active'
          }
        } else if (isDirectError) {
          state = 'error'
          badgeText = label(t, 'code', st.code)
          badgeState = 'error'
        }

        const modeLabel = t(st.mode) || String(st.mode || 'direct')
        const translatedSource = st.source && st.source !== 'none' ? label(t, 'source', st.source) : ''
        const modeVal = st.mode === 'system' && translatedSource ? `${modeLabel} (${translatedSource})` : modeLabel
        let routeVal = t('direct')
        if (st.fallbackActive) {
          routeVal = displayEndpoint(st.configuredEndpoint) || t('direct')
        } else if (isProxy) {
          const ep = displayEndpoint(st.httpEndpoint || st.httpsEndpoint) || '—'
          routeVal = `${st.route.toUpperCase()} → ${ep}`
        }

        const grid = document.createElement('div')
        grid.className = 'dshp-ctGrid'
        grid.appendChild(makeKvRow(t('cmdToastStatusMode'), modeVal))
        grid.appendChild(makeKvRow(t('cmdToastStatusRoute'), routeVal, { mono: isProxy || st.fallbackActive }))

        const sys = st.detectedSystemProxy || st.systemProxy
        const sysRaw = sys?.endpoint || sys?.http || sys?.https || sys?.all || ''
        if (sys && sysRaw && sysRaw !== (st.httpEndpoint || st.httpsEndpoint)) {
          const sysEp = displayEndpoint(sysRaw)
          const sysSub = sys.source && sys.source !== 'none' ? label(t, 'source', sys.source) : ''
          grid.appendChild(makeKvRow(t('cmdToastStatusSysProxy'), sysEp, { mono: true, sub: sysSub }))
        }

        const providers = st.providers && typeof st.providers === 'object' ? Object.entries(st.providers) : []
        if (providers.length > 0) {
          const pText = providers
            .map(([id, p]) => {
              const ep = p?.configuredEndpoint || p?.endpoint || p?.proxy || ''
              if (p?.fallbackActive) return `${id}: ${t('statusBadgeFallback')}`
              if (p?.mode === 'manual' && ep) return `${id}: ${shortProxyLabel(ep)}`
              return `${id}: ${t(p?.mode) || p?.mode || 'inherit'}`
            })
            .join(' · ')
          grid.appendChild(makeKvRow(`${t('cmdToastStatusProviders')} (${providers.length})`, pText))
        }

        const envOn = Boolean(st.exportedEnv ?? st.exportEnv)
        const isOnly = st.routingPolicy === 'only'
        const ruleCount = isOnly
          ? (typeof st.proxyHostsCount === 'number' ? st.proxyHostsCount : (Array.isArray(st.proxyHosts) ? st.proxyHosts.length : null))
          : (typeof st.noProxyCount === 'number' ? st.noProxyCount : (Array.isArray(st.effectiveBypass) ? st.effectiveBypass.length : null))
        const chips = document.createElement('div')
        chips.className = 'dshp-ctChips'
        chips.appendChild(makeChip(`${t('fallbackDirect')} ${st.fallbackDirect !== false ? t('cmdToastStatusOn') : t('cmdToastStatusOff')}`, st.fallbackDirect !== false))
        chips.appendChild(makeChip(`${t('cmdToastStatusEnv')} ${envOn ? t('cmdToastStatusOn') : t('cmdToastStatusOff')}`, envOn))
        if (ruleCount !== null) {
          chips.appendChild(makeChip(
            t(isOnly ? 'cmdToastProxyHostsCount' : 'cmdToastBypassCount').replace('{n}', String(ruleCount)),
            isOnly && ruleCount > 0,
          ))
        }

        mountToastShell({
          title: t('cmdToastTitleStatus'),
          state,
          badgeText,
          badgeState,
          sticky: true,
          bodyNodes: [grid, chips],
        })
      }

      const showTestHud = (res) => {
        if (!res || typeof res !== 'object') {
          mountToastShell({ title: t('cmdToastTitleTest'), state: 'error', delayMs: 7000, bodyNodes: [] })
          return
        }
        const ok = Boolean(res.ok)
        const isProxy = Boolean(res.route && res.route !== 'direct')
        const isFallback = Boolean(res.fallbackActive)
        const routeVal = isProxy
          ? `${String(res.route).toUpperCase()} → ${displayEndpoint(res.endpoint) || '—'}`
          : (isFallback ? t('testFallbackDirect') : (res.bypassed ? t('testBypassed') : t('direct')))

        const badgeParts = []
        if (typeof res.latencyMs === 'number') badgeParts.push(`${Math.round(res.latencyMs)} ms`)
        if (res.status) badgeParts.push(`HTTP ${res.status}`)
        const badgeText = badgeParts.join(' · ') || (ok ? t('cmdToastTestOk') : t('cmdToastTestFail'))

        const nodes = []
        if (!ok) {
          const errEl = document.createElement('div')
          errEl.className = 'dshp-ctErrText'
          const reason = probeErrorLabel(t, res)
          errEl.textContent = res.code === 'network-error' && res.error && res.error !== reason
            ? `${reason} · ${res.error}`
            : reason
          nodes.push(errEl)
        }

        const grid = document.createElement('div')
        grid.className = 'dshp-ctGrid'
        if (res.provider) {
          const avail = routeStore.getSnapshot()?.status?.availableProviders ?? []
          const matched = avail.find((p) => p?.id === res.provider)
          const provLabel = matched?.name && matched.name !== res.provider ? `${matched.name} (${res.provider})` : res.provider
          grid.appendChild(makeKvRow(t('cmdToastFieldProvider'), provLabel))
        }
        grid.appendChild(makeKvRow(t('cmdToastStatusRoute'), routeVal, { mono: isProxy }))

        if (ok && res.exit) {
          const geoParts = []
          if (res.exit.country) geoParts.push(res.exit.country)
          if (res.exit.city) geoParts.push(res.exit.city)
          else if (res.exit.colo) geoParts.push(`CF ${res.exit.colo}`)
          const loc = geoParts.join(' · ') || res.exit.ip || '—'
          grid.appendChild(makeKvRow(t('cmdToastFieldExit'), loc, { sub: geoParts.length && res.exit.ip ? res.exit.ip : '' }))
          if (res.exit.org) {
            grid.appendChild(makeKvRow(t('cmdToastFieldAsn'), String(res.exit.org)))
          }
        } else if (ok && res.exitError) {
          grid.appendChild(makeKvRow(t('cmdToastFieldExit'), t('testExitFailed')))
        }
        const probeUrl = res.url || res.targetUrl || ''
        if (probeUrl) {
          grid.appendChild(makeKvRow(t('cmdToastFieldTarget'), displayHost(probeUrl), { mono: true }))
        }
        nodes.push(grid)

        const hudState = !ok ? 'error' : (isFallback ? 'warn' : 'active')
        mountToastShell({
          title: t('cmdToastTitleTest'),
          state: hudState,
          badgeText,
          badgeState: hudState,
          sticky: true,
          bodyNodes: nodes,
        })
      }

      const showLogHud = (entries) => {
        if (!Array.isArray(entries) || entries.length === 0) {
          const empty = document.createElement('div')
          empty.className = 'dshp-ctSub'
          empty.textContent = t('cmdToastLogEmpty')
          mountToastShell({
            title: t('cmdToastTitleLog'),
            state: 'active',
            delayMs: 5000,
            bodyNodes: [empty],
          })
          return
        }

        const list = document.createElement('div')
        list.className = 'dshp-ctLogList'
        for (const e of entries) {
          const row = document.createElement('div')
          row.className = 'dshp-ctLogRow'

          const top = document.createElement('div')
          top.className = 'dshp-ctLogTop'

          const dot = document.createElement('span')
          dot.className = 'dshp-dot'
          const dotState = (e?.ok === false || e?.error)
            ? 'error'
            : ((e?.decision === 'fallback-direct' || e?.via === 'fallback-direct')
                ? 'warn'
                : (e?.route && e.route !== 'direct' ? 'active' : ''))
          if (dotState) dot.setAttribute('data-state', dotState)
          top.appendChild(dot)

          const method = document.createElement('span')
          method.className = 'dshp-logMethod'
          method.textContent = String(e?.method || 'GET').toUpperCase()
          top.appendChild(method)

          const host = document.createElement('span')
          host.className = 'dshp-ctLogHost'
          const hostText = String(e?.url || e?.host || '—')
          host.textContent = hostText
          host.title = hostText
          top.appendChild(host)

          const bot = document.createElement('div')
          bot.className = 'dshp-ctLogBot'

          const viaRaw = e?.via || e?.decision || e?.route || ''
          const viaKey = viaRaw ? `logViaShort_${String(viaRaw).replaceAll('-', '_')}` : ''
          const viaText = viaKey && t(viaKey) !== viaKey ? t(viaKey) : (viaRaw || '—')
          const viaSpan = document.createElement('span')
          viaSpan.textContent = viaText
          bot.appendChild(viaSpan)

          const statusText = e?.error ? 'ERR' : (e?.status ? `${e.status}` : '')
          if (statusText) {
            const stSpan = document.createElement('span')
            stSpan.textContent = `· ${statusText}`
            bot.appendChild(stSpan)
          }
          const latencyMs = typeof e?.latencyMs === 'number' ? e.latencyMs : e?.durationMs
          if (typeof latencyMs === 'number') {
            const msSpan = document.createElement('span')
            msSpan.textContent = `· ${Math.round(latencyMs)} ms`
            bot.appendChild(msSpan)
          }

          const rawTs = e?.at ?? e?.ts
          const d = rawTs ? new Date(rawTs) : null
          const timeText = d && !Number.isNaN(d.getTime())
            ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
            : ''
          if (timeText) {
            const timeSpan = document.createElement('span')
            timeSpan.className = 'dshp-ctLogTime'
            timeSpan.textContent = timeText
            bot.appendChild(timeSpan)
          }

          row.appendChild(top)
          row.appendChild(bot)
          list.appendChild(row)
        }

        mountToastShell({
          title: t('cmdToastTitleLog'),
          state: 'active',
          badgeText: t('cmdToastLogCount').replace('{n}', String(entries.length)),
          wide: true,
          sticky: true,
          bodyNodes: [list],
        })
      }

      const showSwitchHud = (title, subtitle, state = 'active', badgeText = '') => {
        const nodes = []
        if (subtitle) {
          const sub = document.createElement('div')
          sub.className = 'dshp-ctSub dshp-ctMono'
          sub.textContent = subtitle
          nodes.push(sub)
        }
        mountToastShell({
          title,
          state,
          badgeText,
          badgeState: badgeText ? state : '',
          delayMs: 4500,
          bodyNodes: nodes,
        })
      }

      // Shared pure-client `/proxy <args>` executor via plugin HTTP routes & config scope.
      // Never invokes `remote.commands.execute`, so neither bare `/proxy` nor typed
      // `/proxy status|test|why|log|direct|system|manual|fallback|provider` writes
      // `command/run` / `command/done` rows into conversation history.
      const executeClientProxyCommand = async (rawArgs, sessionId = '') => {
        const text = String(rawArgs ?? '').trim()
        const tokens = text ? text.split(/\s+/) : []
        const sub = (tokens[0] ?? 'status').toLowerCase()
        const cmdSeq = ++toastSeq
        let expectedSeq = cmdSeq

        try {
          // 1. `/proxy` or `/proxy status` (no target URL) -> direct status HUD (single refresh)
          if (!text || ((sub === 'status' || sub === 'st') && !tokens[1])) {
            const st = await routeStore.refresh(true, true)
            if (pluginDisposed || toastSeq !== expectedSeq) return
            if (!st) throw new Error(t('statusUnavailable'))
            showStatusHud(st)
            return
          }

          // 2. `/proxy test [url|provider]` -> live test HUD
          if (sub === 'test' || sub === 'probe' || sub === 'ping') {
            const snap = scope.getSnapshot()
            const cfg = fromSnapshot(snap)
            const configuredProvs = readProviders(snap?.value?.providers)
            const target = tokens[1] ?? ''
            mountToastShell({ title: t('cmdToastTesting'), loading: true })
            expectedSeq = toastSeq
            const payload = {
              includeExit: cfg.detectExitIp !== false,
              ...(sessionId ? { sessionId } : {}),
            }
            if (!target) {
              payload.useDefaultProvider = true
            } else {
              let avail = routeStore.getSnapshot()?.status?.availableProviders
              if (!Array.isArray(avail)) {
                const hydrated = await routeStore.refresh(false, true)
                if (pluginDisposed || toastSeq !== expectedSeq) return
                avail = hydrated?.availableProviders ?? []
              }
              const knownProviders = new Set([
                ...Object.keys(configuredProvs),
                ...avail.map((p) => p?.id).filter(Boolean),
              ])
              if (!target.includes('://') && knownProviders.has(target)) {
                payload.provider = target
              } else {
                payload.url = target
              }
            }
            const url = new URL(TEST_PATH, document.baseURI)
            const res = await fetch(url, {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(15000),
            })
            const data = await res.json().catch(() => null)
            if (pluginDisposed || toastSeq !== expectedSeq) return
            if (!res.ok && !data) throw new Error(`HTTP ${res.status}`)
            void routeStore.refresh(false, true)
            showTestHud(data || { ok: false, error: `HTTP ${res.status}` })
            return
          }

          // 3. `/proxy log [limit]` (read-only view; `clear` or invalid args fall through to COMMAND_PATH)
          const rawLogArg = tokens[1] ?? ''
          if ((sub === 'log' || sub === 'logs') && (!rawLogArg || (/^\d+$/.test(rawLogArg) && Number(rawLogArg) >= 1))) {
            const limit = rawLogArg ? Math.min(Number(rawLogArg), 80) : 15
            const url = new URL(DIAGNOSE_PATH, document.baseURI)
            const res = await fetch(url, {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'logs', limit }),
              signal: AbortSignal.timeout(8000),
            })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const data = await res.json()
            if (pluginDisposed || toastSeq !== expectedSeq) return
            showLogHud(Array.isArray(data?.entries) ? data.entries : [])
            return
          }

          // 4. All other subcommands (`why`, `log clear`, `direct`, `system`, `manual`, `fallback`, `provider`, `help`, shorthand)
          const url = new URL(COMMAND_PATH, document.baseURI)
          const res = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              rawInput: text,
              ...(sessionId ? { sessionId } : {}),
            }),
            signal: AbortSignal.timeout(15000),
          })
          const data = await res.json().catch(() => null)
          if (pluginDisposed || toastSeq !== expectedSeq) return
          if (!res.ok && !data) throw new Error(`HTTP ${res.status}`)
          renderCommandOutputHud(
            {
              kind: data?.kind === 'error' || data?.ok === false ? 'error' : 'success',
              text: String(data?.text ?? ''),
            },
            null,
            expectedSeq,
          )
        } catch (err) {
          if (!pluginDisposed && toastSeq === expectedSeq) {
            showSwitchHud(t('cmdToastErr'), err?.message || t('saveFailed'), 'error')
          }
        }
      }

      // Pure client-side `/proxy` slash command via `commandUi.register` (like built-in `/model`).
      // Host skips `ctx.commands.register` when the Web surface (`connection`) is active, so
      // bare `/proxy` opens `popupSelect` directly and never writes `command/run` / `command/done`.
      ctx.inject(['commandUi'], (cmdUiCtx) => {
        const commandUi = cmdUiCtx.commandUi
        const popupUi = {
          kind: 'popupSelect',
          searchLabels: () => ({
            placeholder: t('cmdSearchPlaceholder'),
            empty: t('cmdSearchEmpty'),
            noResults: t('cmdSearchNoResults'),
          }),
          options: async () => {
            const cfg = fromSnapshot(scope.getSnapshot())
            const hasManual = proxyValid(cfg.proxy)
            const manualDetail = hasManual
              ? shortProxyLabel(cfg.proxy)
              : t('cmdOptManualNeedUrl')
            return [
              {
                id: 'status',
                label: t('cmdOptStatus'),
                detail: t('cmdOptStatusDetail'),
              },
              {
                id: 'test',
                label: t('cmdOptTest'),
                detail: t('cmdOptTestDetail'),
              },
              {
                id: 'log',
                label: t('cmdOptLog'),
                detail: t('cmdOptLogDetail'),
              },
              {
                id: 'direct',
                label: t('cmdOptDirect'),
                detail: `${cfg.mode === 'direct' ? t('cmdOptCurrentPrefix') : ''}${t('cmdOptDirectDetail')}`,
              },
              {
                id: 'system',
                label: t('cmdOptSystem'),
                detail: `${cfg.mode === 'system' ? t('cmdOptCurrentPrefix') : ''}${t('cmdOptSystemDetail')}`,
              },
              {
                id: 'manual',
                label: t('cmdOptManual'),
                detail: `${cfg.mode === 'manual' ? t('cmdOptCurrentPrefix') : ''}${manualDetail}`,
              },
              {
                id: cfg.fallbackDirect ? 'fallback off' : 'fallback on',
                label: cfg.fallbackDirect ? t('cmdOptFallbackOff') : t('cmdOptFallbackOn'),
                detail: cfg.fallbackDirect ? t('cmdOptFallbackOffDetail') : t('cmdOptFallbackOnDetail'),
              },
            ]
          },
          onSelect: async (option, session) => {
            const id = String(option?.id || '')
            const sid = session?.sessionId || ''
            if (id === 'status' || id === 'test' || id === 'log') {
              await executeClientProxyCommand(id, sid)
              return
            }
            const selectSeq = ++toastSeq
            try {
              const snap = scope.getSnapshot()
              if (snap.status === 'ready' && snap.writable === false) {
                if (!pluginDisposed && toastSeq === selectSeq) {
                  showSwitchHud(t('cmdToastErr'), t('readOnly'), 'error')
                }
                return
              }
              if (MODES.includes(id)) {
                const cfg = fromSnapshot(snap)
                if (id === 'manual' && !proxyValid(cfg.proxy)) {
                  if (!pluginDisposed && toastSeq === selectSeq) {
                    showSwitchHud(t('cmdOptManual'), t('cmdOptManualNeedUrl'), 'error')
                  }
                  return
                }
                const accepted = await scope.set('mode', id)
                if (pluginDisposed || toastSeq !== selectSeq) return
                if (!accepted) {
                  showSwitchHud(t('cmdToastErr'), t('saveFailed'), 'error')
                  return
                }
                const st = await routeStore.refresh(true, true)
                if (pluginDisposed || toastSeq !== selectSeq) return
                const modeLabel = t(id) || id
                const title = t('cmdToastModeSwitched').replace('{mode}', modeLabel)
                let routeSub = t('direct')
                if (st?.fallbackActive) routeSub = `${t('cmdToastStatusFallback')} · ${displayEndpoint(st.configuredEndpoint)}`
                else if (st?.route && st.route !== 'direct') routeSub = `${String(st.route).toUpperCase()} → ${displayEndpoint(st.httpEndpoint || st.httpsEndpoint)}`
                showSwitchHud(title, routeSub, st?.fallbackActive ? 'warn' : 'active')
                return
              }
              if (id === 'fallback on' || id === 'fallback off') {
                const enable = id === 'fallback on'
                const accepted = await scope.set('fallbackDirect', enable)
                if (pluginDisposed || toastSeq !== selectSeq) return
                if (!accepted) {
                  showSwitchHud(t('cmdToastErr'), t('saveFailed'), 'error')
                  return
                }
                void routeStore.refresh(true, true)
                showSwitchHud(enable ? t('cmdToastFallbackOn') : t('cmdToastFallbackOff'), '', 'active')
              }
            } catch (err) {
              if (!pluginDisposed && toastSeq === selectSeq) {
                showSwitchHud(t('cmdToastErr'), err?.message || t('saveFailed'), 'error')
              }
            }
          },
        }

        if (typeof commandUi?.register === 'function') {
          cmdUiCtx.effect(() => commandUi.register({
            name: 'proxy',
            label: () => t('cmdLabel'),
            description: () => t('cmdDescription'),
            icon: GlobeIcon,
            available: () => true,
            ui: popupUi,
          }), 'dsh-proxy: /proxy client command')
        } else if (typeof commandUi?.decorate === 'function') {
          cmdUiCtx.effect(() => commandUi.decorate({
            name: 'proxy',
            available: () => true,
            ui: popupUi,
          }), 'dsh-proxy: /proxy quick picker')
        }
      })

      // Handle typed/pasted `/proxy <args>` (and `/proxy ` + Space) purely on the client.
      // Because `commandUi.register('proxy')` passes non-bare `/proxy ...` and `/proxy `
      // through to subsequent `/` inputTrigger sources, this captures every parameterized
      // invocation without touching `remote.commands.execute` or writing session history.
      ctx.inject(['inputTriggers'], (trigCtx) => {
        const inputTriggers = trigCtx.inputTriggers
        if (typeof inputTriggers?.registerSource !== 'function') return
        const makeProxyClaim = (session) => ({
          name: 'proxy',
          token: '/proxy ',
          hint: t('cmdArgHint'),
          submit: async (args) => {
            await executeClientProxyCommand(args, session?.sessionId || '')
            return { kind: 'success' }
          },
        })
        trigCtx.effect(() => inputTriggers.registerSource({
          trigger: '/',
          name: 'dsh-proxy-args',
          candidates: () => EMPTY_LIST,
          onPick: () => undefined,
          matchSpace: (session, token) => (
            token.toLowerCase() === '/proxy' ? { claim: makeProxyClaim(session) } : undefined
          ),
          matchClaim: (session, token) => {
            const norm = String(token ?? '').trimEnd().toLowerCase()
            return norm === '/proxy' ? makeProxyClaim(session) : undefined
          },
          matchEnter: (session, line) => {
            const trimmed = String(line ?? '').trim()
            if (/^\/proxy\s+/i.test(trimmed)) {
              return { claim: makeProxyClaim(session) }
            }
            return undefined
          },
        }), 'dsh-proxy: /proxy args trigger')
      })
    }

    return { inject: ['slots', 'locale', 'configForms'], apply }
  },
})
