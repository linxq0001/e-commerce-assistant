# Repository Guidelines

## 项目结构与模块组织

本仓库采用 npm workspaces。目标架构正在收敛为云端模块化单体与单一本地出站 Agent：
- `apps/web/`：统一 Next.js 前端控制台（Hono RPC + TanStack Query + shadcn/ui + React Hook Form + Zod）
- `apps/api/`：云端 Hono 模块化单体后端（含 `collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics` 七大领域模块及 `platform` 队列协议）
- `apps/local-agent/`：本地 Mac 单进程出站执行节点（承载 1688/AliExpress/SHEIN 采集、紫鸟/CloakBrowser、ShopMell 自动化，仅通过标准 HTTPS Job API 与云端通信）
- `packages/contracts/`：前后端及本地 Agent 共享的 Zod Schema 与类型契约
- 过渡期内旧版 `services/*`、`packages/service-runtime/`、`packages/publishing-contracts/` 保留至全部迁移并回归验证完成后下线（见 `docs/adr/0024-consolidate-into-modular-monolith-and-local-agent.md`）。

每个部署单元的测试放在自身 `tests/` 并镜像对应 `src/`；跨部署验收测试放在根 `tests/`。架构决策记录在 `docs/adr/`，Agent 配置放在 `docs/agents/`。

生成文件、本地凭据、依赖目录和临时文件不应提交到版本控制。本地 issue 资料放在 `.scratch/<feature-slug>/`。

## 技术约束（不得擅自变更）

- 运行数据库固定为 PostgreSQL 18 单实例，由早期 7 个逻辑库收敛为单库下的 7 个领域 Schema（`collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics`）与 `platform` Schema（任务队列与节点心跳），使用 Drizzle ORM 与版本化迁移（见 `docs/adr/0019`、`docs/adr/0024`）。不得更换数据库产品；确需变更时先取得用户明确同意并新增 ADR。
- 仓库已彻底移除 SQLite 支持；运行态与 `npm test` 单元测试均直连 PostgreSQL 18。
- 生产与日常运行环境全部部署在线上服务器（SSH 别名 `eca-tokyo`，域名 `https://app.ecacloudlocal.dpdns.org`，线上 PostgreSQL 18 容器 `eca-postgres-postgres-1`），仓库根目录 `.env` 统一使用线上远程配置，不再使用本地 `127.0.0.1:5432` 数据库或本地服务配置；排查线上数据或 worker 状态时直接查询线上服务器，不得将本机残留数据库当作线上状态。

## 构建、测试与开发命令

- `npm run dev`：启动统一前端、七个微服务 API 和三个 worker（`collection`、`selection`、`publishing`）。
- `npm test`：运行完整测试套件。
- `npm run typecheck`：检查所有 workspace 的 TypeScript 类型。
- `npm run lint`：检查格式和静态分析规则。
- `npm run build`：生成八个可独立运行的部署产物（`web` 与七个微服务）。
- `npm run migrate:collection` / `migrate:selection` / `migrate:publishing` / `migrate:store` / `migrate:settlement` / `migrate:maintenance` / `migrate:logistics`：分别迁移对应服务数据库。

本文记录的命令必须能从仓库根目录运行。

## 编码风格与命名约定

遵循所选工具链配置的 formatter 和 linter，保持改动聚焦，不格式化无关文件。模块应小而职责单一。除非语言生态另有惯例，文件名使用 `kebab-case`，变量和函数使用 `camelCase`，类型和组件使用 `PascalCase`。

## 测试规范

每项行为变更或缺陷修复都应附带测试。测试文件命名为 `*.test.*`，并在 `tests/` 中镜像对应的 `src/` 结构。覆盖正常流程、重要边界和已复现的回归场景。目前没有数值化覆盖率门槛，应优先保证断言有效。

## Commit 与 Pull Request 规范

仓库尚无 Git 历史，无法推断既有约定。Commit 标题使用简洁的祈使句，例如 `Add product search endpoint`，每个 commit 只处理一个主题。Pull request 应说明变更内容、验证方式、关联的 issue 或 `.scratch/` ticket，以及配置影响；可见的 UI 变更应附截图。

## 交流语言

与用户交流时默认使用中文；代码、命令、文件名和必要的技术术语保留英文。

## Agent skills

### Issue tracker

处理、发布或查找 issue 时，使用 `.scratch/` 下的本地 Markdown 文件，并先阅读 `docs/agents/issue-tracker.md`。

### Triage labels

进行 issue 分类或更改 triage 状态时，使用五个默认规范标签，并先阅读 `docs/agents/triage-labels.md`。

### Domain docs

探索领域模型、命名概念或评估架构决策前，按单上下文布局读取 `docs/agents/domain.md`。


当用户要求处理 GitHub Issue（例如：“开发 Issue #12”）时，请按以下工作流自主执行：

## 1. 任务读取与环境准备
- 使用 `github` MCP 工具读取指定 Issue 的描述（严格对应 `.github/ISSUE_TEMPLATE/ai-feature-task.yml` 的 4 个部分）及最新评论。
- 检查 `git status`，确保工作区干净。从主分支拉取最新代码，创建新分支：
  - 新功能：`feat/issue-<编号>-<英文简述>`
  - 修复缺陷：`fix/issue-<编号>-<英文简述>`

## 2. 编码规范
- 严格按照 Issue 中的 **Target Files** 和 **Technical Specification** 修改代码，不改动无关文件。
- 保持函数简洁、类型安全（禁止新增 `any` 或跳过静态检查），为新增逻辑补充单元测试。

## 3. 沙盒验证门禁
在提交代码前，必须在终端工具中依次运行项目检查，失败则自动修复直到通过：
- Lint 检查（如 `npm run lint` / `ruff check`）
- 类型检查（如 `npm run typecheck` / `tsc --noEmit`）
- 单元测试（如 `npm test` / `pytest`）

## 4. 提交与创建 PR
- 使用 Conventional Commits 格式提交代码（如 `feat(export): add csv report export (#12)`）。
- 推送分支至远程仓库（注意：Codex 桌面端默认开启网络与推送审批，出现权限弹窗时等待用户点击 Approve）。
- 调用 `github` MCP 工具创建 Pull Request：
  - 标题与 Commit 一致。
  - 正文必须包含 `Closes #<Issue编号>`，并附上改动摘要与测试结果。

