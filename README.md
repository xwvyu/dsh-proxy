# dsh-proxy

Harness 内出站请求的运行时开关式代理。三档路由：**直连**、**跟随系统**、**手动代理**，保存即生效，不需要重启。

![网络代理设置](assets/screenshot-settings.png)

Configure it in **Settings → General → Network proxy** (设置 → 通用设置 → 网络代理), or click the globe button at the sidebar foot to switch mode in one click. The same values live in the profile patch as the `dsh-proxy` row's `config`, so a hand edit and the settings UI converge on one source.

## 安装 / Install

从 npm 安装：在 DSH 的 **插件 → 添加插件** 里填入 `@xwvyu/dsh-proxy`，或执行：

```
install_bundle target="@xwvyu/dsh-proxy" registry="https://registry.npmjs.org"
```

国内默认的 npm 镜像（如华为云）通常已同步本包，省略 `registry` 也能装；镜像尚未同步时再显式指定上面的 registry。

安装要求与步骤：

1. **DSH ≥ 0.2.2-rc.5**（见 `engines.dsh`）。低于该版本会被引擎检查拒绝安装。
2. 安装后**重启 DSH**，Host 半与浏览器半才会加载。不重启时插件行可能显示 active，但左下角按钮和设置里的代理分组不出现。
3. 安装后默认是 `direct`（直连），到 **设置 → 通用设置 → 网络代理** 选「跟随系统」或填手动地址；也可以直接改 profile 的 `cordis.patch.yml` 里 `- id: dsh-proxy` 那条的 `config`。

源码与 npm 发布包使用同一包名 `@xwvyu/dsh-proxy`，无需手工改名即可打包或安装。

## 三档模式 / Modes

| 模式 | 行为 |
| --- | --- |
| `direct` | 不安装 dispatcher，恢复 Harness 原来的默认路由。 |
| `system` | 跟随系统代理：Windows 读注册表 `Internet Settings`（`ProxyEnable`/`ProxyServer`/`ProxyOverride`），macOS 读 `scutil --proxy`，两者都先看 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` 环境变量。PAC 脚本无法执行为路由，会明确报告“无法跟随”。 |
| `manual` | 使用 `proxy` 指定的地址：`http://host:port`、`https://host:port` 或 `socks5://[user:pass@]host:port`（`socks5h`、`socks` 视为 `socks5`）。 |

## 配置字段 / Config

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `mode` | `direct` | `direct` / `system` / `manual`。 |
| `proxy` | 空 | 手动模式下的代理地址；支持 `http(s)://` 与 `socks5://`，可带 userinfo。 |
| `noProxy` | `[]` | 直连规则，curl 风格：`host`、`.suffix`、`host:port`、`127.*`、`*.corp`、`*`、`<local>`（无点主机名）。 |
| `exportEnv` | `true` | 同时把 `HTTP(S)_PROXY`/`NO_PROXY` 导出给之后启动的子进程（bash/curl/git、MCP stdio 服务等）。手写 `NO_PROXY` 等变量的值不会被覆盖。 |
| `bypassLoopback` | `true` | `localhost`、`127.0.0.0/8`、`::1`、`0.0.0.0` 始终直连。关闭后回环流量也走代理。 |

字段都是 volatile 的：改 profile 的 `cordis.patch.yml` 或在设置里保存，都会在运行中重新应用，不会重载插件。

## 机制与限制 / How it works

- 通过 undici 的全局 dispatcher 接管进程内 `fetch`：Harness、pi-ai、web 工具的出站请求都会跟随；不需要重启，也不需要改环境变量。
- 只影响**本进程**。已有代理连接不会被强制中断：被替换的 dispatcher 会先优雅关闭，30 秒后强制回收。
- 子进程只在 `exportEnv` 打开时跟随；导出发生在启动时，之后改变系统代理不会回溯到已运行的进程。
- 状态行显示 Host 最近一次应用的路由（来源、代码、端点、`NO_PROXY` 条数、回环绕过），它是只读快照，不是连通性检测——`noProxy` 和回环规则仍可能逐请求绕过。
- 关闭或卸载本插件会恢复原来的 dispatcher 与代理环境变量。

## English summary

Runtime-switchable outbound proxy: `direct`, `system` (Windows registry, macOS `scutil`, or proxy environment variables), and `manual` HTTP(S)/SOCKS5. `noProxy` takes curl-style rules plus `<local>`; loopback stays direct unless `bypassLoopback` is off; `exportEnv` (default on) exports `HTTP(S)_PROXY`/`NO_PROXY` for processes started later. Everything applies live through volatile config. The sidebar globe button and **Settings → General → Network proxy** write the same row config. Disabling the bundle restores the original dispatcher and environment.