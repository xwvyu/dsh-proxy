# dsh-proxy

English | [中文](README.zh.md)

Runtime-switchable outbound proxy for DeepSeek Harness, supporting **global routing** and **per-provider overrides** (HTTP(S) and SOCKS5) — applied live with no restart required.

![Network proxy settings](assets/screenshot-settings-en.png)

Configure it in **Settings → General → Network proxy**, or click the globe button at the bottom of the sidebar to switch global modes in one click. Both read and write the same `dsh-proxy` row `config` in your profile's `cordis.patch.yml`, so manual edits and UI changes stay on a single source of truth.

## Highlights

- **Global proxy & split routing**: switch between **Direct**, **Follow system** (Windows Registry, macOS `scutil`, Linux GNOME `gsettings` / KDE `kioslaverc`, or environment variables, with event-driven instant focus/online sync, low-overhead background change detection, and TCP proxy port reachability checks), and **Manual** (`http://`, `https://`, `socks5://`, or bare `host:port` auto-prefixed as `http://`). Supports both **proxy by default (bypass list)** (`noProxy`) and **proxy listed hosts only (allowlist)** (`routingPolicy: "only"` + `proxyHosts`, including IPv4/IPv6 CIDR like `192.168.0.0/16` and `fc00::/7`), loopback & LAN bypass, optional fail-open direct fallback on offline manual/stale ports (`fallbackDirect`), reusable proxy presets, and optional child-process env export.
- **Per-provider overrides**: toggle **Custom** on any model provider to pick one of the same three routing modes — **Direct** (bypass global proxy), **Follow system**, or **Manual** HTTP(S)/SOCKS5 — applied to model streaming and model discovery (`provider > global`).
- **Unified connectivity, custom URL probe & outbound request log**: every **Test connection**, per-provider **Test**, **Test all**, or custom URL check probes target reachability (`gstatic`, `GitHub`, `OpenAI`, `DeepSeek`, provider API, or any custom URL) and the real outbound exit region/IP in parallel — racing all configured exit-IP sources concurrently (`ipinfo.io`, `api.ip.sb`, `cloudflare.com/cdn-cgi/trace`, or your own custom endpoints under **Exit sources**). Expand the collapsible log panel to inspect recent in-memory outbound requests (last 80, query/hash stripped) with route, HTTP status, and latency.
- **Agent awareness & `/proxy` slash command**: exposes a live `<outbound_proxy>` snapshot to the Agent, provides `proxy_status` / `proxy_test` / `proxy_set` tools (toggleable via `agentTools`), and registers the `/proxy` slash command (`/proxy status|on|off|system|manual|test|why|log`) — pure client-side on Desktop/Web (`commandUi.register` + `inputTriggers` + `POST /api/dsh-proxy/command`) for zero session-history pollution across both the quick picker and typed `/proxy <args>`, while retaining the Host command on pure CLI/TUI. Includes structured HUD feedback cards and active-provider default connectivity testing.
- **Quick presets & system fill**: save reusable proxy URLs as clickable chips and fill the detected OS proxy into any manual field in one click.
- **Sidebar quick menu & accurate status dot**: reflects the real applied route (green = proxying, gray = direct, red = configured to proxy but unavailable/error, amber = restart required) and offers inline route status, quick connectivity testing, and system proxy refresh.
- **Live apply**: all fields are Cordis volatile configs; changes take effect on the next request without restarting DSH.

## Install

In DeepSeek Harness, open **Plugins → Add plugin** and enter `@xwvyu/dsh-proxy`, or install via CLI / bundle manager:

```text
install_bundle target="@xwvyu/dsh-proxy" registry="https://registry.npmjs.org"
```

Requirements and setup:

1. **Node.js ≥ 22.19.0** and **DSH ≥ 0.2.2-rc.5** (see `engines`). Earlier versions are rejected by engine compatibility checks.
2. **Restart DSH** after installing so both the Host and Web client halves load.
3. Routing starts in `direct` mode by default. Open **Settings → General → Network proxy** to configure global or per-provider routes, or edit the `- id: dsh-proxy` entry in your profile's `cordis.patch.yml`.

## Modes

| Mode | Behavior |
| --- | --- |
| `direct` | Global: restores Harness's default outbound routing. Per-provider: forces that provider's requests direct, bypassing any global proxy. |
| `system` | Follows the OS/ambient proxy: checks `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` environment variables first, then reads Windows Registry `Internet Settings` (`ProxyEnable`/`ProxyServer`/`ProxyOverride`) on Windows, `scutil --proxy` on macOS, or GNOME (`gsettings`) / KDE (`kioslaverc`) on Linux. PAC scripts cannot be executed as routes and are explicitly reported as unsupported. |
| `manual` | Routes through the configured `proxy` URL: `http://host:port`, `https://host:port`, or `socks5://[user:pass@]host:port` (`socks5h` and `socks` are treated as `socks5`). |
| `inherit` *(per-provider only)* | Follows the global proxy setting. |

## Config

| Key | Default | Description |
| --- | --- | --- |
| `mode` | `direct` | Global mode: `direct`, `system`, or `manual`. |
| `proxy` | `""` | Global manual proxy URL (`http(s)://`, `socks5://`, or bare `host:port` auto-prefixed as `http://`, optional userinfo). |
| `routingPolicy` | `bypass` | Global split-routing policy: `bypass` (proxy by default, `noProxy` goes direct) or `only` (direct by default, only `proxyHosts` go through proxy; automatically disables global child-process env export). |
| `noProxy` | `[]` | Custom bypass rules in curl style (`host`, `.suffix`, `host:port`, `127.*`, `*.corp`, IPv4/IPv6 CIDR like `192.168.0.0/16`, `169.254/16`, `fc00::/7`, `*`, `<local>`). Applied in `bypass` policy and merged with the OS bypass list in system mode. |
| `proxyHosts` | `[]` | Allowlist rules (same syntax as `noProxy`) used when `routingPolicy` is `only`: only matching hosts route through the global proxy, while all other global traffic goes direct. |
| `fallbackDirect` | `true` | Automatically fall back to direct when a configured manual or stale system proxy port is offline/unreachable (amber status) instead of failing closed. |
| `agentTools` | `true` | Expose live `<outbound_proxy>` context and `proxy_status` / `proxy_test` / `proxy_set` tools to the Agent (`/proxy` slash command remains available either way). |
| `exportEnv` | `true` | Export `HTTP(S)_PROXY` / `NO_PROXY` to child processes started later (shell commands, curl, git, stdio MCP servers, etc.). Existing manually set bypass entries are preserved. |
| `bypassLoopback` | `true` | Always keep loopback hosts direct. Disable to proxy loopback traffic too. |
| `loopbackRules` | `[]` | Custom loopback rules (empty = built-in defaults: `localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`). Editable in Settings under **Customize ranges**. |
| `bypassLan` | `true` | Always keep private LAN & link-local addresses direct — ideal for LAN Ollama, LM Studio, vLLM, Docker, or WSL services. |
| `lanRules` | `[]` | Custom LAN rules (empty = built-in defaults: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `fc00::/7`, `fe80::/10`, `*.local`). Editable in Settings under **Customize ranges**. |
| `detectExitIp` | `true` | Detect real outbound exit region & IP in parallel during connection tests. Editable under **Exit sources**. |
| `exitProbes` | `[]` | Custom exit-IP detection endpoints raced in parallel (empty = built-in `ipinfo.io/json`, `api.ip.sb/geoip`, `cloudflare.com/cdn-cgi/trace`). Supports JSON geo-IP APIs, Cloudflare trace, and plain-text IP URLs. |
| `presets` | `[]` | Reusable manual proxy URLs shown as one-click chips next to global and per-provider manual proxy inputs. |
| `providers` | `{}` | Per-provider overrides keyed by provider ID (`{ [providerId]: { mode, proxy, testUrl } }`). Route overrides take precedence over the global route for that provider's streaming and model discovery calls; optional `testUrl` overrides the connectivity test target for built-in or user-added custom providers. |

Example `cordis.patch.yml` snippet:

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

Every config field is volatile: editing `cordis.patch.yml` or saving in Settings re-applies routing in place without reloading the plugin.

## How it works

- Installs a scoped `undici` global dispatcher backed by `AsyncLocalStorage`, so in-process `fetch` requests follow either the active provider's override (inside `llm/stream` waterfall and `llm.discoverModels`) or the global route — with zero `globalThis.fetch` monkey-patching and full concurrency isolation across simultaneous provider streams.
- Affects **only the current Harness process**. Active connections are not abruptly killed: replaced global dispatchers close gracefully (30s force-reclaim), and replaced provider dispatchers remain open for up to 10 minutes so in-flight streaming responses finish cleanly.
- Child processes inherit proxy environment variables only when `exportEnv` is enabled, and only at process spawn time (global route only; per-provider overrides apply solely to that provider's LLM requests).
- The status line displays a read-only snapshot of the Host's last applied route (source, status code, redacted endpoint, `NO_PROXY` count, loopback bypass) and per-provider route statuses rather than a live connectivity probe.
- Disabling or removing the bundle restores the original dispatcher and proxy environment variables.

## License

[MIT](LICENSE)
