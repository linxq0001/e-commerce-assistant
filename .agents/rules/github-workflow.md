---
trigger: model_decision
description: 当用户要求处理 GitHub Issue、基于 Issue 开发功能/修复缺陷或创建 Pull Request 时遵循的端到端开发与提 PR 规范。
---

# GitHub Issue 自动化开发与 PR 规范

当用户要求处理某个 GitHub Issue（例如：“开发 Issue #12”）时，严格按以下四个阶段执行：

## 阶段 1：读取与分支准备

1. 调用 `github` MCP 工具（`issue_read`）获取指定 Issue 的完整标题、正文、标签及评论。
2. 检查 `git status --short`，确认 `apps/`、`packages/`、`services/`、`tests/` 等正式代码目录干净无未提交改动（可忽略本地未跟踪的 `.scratch/`、`.codegraph/`、`outputs/`）。
3. 执行 `git fetch origin main`，基于 `origin/main` 创建语义化新分支：
   - 新功能：`feat/issue-<编号>-<简短英文描述>`
   - 修复缺陷：`fix/issue-<编号>-<简短英文描述>`

## 阶段 2：编码与项目规范

1. 严格遵循 Issue 中“技术实现方案”与“涉及文件”的约束，保持改动聚焦，避免修改或格式化无关文件。
2. **技术栈与硬性约束**（`e-commerce-assistant` npm workspaces monorepo）：
   - 运行环境为 Node >= 24、TypeScript 5.9、Next.js 16 / React 19、Vitest 4。
   - 运行数据库固定为 PostgreSQL 18 单实例多逻辑库（`collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics`）；严禁引入 SQLite 或更换数据库产品（确需变更须先取得用户明确同意并新增 ADR）。
3. **代码风格与命名约定**：
   - 文件名使用 `kebab-case`，变量和函数使用 `camelCase`，类型和组件使用 `PascalCase`。
   - 模块小而职责单一，核心逻辑补充清晰的 JSDoc / 注释。
   - 严格类型安全，禁止新增 `any` 类型或无故禁用 ESLint 规则。
4. **测试与提交边界**：
   - 每项行为变更或缺陷修复均需在对应部署单元的 `tests/`（镜像 `src/`，命名 `*.test.*`）补充单元测试；跨部署验收测试放根 `tests/`。
   - 严禁暂存或提交 `.scratch/`、`.env`、`config/*.json`、生成产物或数据库备份文件。

## 阶段 3：本地验证门禁 (Quality Gate)

在提交代码前，必须在仓库根目录依次运行以下检查，任一失败均需自行修复后再继续：

1. 代码格式与静态检查：`npm run lint`
2. TypeScript 类型检查：`npm run typecheck`
3. 自动化测试：`npm test`（直连 PostgreSQL 18）
4. 若涉及跨包契约、路由或构建配置变更，额外运行：`npm run build`
5. 若涉及数据库 schema 变更，先运行对应的迁移命令：
   `npm run migrate:<collection|selection|publishing|store|settlement|maintenance|logistics>`

## 阶段 4：提交与创建 Pull Request

1. 使用简洁祈使句的 Conventional Commits 提交代码（例如：`feat(selection): add csv export (#12)`），每个 commit 只处理一个主题。
2. 将本地分支推送至远程仓库：`git push -u origin <branch>`。
3. 调用 `github` MCP 工具（`create_pull_request`）向 `main` 创建 Pull Request：
   - **PR 标题**：与 Commit 保持一致，包含 Issue 编号。
   - **PR 正文**：必须包含 `Closes #<Issue编号>` 关键字以自动关联关闭 Issue，并附带变更摘要、本地验证结果（`lint` / `typecheck` / `test`）、配置或迁移影响说明（可见 UI 变更应附截图）。
4. 完成后，向用户返回 PR 链接及改动清单。
