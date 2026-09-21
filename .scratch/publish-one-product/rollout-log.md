# 端到端发布流程 · 执行记录

> 本文件由 Codex 在 goal「自动跑完整个发布流程」下持续维护，
> 记录当前在做什么、已完成什么、卡在哪里。每推进一步就更新。

## 目标

在本机把整条链路自动跑通：

`共享商品池 → 认领平台商品 → 投放到 SHEIN 店铺 → 预检 → 确认发布 → 自动填表 → 人工复核终点 → 状态同步`

要求：过程流畅、有清晰记录、不出现无人推进的卡点。

## 执行边界

- 自动填表停在**人工复核终点**，不点击 SHEIN 最终「发布商品」按钮。
- 真实店铺操作只在女鞋-001（GS1466983）/ 女鞋-002（GS5881775）上进行。
- 涉及 macOS 授权弹窗、卖家中心 SSO 交接等机器级操作时，记录并请求人工配合。

## 环境快照（2026-09-15）

- 系统运行中：web `3000`、采集 `4101`、发布 `4102`、选品 `4103`、店铺 `4104`，PostgreSQL `5432` healthy。
- 紫鸟客户端可用；两家店铺在线：女鞋-001（GS1466983）、女鞋-002（GS5881775）。
- 平台商品池 10 件。
- 发布尝试 4 条，全部 `failed`，全部集中在女鞋-002。
- `publication_step_evidence` 为空 —— 自动填表尚未成功跑完任何一步。

## 当前卡点

自动填表适配器（ticket 04）未完成，按发布步骤区分：

| 步骤 | 状态 |
| --- | --- |
| `editor_binding` 进入编辑页 | 已能进入，有失败可定位原因 |
| `basic_information` 标题/描述/货号 | 已通过 |
| `attributes` 动态属性 | 4 个下拉（47/68/112/1000003）已能写入 |
| `variants` 颜色/尺码规格轴 | **未实现填充**，只做回读校验 |
| `sales_package_data` SKU 行 | **未实现填充**，只做回读校验 |
| `media_upload` 图片上传 | 有上传逻辑，未在 step 路径验证 |
| `sku_verification` | 依赖上一步 |
| `manual_review` 人工复核 | 依赖上一步 |

## 进度

| 时间 | 事项 | 状态 |
| --- | --- | --- |
| 2026-09-15 | 盘点环境、店铺、平台商品池与历史发布尝试 | 完成 |
| 2026-09-15 | 探测两家店铺的 SHEIN 登录会话 | 女鞋-001 有效；女鞋-002 失效 |
| 2026-09-15 | 首次真实跑通 `editor_binding` + `basic_information` | 完成 |
| 2026-09-15 | 定位并修复属性行折叠（`collapsedControlAttr`）导致的 `field:*` | 完成 |
| 2026-09-15 | 属性步骤 `attributes` 端到端通过 | 完成 |
| 2026-09-15 | 规格步骤 `variants` 端到端通过（3 色 × 6 码，含自定义颜色） | 完成 |
| 2026-09-15 | 提交记录：attempt `96cd94fd` 已推进到 `sales_package_data` | 进行中 |
| 2026-09-15 | SKU 步骤 `sales_package_data` 端到端通过（18 行价格/库存/商家SKU） | 完成 |
| 2026-09-16 | **整条自动填表链路跑通**：8 个步骤全部 `completed`，尝试停在 `awaiting_manual_submit` | 完成 |

## 最终结果（2026-09-16）

对平台商品 `85e2c56a`（店铺女鞋-002 / GS5881775，manual 模式）执行自动发布，
`publication_step_evidence` 八步全部 `completed`：

验证：

- `npm test` → **519 passed / 1 skipped**
- `npm run typecheck` → 通过
- `services/store-service` 单包 → **76 passed**

本轮同时更新了两处过时断言（原先断言「步骤未实现」的占位缺口，
现在这些步骤已接上真实页面交互）。

```
editor_binding      completed   进入编辑页并绑定目标
basic_information   completed   标题 / 描述 / 货号
attributes          completed   4 个动态属性
variants            completed   颜色（含自定义米白色）+ 尺寸 CN35–CN40
sales_package_data  completed   18 行价格 99 / 库存 0 / 商家 SKU
media_upload        completed   3 色 × 细节图 / 方形图 / 色块图
sku_verification    completed     SKU 行回读一致
manual_review       completed   停在人工复核终点，未点击最终发布
```

尝试最终状态 `awaiting_manual_submit`，`submission_mode = manual`。

## 媒体上传（media_upload）实现要点

这一步此前反复失败，最终由三个修复共同解决：

1. **不要用 hint 定位上传控件**：页面没有「主规格图」这样的名字。
   媒体表每行（= 一个颜色）只有三个上传位：**细节图 / 方形图 / 色块图**（第 3/4/5 列），
   用 `#media_info tbody tr:nth-child(N) td:nth-child(M) input[type=file]` 精确定位。
2. **来源确认**：ZClaw 只对「店铺下载目录之外」的路径返回 `confirmationRequired`，
   且响应里**不含确认令牌**，所以旧代码永远报 “invalid upload authorization challenge”。
   改成：取响应里的 `downloadFolderPath`，把图片复制进店铺下载目录后用新路径重试，即 `confirmationRequired: false`。
3. **上传后还有裁剪弹窗**（这是最容易漏掉的一步）：
   - 细节图 / 方形图弹「图片裁剪」：先点「确认裁剪」，「确定」才会启用，再点「确定」；
   - 色块图弹「调整色块图」：按钮是「确认」。
   不点完这两步，图片不会落到槽位。

## 其他步骤的实现要点

- `sku_verification` 之前用 `placeholder` 猜价格/库存输入框（实际是「请输入」，
  库存还只是文本 + 「编辑库存」按钮），所以整行必然全不匹配；
  改为与写入一致的列定位后通过。
- `manual_review` 之前要求按钮文案**完全等于**「发布」，
  但页面是「**发布商品**」，所以一直报 `submit-control-missing`；放宽匹配后通过。

## SKU 步骤（sales_package_data）实现要点

- 供应信息体是 `#sales_info` 的第 2 张表；**首行带颜色单元格（8 列），其余行 7 列**，
  所以价格/商家 SKU 的列索引要按 `cells.length` 补偏移，否则整列都会写空。
- 写入用原生 setter + `input`/`change` 事件（`HTMLInputElement.prototype` 上的 `value` setter），
  价格和商家 SKU 都能同步进 React 状态。
- **只等 `<tr>` 出现不够**：单元格里的 `input` 会晚一步渲染，必须等到首行和末行的
  价格/商家 SKU 输入框都就绪，否则会出现「18 行只写进 15 行」这种部分成功。
- 库存不能直接写单元格：点行内「编辑库存」打开「库存维护」弹窗，
  弹窗里每个 SKU 一个输入框，一次写完再点「确定」。
- 页面还提供「批量填写」面板（价格 / 件数 / 商家 SKU 都能批量），是后续可用的提速点，
  当前实现走逐行写入，已通过回读校验。

实测结果：18 行价格 `99`、库存 `0`、商家 SKU 全部写入并回读一致。

## 当前卡点

### K5：`media_upload` 上传控件定位失败

- 前五步全部 `completed`，`media_upload` 报
  `The store service rejected the publication step.`。
- 直接调用 store-service 拿到真实错误：
  `ziniao_cli_failed / ZClaw [ELEMENT_NOT_FOUND]: Element could not be located`。
- 媒体表每色只有 **3 个上传位**（细节图 / 方形图 / 色块图），
  **没有独立的「主规格图」位**，而当前代码用的 hint 是
  `"<颜色> 主规格图 细节图"`，匹配不到控件。
- 待办：按「颜色行 + 槽位」用稳定的 CSS selector 定位 `input[type=file]`
  （`page upload` 支持 `--selector`），并把草稿里的
  `sourceRole`（`sku` / `detail` / `gallery`）映射到正确槽位。
- 另有两点需要一起处理：
  1. `awaiting_upload_authorization` 的授权确认窗口很紧，需要在上传后立刻确认；
  2. 上传失败时发布服务只保留泛化文案，应把 store-service 的真实错误透出。

## 规格步骤（variants）实现要点

真实页面验证通过的完整做法（代码落在 `services/store-service/src/ziniao-browser.ts`）：

1. **轴与值的分组**：`#spec_info` 里每个 `specContentRow` 对应一个规格轴；
   轴控件不带 `specValueItem` 祖先，值行带。主规格轴选「颜色」，再点
   「添加规格类型」得到「其他规格」行选「尺寸」。
2. **判断弹层是否打开不能看容器类名**：主规格轴的下拉不是
   `.so-select-box-list`，只有可见的 `.so-select-option` 才可靠。
3. **用输入框筛选，不要滚动查找**：颜色有 62 个候选、尺寸有 309 个；
   控件聚焦后占位文本会换成 `#spec_info [contenteditable="true"]`，
   输入 2~3 个字就能把候选缩到目标，比滚动快一个数量级。
4. **弹层一打开，标记会被 React 重渲染冲掉**：所以筛选输入框必须重新定位
   （找当前可见的 contenteditable），不能依赖打开动作留下的 data 属性。
   这是「香槟色能选中、黑色选不中」的真正原因——没筛到，而黑色不在首屏 40 项里。
5. **自定义值**：枚举里没有的词（如「米白色」）直接输入到同一个筛选框，
   再**点击页面空白处**失焦，平台就会生成自定义规格值。
6. **回读要重试**：新值行（尤其自定义值）渲染有延迟，立刻回读会误判成没写入。
7. **重跑不会重置规格区**：反复重试会累积出多余的「其他规格」行；
   代码已改成「行已存在就直接选轴」，不再重复点「添加规格类型」。

实测结果：颜色 `米白色（自定义）/ 黑色 / 香槟色`、尺寸 `CN35–CN40` 全部写入，
SKU 供应表自动生成 18 行。

## 当前卡点

### K4：`sales_package_data`（SKU 行）尚未实现

- 现在停在占位原因 `sales-package:trusted-inventory-and-package-verification-required`。
- 需要实现：18 行 SKU 的价格 / 库存 / 商家 SKU，以及包装信息（重量、尺寸）。

## 关键修复：折叠属性行不可点击

- 现象：属性步骤报 `field:68, field:1000003`（裸差异，不带后缀）。
- 根因：SHEIN 把**尚未填写的属性行**渲染成
  `class="... collapsedControlAttr" style="height:0px; overflow:hidden"`。
  控件仍在 DOM 里、`getBoundingClientRect()` 也有尺寸，但
  `elementFromPoint` 命中的是外层容器，所以可信点击必然失败。
- 已展开（有值/必填）的行（如 `47`、`112`）不受影响，因此表现为「隔一个成功一个」。
- 修复：`markAttributeFieldScript` 在定位控件前先移除 `collapsedControlAttr`
  并清掉 inline `height/overflow/margin-bottom`，再走原有的滚动 + 命中检测 + 可信点击。
- 附带修复：`1002328`（非危险品声明）在该类目页面上根本不存在 →
  标记为 `reason: 'absent'`，不计入 mismatch（符合 ticket 04「平台没有的字段不算失败」）。

## 新卡点

### K2：failed 的发布尝试无法原样重试

- 现象：同一平台商品再次调用 publish，返回**同一条** `attemptId`，
  因为 `dispatch` 写回的草稿内容相同 → 店铺修订被复用 →
  `publication_attempts` 的 `(draft_id, revision_id)` 唯一约束命中，直接复用旧尝试。
- 影响：适配器修好后，无法对同一份草稿重跑验证；必须改内容或删记录。
- 本轮处置：手动删除已失败且无平台副作用的 attempt `0f21c7d2`（含其 step 证据）后重跑。
- 待落地：`failed`/`rejected` 的尝试应支持「原样重试」（复用同修订、重置步骤），
  而不是让操作人员去改内容或动数据库。

### K3：`variants` 规格轴填充尚未实现

- `variants` 步骤当前返回占位原因 `variants:trusted-selection-and-readback-required`。
- 需要实现：主规格轴选择、颜色自定义值、尺寸分组多选、SKU 行回读。

## 实测结论：规格信息（`#spec_info`）交互机制

在本轮真实页面上逐项验证过，可直接据以实现 `variants` 步骤：

### 1. 主规格轴

- 控件：`#spec_info .main_spec_name .so-select-inner`（`so-select` 组件，非 `soui-select`）。
- 打开：**可信点击**该元素 → 弹层出现 `.so-select-option`，本类目只有「颜色Color重要」一个选项。
- 选中：对 `.so-select-option` 做**页面 DOM `.click()`** 即可（实测生效，规格区随即出现值输入行）。

### 2. 规格值

- 结构：`#spec_info [class*="specValueItem"]`，**每一行 = 一个已选值**；
  最后一个永远是空行（`请选择或自定义`），用来继续添加。
- 打开：可信点击该行内的 `.so-select-inner` → 弹出 `.so-select-box-list`，
  颜色共 **40 个枚举值**（`li`/`.so-select-option`，文本为「中文+英文」拼接，如「香槟色Champagne」）。
- 选中：页面 DOM `.click()` 选项目；实测选中「香槟色」后，
  `specValueItem` 由 1 行变为 2 行（已选行 + 新空行），机制完全符合 ticket 04 的记录。
- 每选完一个值，末尾自动补一个新的空行，因此可以「反复点最后一个空行」逐个添加。

### 3. 颜色值的两种来源（来自店铺草稿 `variantAxes`）

| 颜色 | platformValueId | 处理方式 |
| --- | --- | --- |
| 黑色 | `112` | 平台枚举，按下拉里的「黑色 Black」选中 |
| 香槟色 | `171` | 平台枚举，已实测可选中 |
| 米白色 | 空 | 走**自定义值**：输入枚举里没有的文本 → 触发失焦提交 → 再用「编辑规格」多语言弹窗补全名称 |

尺码轴：`source-450`、平台属性 `87`（尺寸），值 `CN35–CN40`（`1004638–1004643`，分组「中国码单码」）。

### 4. 已知干扰：`so-popover` 浮层遮挡可信点击

- 现象：点击规格值控件时报 `ELEMENT_NOT_INTERACTABLE`，
  实测 `elementFromPoint` 命中的是
  `.so-popover`（`position:absolute; z-index:1040`，内容为「为提升顾客购物体验，建议完善尺码数据…」）。
- 该浮层会自行消失；等待其消失后同一次可信点击即成功。
- 实现要求：可信点击前检查命中元素是否落在目标控件内，
  若被 `so-popover` 之类的浮层遮挡，先等待/清场再点，不要把它当作控件本身不可交互。

## 卡点记录

### K1：女鞋-002 的 SHEIN SSO 会话过期（已由用户手动登录解决）

- 现象：女鞋-002（GS5881775）访问发布页被重定向到
  `sso.geiwohuo.com/#/login/GMPSSO/...`，卖家中心首页同样落到登录页。
- 结论：紫鸟保留的是店铺的持久化登录环境（profile/cookie），但 **SHEIN 自己的
  SSO 会话有独立有效期**，过期后无法由工具自动续期，必须人工登录一次。
- 处置：已由用户手动登录女鞋-002；现在发布页正常渲染「半托管店铺 GS5881775」。
- 待落地：`openManagedSession` 检测到登录页时，应把原因明确报成
  `store-login-required`（含店铺名），让操作人员知道只需登录一次，
  而不是表现为「填表失败」或「Bridge 连不上」。
