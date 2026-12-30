# dsh-proxy

[English](README.md) | 中文

DeepSeek Harness 进程内出站请求的运行时开关式代理插件，支持**全局代理**与**按模型供应商单独覆盖**（HTTP(S) 与 SOCKS5），保存即生效，无需重启。

![网络代理设置](assets/screenshot-settings-zh.png)

可在 **设置 → 通用设置 → 网络代理** 中配置，也可点击侧栏底部的地球按钮一键切换全局模式。界面与 profile 的 `cordis.patch.yml` 中 `dsh-proxy` 行的 `config` 读写同一份配置源。

## 特性

- **全局代理与双向分流**：三档路由 **直连 / 跟随系统 / 手动代理**（支持 HTTP(S)、SOCKS5 及裸 `host:port` 自动补全 `http://`）；「跟随系统」支持 Windows 注册表、macOS `scutil`、Linux GNOME `gsettings` / KDE `kioslaverc` 与环境变量，支持窗口聚焦/断网重连即时同步、低开销异步变更感知与代理端口 TCP 存活探测；支持 **默认走代理（排除直连）**（`noProxy`）与 **仅指定域名走代理（正向分流）**（`routingPolicy: "only"` + `proxyHosts`，均支持 `192.168.0.0/16`、`fc00::/7` 等 IPv4/IPv6 CIDR 网段）、本地回环与局域网绕过、手动/残留端口离线回退直连（`fallbackDirect`）、常用代理预设，以及子进程环境变量导出。
- **按模型供应商覆盖**：在任意模型供应商行开启 **「单独配置」** 开关，即可为其选择与全局一致的三档路由 **直连（绕过全局代理）/ 跟随系统 / 手动代理**（优先级：供应商 > 全局），作用于对话请求与模型列表拉取。
- **连通性检测、自定义地址实测与出站请求日志**：点击全局「测试连接」、单行供应商「测试」、「测试全部」或输入自定义网址检测时，会并行探测目标站可达性、延迟与当前路由的真实出口地区/IP，并对所有已启用的出口检测源（默认 `ipinfo.io` / `api.ip.sb` / `cloudflare.com/cdn-cgi/trace`，可在设置里点 **「出口源」** 自定义增删）并发竞速取最快结果。展开日志面板可查看最近 80 条内存出站请求（自动剥离查询参数与哈希），直观看到实际走代理还是直连、状态码与耗时。
- **Agent 实时感知与 `/proxy` 命令**：自动向 Agent 注入 `<outbound_proxy>` 实时路由快照并提供 `proxy_status` / `proxy_test` / `proxy_set` 工具（可通过 `agentTools` 开关控制），同时提供 `/proxy` 斜杠命令（`status|on|off|system|manual|test|why|log`）：Desktop/Web 端完全走前端 `commandUi.register` + `inputTriggers` + `POST /api/dsh-proxy/command`（无论是快捷菜单还是手输 `/proxy <参数>` 都不会污染对话历史），纯 CLI/TUI 端保留 Host 命令。搭配结构化 HUD 反馈卡片并默认探测当前选中模型供应商。
- **常用代理预设与一键填入**：支持一键填入当前检测到的系统代理地址，或把常用代理存为快捷标签，在全局与各供应商间一键复用。
- **侧栏地球菜单与真实状态指示**：圆点按 Host 真实生效路由显示（绿 = 代理生效，灰 = 直连，红 = 代理不可用/配置失败，黄 = 需重启生效），弹出菜单内直接展示当前代理状态并支持快捷测试连接与刷新系统代理。
- **热生效**：所有配置均为 Cordis volatile 字段，保存即对下一次请求生效，无需重启 DSH。

## 安装

在 DSH 的 **插件 → 添加插件** 中填入 `@xwvyu/dsh-proxy`，或执行：

```text
install_bundle target="@xwvyu/dsh-proxy" registry="https://registry.npmjs.org"
```

安装要求与步骤：

1. **Node.js ≥ 22.19.0** 且 **DSH ≥ 0.2.2-rc.5**（见 `engines`）。低于该版本会被引擎兼容性检查拒绝安装。
2. 安装后**重启 DSH**，Host 半与浏览器半才会加载。
3. 安装后默认是 `direct`（直连），到 **设置 → 通用设置 → 网络代理** 配置全局或按供应商覆盖；也可以直接改 profile 的 `cordis.patch.yml` 里 `- id: dsh-proxy` 那条的 `config`。

## 模式说明

| 模式 | 行为 |
| --- | --- |
| `direct` | 全局：恢复 Harness 默认路由。按供应商：强制该供应商直连，绕过全局代理。 |
| `system` | 跟随系统代理：优先读取 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` 环境变量，其次 Windows 读注册表 `Internet Settings`（`ProxyEnable`/`ProxyServer`/`ProxyOverride`），macOS 读 `scutil --proxy`，Linux 读 GNOME（`gsettings`）或 KDE（`kioslaverc`）。PAC 脚本无法执行为路由，会明确报告“无法跟随”。 |
| `manual` | 使用 `proxy` 指定的地址：`http://host:port`、`https://host:port` 或 `socks5://[user:pass@]host:port`（`socks5h`、`socks` 视为 `socks5`）。 |
| `inherit` *（仅供应商级）* | 跟随全局代理设置。 |

## 配置字段

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `mode` | `direct` | 全局模式：`direct` / `system` / `manual`。 |
| `proxy` | 空 | 全局手动代理地址；支持 `http(s)://`、`socks5://` 或裸 `host:port`（自动补 `http://`），可带 userinfo。 |
| `routingPolicy` | `bypass` | 全局分流策略：`bypass`（默认走代理，`noProxy` 直连）或 `only`（仅指定域名走代理，`proxyHosts` 走代理、其余直连；该模式下自动关闭子进程全局环境变量导出）。 |
| `noProxy` | `[]` | 自定义直连规则（curl 风格：`host`、`.suffix`、`host:port`、`127.*`、`*.corp`、IPv4/IPv6 CIDR 网段如 `192.168.0.0/16`、`169.254/16`、`fc00::/7`、`*`、`<local>`）；在 `bypass` 策略下生效，跟随系统模式下与系统绕过规则自动合并。 |
| `proxyHosts` | `[]` | 正向分流白名单（规则语法同 `noProxy`），仅在 `routingPolicy` 为 `only` 时生效：命中的域名/IP 走全局代理，其余全局流量直连。 |
| `fallbackDirect` | `true` | 手动代理或残留系统代理端口离线不可达时自动回退直连（琥珀色状态提示），关闭则直接报错拦截。 |
| `agentTools` | `true` | 允许 Agent 实时感知 `<outbound_proxy>` 路由状态并调用 `proxy_status` / `proxy_test` / `proxy_set` 工具（关闭后 `/proxy` 斜杠命令仍可用）。 |
| `exportEnv` | `true` | 将全局代理作为 `HTTP(S)_PROXY`/`NO_PROXY` 导出给之后启动的子进程（shell/curl/git、MCP stdio 服务等）。手写 `NO_PROXY` 等变量不会被覆盖。 |
| `bypassLoopback` | `true` | 本地回环地址始终直连。关闭后回环流量也走代理。 |
| `loopbackRules` | `[]` | 自定义本地回环规则（留空使用默认：`localhost`、`127.0.0.0/8`、`::1`、`0.0.0.0`），可在设置里点 **「自定义范围」** 增删或一键恢复默认。 |
| `bypassLan` | `true` | 私有局域网与链路本地地址始终直连，方便局域网内的 Ollama / LM Studio / vLLM / Docker / WSL 服务。 |
| `lanRules` | `[]` | 自定义局域网规则（留空使用默认：`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`fc00::/7`、`fe80::/10`、`*.local`），可在设置里点 **「自定义范围」** 增删或一键恢复默认。 |
| `detectExitIp` | `true` | 测试连接时是否自动并行检测真实出口地区 / IP，可在 **「出口源」** 面板开关。 |
| `exitProbes` | `[]` | 自定义出口检测源列表（留空使用默认：`ipinfo.io/json`、`api.ip.sb/geoip`、`cloudflare.com/cdn-cgi/trace`），测试时并行竞速取最快有效响应，支持 JSON、Cloudflare trace 与纯文本 IP 接口。 |
| `presets` | `[]` | 常用手动代理地址列表，会在全局与各供应商手动输入框下方显示为快捷标签。 |
| `providers` | `{}` | 按模型供应商 ID 覆盖的配置字典（`{ [providerId]: { mode, proxy, testUrl } }`），路由优先级高于全局设置；可选 `testUrl` 用于自定义该供应商（含手动新增的自定义供应商）的连通性测试地址。 |

`cordis.patch.yml` 示例：

```yaml
- id: dsh-proxy
  name: "@xwvyu/dsh-proxy"
  config:
    mode: direct
    providers:
      anthropic:
        mode: manual
        proxy: socks5://127.0.0.1:1080
        testUrl: https://api.anthropic.com
      openai:
        mode: system
      deepseek-official:
        mode: direct
```

字段都是 volatile 的：改 profile 的 `cordis.patch.yml` 或在设置里保存，都会在运行中重新应用，不会重载插件。

## 机制与限制

- 通过基于 `AsyncLocalStorage` 的 `undici` 全局路由 dispatcher 接管进程内 `fetch`：在 `llm/stream` 瀑布流与 `llm.discoverModels` 上下文内优先命中对应供应商的独立路由，其余请求走全局路由，无需 monkey-patch `globalThis.fetch`，并发调用不同供应商互不干扰。
- 只影响**本进程**。已有连接不会被强制中断：被替换的全局 dispatcher 会优雅关闭（30 秒后回收），被替换的供应商 dispatcher 保留最多 10 分钟以等待流式响应完成。
- 子进程仅在 `exportEnv` 打开时继承全局代理环境变量（按供应商覆盖只作用于该供应商的模型请求）。
- 状态行显示 Host 最近应用的路由快照（脱敏端点、来源、状态码及各供应商覆盖状态），不是实时连通性检测。
- 关闭或卸载本插件会恢复原来的 dispatcher 与代理环境变量。

## 许可

[MIT](LICENSE)
