# dsh-proxy

English | [中文](README.zh.md)

Runtime-switchable outbound proxy for DeepSeek Harness, supporting **global routing** and **per-provider overrides** (HTTP(S) and SOCKS5) — applied live with no restart required.

![Network proxy settings](assets/screenshot-settings-en.png)

Configure it in **Settings → General → Network proxy**, or click the globe button at the bottom of the sidebar to switch global modes in one click. Both read and write the same `dsh-proxy` row `config` in your profile's `cordis.patch.yml`, so manual edits and UI changes stay on a single source of truth.

## Highlights

- **Global proxy**: switch between **Direct**, **Follow system** (Windows Registry, macOS `scutil`, Linux GNOME `gsettings` / KDE `kioslaverc`, or environment variables, with automatic 30-second change detection and on-demand Refresh), and **Manual** (`http://`, `https://`, `socks5://`, or bare `host:port` auto-prefixed as `http://`), with custom `noProxy` bypass rules (including IPv4/IPv6 CIDR like `192.168.0.0/16` and `fc00::/7`, also merged in system mode), loopback & LAN bypass, reusable proxy presets, and optional child-process env export.
- **Per-provider overrides**: toggle **Custom** on any model provider to pick one of the same three routing modes — **Direct** (bypass global proxy), **Follow system**, or **Manual** HTTP(S)/SOCKS5 — applied to model streaming and model discovery (`provider > global`).
- **Connectivity testing**: test the global route against presets (`gstatic`, `GitHub`, `OpenAI`, `DeepSeek`) or any custom URL, test any individual provider, or run **Test all** across all providers in parallel — with HTTP status, latency, actual route, and classified diagnostics (connection refused, timeout, DNS, HTTP 407 proxy auth).
- **Quick presets & system fill**: save reusable proxy URLs as clickable chips and fill the detected OS proxy into any manual field in one click.
- **Sidebar quick menu & accurate status dot**: reflects the real applied route (green = proxying, gray = direct, red = configured to proxy but unavailable/error, amber = restart required) and offers inline route status, quick connectivity testing, and system proxy refresh.
- **Live apply**: all fields are Cordis volatile configs; changes take effect on the next request without restarting DSH.

## Install

In DeepSeek Harness, open **Plugins → Add plugin** and enter `@xwvyu/dsh-proxy`, or install via CLI / bundle manager:

```text
install_bundle target="@xwvyu/dsh-proxy" registry="https://registry.npmjs.org"
```

Requirements and setup:

1. **DSH ≥ 0.2.2-rc.5** (see `engines.dsh`). Earlier versions are rejected by engine compatibility checks.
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
| `noProxy` | `[]` | Custom bypass rules in curl style (`host`, `.suffix`, `host:port`, `127.*`, `*.corp`, IPv4/IPv6 CIDR like `192.168.0.0/16`, `169.254/16`, `fc00::/7`, `*`, `<local>`). Applied in manual mode and merged with the OS bypass list in system mode. |
| `exportEnv` | `true` | Export `HTTP(S)_PROXY` / `NO_PROXY` to child processes started later (shell commands, curl, git, stdio MCP servers, etc.). Existing manually set bypass entries are preserved. |
| `bypassLoopback` | `true` | Always keep loopback hosts direct. Disable to proxy loopback traffic too. |
| `loopbackRules` | `[]` | Custom loopback rules (empty = built-in defaults: `localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`). Editable in Settings under **Customize ranges**. |
| `bypassLan` | `true` | Always keep private LAN & link-local addresses direct — ideal for LAN Ollama, LM Studio, vLLM, Docker, or WSL services. |
| `lanRules` | `[]` | Custom LAN rules (empty = built-in defaults: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `fc00::/7`, `fe80::/10`, `*.local`). Editable in Settings under **Customize ranges**. |
| `presets` | `[]` | Reusable manual proxy URLs shown as one-click chips next to global and per-provider manual proxy inputs. |
| `providers` | `{}` | Per-provider overrides keyed by provider ID (`{ [providerId]: { mode, proxy } }`). Overrides take precedence over the global route for that provider's streaming and model discovery calls. |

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
