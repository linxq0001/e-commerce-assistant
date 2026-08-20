# Issue 跟踪：本地 Markdown

本仓库的 issue 和规格说明以 Markdown 文件形式存放在 `.scratch/`。

## 约定

- 每个功能使用一个目录：`.scratch/<feature-slug>/`
- 功能规格：`.scratch/<feature-slug>/spec.md`
- Ticket：`.scratch/<feature-slug>/issues/<NN>-<slug>.md`
- Ticket 从 `01` 开始编号，每个 ticket 单独使用一个文件。
- 在文件顶部附近用 `Status:` 记录 triage 状态。
- 在 `## Comments` 标题下追加讨论记录。

发布 issue 时，在 `.scratch/<feature-slug>/` 下创建对应文件。读取 ticket 时，直接读取用户引用的路径。

## Wayfinding 操作

- Map：`.scratch/<effort>/map.md`
- 子 ticket：`.scratch/<effort>/issues/NN-<slug>.md`
- 使用 `Type: research|prototype|grilling|task` 记录 ticket 类型。
- 使用 `Blocked by: NN, NN` 记录依赖关系。
- 领取任务时，将状态设为 `Status: claimed` 并立即保存。
- 完成任务时，添加 `## Answer`，将状态设为 `Status: resolved`，并向 map 追加上下文指针。

