# Repository Guidelines

## 项目结构与模块组织

本仓库目前是空白脚手架。实现代码统一放在 `src/`，测试放在 `tests/`，静态资源放在 `assets/`。测试目录应镜像源码路径，例如使用 `tests/catalog/search.test.ts` 测试 `src/catalog/search.ts`。架构决策记录在 `docs/adr/`，Agent 配置放在 `docs/agents/`。

生成文件、本地凭据、依赖目录和临时文件不应提交到版本控制。本地 issue 资料放在 `.scratch/<feature-slug>/`。

## 构建、测试与开发命令

仓库尚未配置构建系统或包清单。引入工具链时，应提供少量标准命令，并在同一次变更中更新本指南。若采用 Node.js，建议提供：

- `npm run dev`：启动本地开发服务器。
- `npm test`：运行完整测试套件。
- `npm run lint`：检查格式和静态分析规则。
- `npm run build`：生成可部署构建产物。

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

