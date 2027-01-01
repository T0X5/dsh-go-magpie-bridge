# dsh-magpie-bridge

让 **DSH Go** 在每次引擎启动时自动接上 **Magpie Android** 桥接的轻量插件。

Magpie 在共享存储维护桥接家目录 `Download/Magpie/dsh-go-home`（Debug 通道为 `Download/Magpie-debug/dsh-go-home`）。DSH Go 把下面三处链过去后，就能使用 Magpie 的资源库（指令 / 技能）和 Magpie MCP 中枢：

| DSH Go 内位置 | 指向桥接目录 |
|---|---|
| `~/.agents/skills` | `skills/` |
| `~/.agents/AGENTS.md` | `AGENTS.md` |
| `~/.dsh/cordis.patch.yml` | `dsh-home.patch.yml` |

这三个链接位于 DSH Go 的私有数据里，卸载重装或清除数据后会丢失（桥接目录在共享存储上，不会丢）。插件在每次引擎启动时检查并补齐 / 修复这三个链接，也可以在对话输入框上方点「重建桥接」手动触发。

插件只创建或替换指向 Magpie 桥的符号链接：已有的用户文件、目录或第三方链接一律保留，不会穿过符号链接父目录；DSH Go 内找不到桥接目录时只清理自有的失效链接。

## 安装

1. 在 [Releases](https://github.com/T0X5/dsh-go-magpie-bridge/releases/latest) 下载 `dsh-magpie-bridge.tgz`。
2. 打开 DSH Go → **设置** → **插件** → **已安装** → **从本地导入**，选择这个 `.tgz`，确认安装。
3. 按提示**重启本机引擎**。
4. 如果对话里还没有 `mcp__magpie__*` 工具，**再重启一次引擎**：家目录补丁在引擎启动时读取，首次接桥在插件加载时完成，第二次启动才会加载 Magpie MCP 中枢。

也可以在 DSH Go 的 Ubuntu 终端里安装（路径按实际下载位置替换）：

```sh
dsh plugin --profile web add /sdcard/Download/dsh-magpie-bridge.tgz
```

装好后每次引擎启动自动接桥。Magpie 服务晚于 DSH Go 启动、或桥接目录刚刚生成时，在对话输入框上方点 **重建桥接** 即可立即补上链接（MCP 中枢仍需重启引擎后生效）。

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
node --test test/*.test.mjs
node "$DSH_HOME/skills/dsh-go-plugin/kit/bin/check.mjs" . --load --lang zh --app 0.5.0
```

- DSH 兼容范围：`0.2.x` / `0.3.x`（见 `package.json` 的 `engines.dsh`）。
- 不含任何依赖、构建脚本或网络访问；打包产物由 `npm pack` 生成。
- 上游 dsh-Go 功能建议 [issue #4715](https://github.com/ccch1mneyyy/dsh-Go/issues/4715)（启动时自动接桥）合并发布前，本插件是免手动重建链接的过渡方案。

## 许可

[MIT](LICENSE)
