# dsh-proxy

English | [中文](README.zh.md)

Runtime-switchable outbound proxy for DeepSeek Harness. Three routing modes — **Direct**, **Follow system**, and **Manual** — applied live with no restart required.

![Network proxy settings](assets/screenshot-settings-en.png)

Configure it in **Settings → General → Network proxy**, or click the globe button at the bottom of the sidebar to switch modes in one click. Both read and write the same `dsh-proxy` row `config` in your profile's `cordis.patch.yml`, so manual edits and UI changes stay on a single source of truth.

## Install

In DeepSeek Harness, open **Plugins → Add plugin** and enter `@xwvyu/dsh-proxy`, or install via CLI / bundle manager:

```text
install_bundle target="@xwvyu/dsh-proxy" registry="https://registry.npmjs.org"
```

Requirements and setup:

1. **DSH ≥ 0.2.2-rc.5** (see `engines.dsh`). Earlier versions are rejected by engine compatibility checks.
2. **Restart DSH** after installing so both the Host and Web client halves load. Without a restart, the plugin row may appear active while the sidebar button and settings section do not show up.
3. Routing starts in `direct` mode by default. Open **Settings → General → Network proxy** to choose **Follow system** or configure a manual proxy, or edit the `- id: dsh-proxy` entry in your profile's `cordis.patch.yml`.

## Modes

| Mode | Behavior |
| --- | --- |
| `direct` | Does not install a proxy dispatcher; restores Harness's default outbound routing. |
| `system` | Follows the OS/ambient proxy: reads Windows Registry `Internet Settings` (`ProxyEnable`/`ProxyServer`/`ProxyOverride`) on Windows, `scutil --proxy` on macOS, and checks `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` environment variables first on both. PAC scripts cannot be executed as routes and are explicitly reported as unsupported. |
| `manual` | Routes through the `proxy` URL: `http://host:port`, `https://host:port`, or `socks5://[user:pass@]host:port` (`socks5h` and `socks` are treated as `socks5`). |

## Config

| Key | Default | Description |
| --- | --- | --- |
| `mode` | `direct` | `direct`, `system`, or `manual`. |
| `proxy` | `""` | Proxy URL for manual mode (`http(s)://` or `socks5://`, optional userinfo). |
| `noProxy` | `[]` | Bypass rules in curl style: `host`, `.suffix`, `host:port`, `127.*`, `*.corp`, `*`, `<local>` (dotless hostnames). |
| `exportEnv` | `true` | Export `HTTP(S)_PROXY` / `NO_PROXY` to child processes started later (shell commands, curl, git, stdio MCP servers, etc.). Existing manually set bypass entries are preserved. |
| `bypassLoopback` | `true` | Always keep `localhost`, `127.0.0.0/8`, `::1`, and `0.0.0.0` direct. Disable to proxy loopback traffic too. |

Every config field is volatile: editing `cordis.patch.yml` or saving in Settings re-applies routing in place without reloading the plugin.

## How it works

- Installs a global `undici` dispatcher so in-process `fetch` requests (Harness core, LLM providers, web tools) follow the selected route without restarting or mutating process startup flags.
- Affects **only the current Harness process**. Active connections are not abruptly killed: replaced dispatchers close gracefully and are force-reclaimed after 30 seconds.
- Child processes inherit proxy environment variables only when `exportEnv` is enabled, and only at process spawn time (changing system proxy later does not retroactively affect already-running children).
- The status line displays a read-only snapshot of the Host's last applied route (source, status code, redacted endpoint, `NO_PROXY` count, loopback bypass) rather than a live connectivity probe.
- Disabling or removing the bundle restores the original dispatcher and proxy environment variables.

## License

[MIT](LICENSE)
