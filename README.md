# dsh-magpie-bridge

让 **DSH Go** 在每次引擎启动时自动接上 **Magpie Android** 桥接的轻量插件，并把 DSH Go 的会话镜像到 Magpie 能读取的位置。

Magpie 在共享存储维护桥接家目录 `Download/Magpie/dsh-go-home`（Debug 通道为 `Download/Magpie-debug/dsh-go-home`）。DSH Go 把下面三处链过去后，就能使用 Magpie 的资源库（指令 / 技能）和 Magpie MCP 中枢：

| DSH Go 内位置 | 指向桥接目录 |
|---|---|
| `~/.agents/skills` | `skills/` |
| `~/.agents/AGENTS.md` | `AGENTS.md` |
| `~/.dsh/cordis.patch.yml` | `dsh-home.patch.yml` |
| DSH Go 会话（单向镜像） | `sessions/` |

DSH Go 的会话在 `$DSH_HOME/sessions`（引擎私有目录），而 Magpie 的会话页读取的是自己的 `$DSH_HOME/sessions`——在 Android 上就是桥接家目录。Android 应用沙箱不允许 Magpie 直接读取 DSH Go 的私有目录，而共享存储的 FUSE 又不支持 DSH Go 会话持久化需要的文件锁与硬链接，所以会话必须有一份镜像；这是跨应用读取的硬限制，不是重复复制。插件在引擎启动时、会话目录变化时（实时监听）以及每 15 秒兜底，把真实会话**增量**镜像到桥接目录的 `sessions/`：

- 只镜像真正的对话会话（`session-*`）和它们的 UUID 子代理会话；mnemon 内部产生的 `session-*`/`mnemon-run-*`/`mnemon-task-*` 不镜像，避免污染 Magpie 会话列表。
- 会话文件是追加写入的 zstd 帧，已存在的镜像只复制新增尾部；源文件被重写/截断时整份重拷。实时监听只挂在要镜像的会话目录上，mnemon 内部目录不占监听资源。
- 镜像目录有自己的锁与状态文件，重复执行安全。
- 这是单向镜像：在 Magpie 里删除会话只删镜像，下次同步会从 DSH Go 原会话恢复；要删除请以 DSH Go 为准。Magpie 应用的会话页也会在删除入口标注这一点并阻止误删。

这三个链接位于 DSH Go 的私有数据里，卸载重装或清除数据后会丢失（桥接目录在共享存储上，不会丢）。插件在每次引擎启动时检查并补齐 / 修复这三个链接，也可以手动点「重建桥接」触发：

- **DSH Go 手机原生界面**：对话输入框上方的「重建桥接」胶囊。
- **Harness 网页界面（Web GUI）**：对话输入框左侧的「重建桥接」按钮，点击后结果通过底部浮动提示完整显示；在 **插件** 页打开 `dsh-magpie-bridge` 详情，还能看到三个链接的实时状态并重建。

插件只创建或替换指向 Magpie 桥的符号链接：已有的用户文件、目录或第三方链接一律保留，不会穿过符号链接父目录；DSH Go 内找不到桥接目录时只清理自有的失效链接。会话镜像只增删桥接目录 `sessions/` 下由它管理的 `session-*` / UUID 会话目录，不碰其他文件。

## 安装

1. 在 [Releases](https://github.com/T0X5/dsh-go-magpie-bridge/releases/latest) 下载 `dsh-magpie-bridge.tgz`。
2. 打开 DSH Go → **设置** → **插件** → **已安装** → **从本地导入**，选择这个 `.tgz`，确认安装。
3. 按提示**重启本机引擎**。
4. 如果对话里还没有 `mcp__magpie__*` 工具，**再重启一次引擎**：家目录补丁在引擎启动时读取，首次接桥在插件加载时完成，第二次启动才会加载 Magpie MCP 中枢。

> 已安装旧版（0.1.x）时，从本地导入同名插件可能被拒绝。请先在 **设置 → 插件 → 已安装** 卸载旧版，再导入新版并重启引擎；或者用下面的终端命令更新。

装好后刷新网页（或重启 DSH Go 引擎），网页端输入框左侧和插件详情页就会出现「重建桥接」。

也可以在 DSH Go 的 Ubuntu 终端里安装（路径按实际下载位置替换）：

```sh
dsh plugin --profile web add /sdcard/Download/dsh-magpie-bridge.tgz
```

装好后每次引擎启动自动接桥。Magpie 服务晚于 DSH Go 启动、或桥接目录刚刚生成时，点 **重建桥接** 即可立即补上链接（MCP 中枢仍需重启引擎后生效）。

## 网页端说明

插件的网页半侧通过 `dsh.client` 声明，只作用于 Harness Web GUI，不影响 DSH Go 原生界面。宿主半侧注册两条仅本机 owner 可访问的路由：

| 路由 | 方法 | 作用 |
|---|---|---|
| `/api/magpie-bridge/status` | `GET` | 只读检查三个链接的状态（不修改文件） |
| `/api/magpie-bridge/resync` | `POST` | 与原生「重建桥接」相同的 `syncBridge()` |

如果网页端没有出现按钮：确认插件版本为 0.2.2 或更高、已重启引擎并刷新页面；仍不显示时查看引擎日志中是否有 `dsh-magpie-bridge` 相关错误。

Magpie 会话页看不到 DSH 会话时，确认插件版本为 **0.3.1** 或更高、引擎已重启（会话镜像在引擎内运行）、Magpie 设置里已允许读取 DeepSeek Harness 的会话，并等待首轮镜像完成（首次可能复制数百 MB）。可在终端确认桥接目录下已出现 `Download/Magpie/dsh-go-home/sessions/`。实时监听不可用时会退回定时镜像，间隔可用环境变量 `MAGPIE_BRIDGE_SESSIONS_EVERY_MS` 调整。

## 手动接桥（不装插件）

在 DSH Go 的 Ubuntu 终端执行：

```sh
mkdir -p ~/.agents ~/.dsh
ln -sfn /sdcard/Download/Magpie/dsh-go-home/skills ~/.agents/skills
ln -sfn /sdcard/Download/Magpie/dsh-go-home/AGENTS.md ~/.agents/AGENTS.md
ln -sfn /sdcard/Download/Magpie/dsh-go-home/dsh-home.patch.yml ~/.dsh/cordis.patch.yml
```

使用 Debug 通道时把路径里的 `Magpie` 换成 `Magpie-debug`。手动接桥后同样需要重启 DSH Go 引擎。

## 卸载

DSH Go → 设置 → 插件 → 已安装 → 本插件 → 卸载，然后重启引擎。已经建立的链接会保留（继续使用 Magpie 时无需删除）；不再需要时可在终端手动删除这三个链接。

## 开发与验证

需要 Node 22+（DSH Go 自带 Node 即可）。

```sh
node --check client.js
node --test test/*.test.mjs
node "$DSH_HOME/skills/dsh-go-plugin/kit/bin/check.mjs" . --load --lang zh --app 0.5.0
```

- DSH 兼容范围：`0.2.x` / `0.3.x`（见 `package.json` 的 `engines.dsh`）。
- 不含任何依赖、构建脚本或网络访问；打包产物由 `npm pack` 生成。
- `lib/` 是宿主半侧（桥接逻辑、原生 action、网页路由），`client.js` 是网页半侧（输入框按钮、插件详情状态与重建按钮）。
- 上游 dsh-Go 功能建议 [issue #4715](https://github.com/ccch1mneyyy/dsh-Go/issues/4715)（启动时自动接桥）合并发布前，本插件是免手动重建链接的过渡方案。

## 许可

[MIT](LICENSE)
