# AgentOS

[![Desktop Build](https://github.com/xiaw1024/AgentOS/actions/workflows/build-desktop.yml/badge.svg)](https://github.com/xiaw1024/AgentOS/actions/workflows/build-desktop.yml)

AgentOS 是一个基于 OpenAI Agents SDK 的本地优先桌面 Agent 工作台。它把 Provider、Agent、团队、MCP、会话、工作区和计划任务集中到一个跨平台 Electron 应用中，并将运行数据保存在本机。

## 主要功能

- 配置 OpenAI 与 OpenAI-compatible Provider，支持 Responses API 和 Chat Completions API。
- 创建 Agent 与多 Agent 团队，组合 Hosted Tools、MCP 工具、handoff 和 agent-as-tool。
- 通过流式会话查看消息、工具调用、用量、运行状态与人工审批请求。
- 创建一次性或 Cron 计划任务，并跟踪运行结果。
- 使用 Docker 隔离工作区副本，检查变更后按文件同步回源目录，并支持撤销同步。
- 使用本地 SQLite 持久化数据，提供自动备份、手动备份、恢复、审计日志和运行诊断。
- 使用 Electron `safeStorage` 保护 API Key 等敏感信息；系统安全存储不可用时退化为仅当前会话保存。

## 技术栈

- Electron 43 + Electron Forge 7
- Vue 3 + TypeScript + Vite 8
- Pinia + Vue Router
- UnoCSS + Tailwind CSS 4 + reka-ui
- Bun 1.3.14
- OpenAI Agents SDK
- Node.js 内置 SQLite

## 环境要求

| 依赖 | 版本或说明 |
| --- | --- |
| Node.js | 24 |
| Bun | 1.3.14，与 `package.json#packageManager` 保持一致 |
| Docker | 可选；使用隔离工作区功能时需要 |
| Linux 打包工具 | 构建 `.deb` 时需要 `fakeroot` 和 `dpkg` |

在 Ubuntu/Debian 上安装 Linux 打包工具：

```bash
sudo apt-get update
sudo apt-get install -y fakeroot dpkg
```

## 快速开始

```bash
git clone https://github.com/xiaw1024/AgentOS.git
cd AgentOS
bun install --frozen-lockfile
bun run dev
```

首次使用建议按以下顺序配置：

1. 在“设置 → Provider”中填写 API 地址、API Key、默认模型及能力。
2. 在“Agents”中创建或调整 Agent，并绑定 Provider、模型与工具。
3. 如需多 Agent 协作，在“团队”中配置根 Agent 和协作关系。
4. 如需访问本地项目，在“工作区”中创建隔离副本，并确保 Docker 可用。
5. 返回“会话”创建对话。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 启动 Electron 开发环境 |
| `bun run typecheck` | 检查渲染进程与主进程 TypeScript |
| `bun run test` | 执行 Bun 测试与运行时冒烟检查 |
| `bun run package` | 打包当前平台的未安装应用 |
| `bun run make` | 生成当前平台的安装包 |
| `bun run make:win` | 在 Windows 上生成 x64 Squirrel 安装包 |

Windows 也可以使用仓库内置脚本完成依赖安装、检查、测试和打包：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1
```

## 三端构建产物

Electron Forge 只能在对应操作系统上可靠生成原生安装包，因此本地执行 `bun run make` 会构建当前平台，GitHub Actions 则分别使用 Windows、Linux 和 macOS runner。

| 平台 | 安装包 | 默认输出目录 |
| --- | --- | --- |
| Windows x64 | Squirrel `Setup.exe`、`.nupkg` | `out/make/squirrel.windows/x64/` |
| Linux x64 | Debian `.deb` | `out/make/deb/x64/` |
| macOS x64 | `.dmg` | `out/make/` |

当前构建未配置代码签名与 macOS notarization，因此系统可能显示“未知开发者”或类似安全提示。正式分发前应配置各平台签名凭据。

## GitHub Actions

工作流位于 `.github/workflows/build-desktop.yml`。

Pull Request 面向 `main` 时：

1. 安装锁定依赖并执行类型检查和测试。
2. 计算预期版本，分别构建 Windows x64、Linux x64、macOS x64 安装包。
3. 将安装包上传为临时 Actions artifacts，不创建 Release。

其他分支合并到 `main` 后：

1. 根据上一个 `v*` Release tag 之后的 Conventional Commits 计算下一个版本。
2. 将新版本临时写入各构建任务的 `package.json`，确保安装包与应用内版本一致。
3. 并行构建三端安装包；只有全部成功后才创建新的 GitHub Release。
4. 将三端安装包作为 Release assets 上传，并通过 GitHub Release Notes 自动展示合并的 PR、贡献者和完整变更链接。

自动版本规则：

| 提交内容 | 版本变化 | 示例 |
| --- | --- | --- |
| 包含 `BREAKING CHANGE` 或 `type!:` | 主版本 | `1.4.2 → 2.0.0` |
| 包含 `feat:` 或 `feat(scope):` | 次版本 | `1.4.2 → 1.5.0` |
| 其他提交，包括非 Conventional Commits | 修订版本 | `1.4.2 → 1.4.3` |

Release tag 是自动发布版本的事实来源。构建时会注入该版本，但不会由工作流向 `main` 追加版本提交，因此不会产生递归构建。首次自动发布没有历史 Release tag 时，以 `package.json` 中的 `0.1.0` 为计算基线。

## 本地数据与安全

- 数据目录由 Electron 的 `app.getPath('userData')` 决定。
- 主数据库文件为 `agentos.db`，自动备份保存在数据目录下的 `backups/database/`。
- 工作区副本保存在数据目录下的 `workspaces/`；`.git`、`node_modules`、构建产物和常见敏感文件不会复制进入工作区。
- API Key、MCP 环境变量和请求头通过操作系统安全存储加密后写入 `secrets.json`；无法获得持久安全存储时仅保留在进程内存中。
- 数据库备份不包含可直接使用的明文密钥。

## 项目结构

```text
.
├── .github/workflows/       # 三端持续集成与构建
├── scripts/                 # Electron Forge 启动、构建与冒烟脚本
├── src/main/                # Electron 主进程、IPC、安全存储、日志与备份
├── src/runtime/             # Agent 运行时、SQLite、调度器与工作区服务
├── src/renderer/            # Vue 渲染进程和界面
├── src/shared/              # 主进程与渲染进程共享契约
├── tests/                   # Bun 单元与集成测试
└── forge.config.ts          # Electron Forge 打包配置
```
