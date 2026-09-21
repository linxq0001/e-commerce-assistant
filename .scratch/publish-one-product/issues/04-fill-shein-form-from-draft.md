# 04 — 按真实页面把店铺草稿填进 SHEIN 发布表单

Status: ready-for-agent

Type: task

## Problem

发布尝试已经能创建，但填表这一步在真实店铺上失败：`fillAndVerifyScript` 的定位策略与
SHEIN 发布页实际结构不符，回读结果是
`title, description, productCode, field:47, field:112, field:1000003, variant-option:*, sku-matrix, sku/price/inventory`
全部不一致。

修复前该脚本还会直接抛 `ReferenceError: verificationTargets is not defined`，
被紫鸟 Bridge 报成 `zclaw/CDP_ERROR`；发布服务只记录
`publication_form_failed` 且 `mismatchCount: 0`，真实原因不可见。

## Evidence

真实店铺 `GS5881775`、末级类目 `2859` 的页面实测（2026-09-14）：

- 属性字段：`[data-field-path="attr:112"]` 内是 `.merchant-ui-select.soui-select` 自定义下拉，
  不是原生 `select`；按 `name/id/data-field-id/标签` 匹配英文键的写法找不到。
- 标题：`.main_name` 内是「量词 / 品类词 / 季节」结构化输入，旧版单一输入框要先切回才会有。
- 描述：`textarea[placeholder="最多输入5000个字符"]`。
- 规格与供应表：`#spec_info` 的规格区、SKU 行与仓库/价格/库存输入要等主规格选定后才渲染。
- ZClaw 单次 `page exec` 有约 30 秒上限，超时会返回误导性的连接错误，长流程必须拆成多次调用。

## Scope

- 执行与回读顺序遵循 `06-publish-execution-checklist.md`：分步完成、保留证据，失败停在当前步骤，
  颜色/尺码等上游变化使相关检查失效。供应与包装优先走批量填写。
- 按真实 DOM 重写标题（含旧版切换）、描述、货号、动态属性、规格轴与规格值、SKU 行、
  价格库存和店铺发布配置的写入方式，使用页面真实的自定义控件交互。
- 回读校验沿用现有结构化差异格式，确保差异能指到字段或 SKU。
- 单次 `page exec` 必须远小于 30 秒；必要时按阶段拆成多次调用，每段自己回读。
- 平台商品池没有的字段（例如物流模板）不要当作填表失败。

## Acceptance Criteria

- [ ] 一件带颜色和尺码的真实女鞋草稿填入后 `verified: true`，没有 `field:*`、`variant-*`、`sku*` 差异。
- [ ] 填表后页面停在可人工复核状态，不点击最终发布。
- [ ] 任一字段写入失败时返回可定位的差异项，不返回空的 `mismatches`。
- [ ] 每段页面脚本在 25 秒内返回，超时前给出可重试的中间结果。
- [ ] 每步回读通过后才标记完成；填表完成条件覆盖 ticket 06 的全部发布前检查。
  任一未完成或失效项都不得报告为可提交；本 ticket 仍停在人工复核终点，不擅自点击发布。

## Progress

- 2026-09-14：`verificationTargets` 未声明导致的必抛已修；标题/描述/货号改为按页面结构定位
  （`.main_name input[placeholder*="150"]`、`textarea[placeholder*="5000"]`、`input[name="supplier_code"]`），
  并在填表前把结构化标题切回旧版：开关必须用 `page click`（可信鼠标事件），
  确认弹窗的「确定」用页面脚本点击，实测能切成功。真实发布尝试的差异项已从
  `title, description, productCode, …` 收敛为
  `field:47, field:68, field:112, field:1000003, variant-*, sku-matrix, sku/price/inventory`。
- 仍未完成：属性下拉、规格轴与规格值、SKU 行、媒体上传。

## Next steps（按依赖顺序）

1. 属性字段：`[data-field-path="attr:<id>"]` 内是 `.soui-select` 自定义下拉。需要
   `page click` 打开，再点文本匹配的选项；选项元素没有带平台值 ID 的 data 属性，
   所以要在店铺发布快照里带上 `optionLabels`（规则读取时已有），按文本匹配。
2. 规格轴：主规格（颜色）允许自定义值，草稿里已用 `platformValueSource: "custom"` 表达；
   填充时先点主规格轴，再对每个颜色值选择平台枚举或“自定义 + 来源颜色文本”。
3. SKU 行：规格选定后供应表才渲染，需要按店铺 SKU 定位行并填价格/库存/商家编码。
4. 每段用 `page exec` 只读定位 + `page click` 可信点击，确认单段 < 25 秒。

## Comments

- 2026-09-14（继续）：属性下拉的自动化机制已经打通，并接进了店铺适配器：
  - 弹层是虚拟列表，但**派发 `WheelEvent` + 设置 `scrollTop` + 派发 `scroll` 事件**可以让它渲染后续选项，
    「超纤皮革Microfiber Leather」就是这样渲染出来的。
  - 选项 `li` 上用**页面点击**（DOM `.click()`）即可选中，实测字段随即显示「超纤皮革」；
    打开弹层则必须用可信点击（`page click`），DOM 点击不会打开。
  - 目标选项的文本从组件自身 React props 的 `data`（含 `attribute_value_id`）按平台值 ID 取，
    不需要额外把 `optionLabels` 写进快照。
  - 选完之后弹层不会自动关闭，会挡住下一次可信点击；用一次落在 `.main_name` 上的中性可信点击可以收起。
  - 已实现：`navigateToEditorScript`（先稳定进入目标类目编辑页）、`fillAttributeFields`
    （每个字段：中性点击收弹层 → 标记控件 → 可信点击打开 → 滚动并选中 → 回读），
    并在 `fillAndVerifyScript` 里去掉了原来按字段 ID 猜控件的写法。
  - 仍未通过：在完整填表流程里四个属性仍报 `field:<id>`（标记或可信点击环节失败），
    单独手工验证时同样的步骤是成功的，说明差异出在流程中的页面状态（弹层/渲染时序）。
    下一步需要在这个流程里逐步打印每一步的返回值定位。
- 2026-09-14（再继续）：在流程里加了逐步日志，拿到确切失败点：
  - 四个字段的标记脚本都返回 `{"found":true}`（已 `scrollIntoView`）。
  - 失败出在可信点击：紫鸟 CLI 退出码 5，`68`/`1000003` 是「✗ 鼠标指令：发送失败」，
    `112` 是「✓ 鼠标指令：已发送」但仍退出 5（DOM 点击事件未观察到）。
  - 手工按同样步骤逐步执行时点击是成功的，因此差异在流程内的页面状态
    （可能的候选：前一步 `switchToLegacyTitle` 留下的浮层、属性区滚动后的布局位移、
    或上一次弹层关闭的时序）。下一步优先验证：点击前截图确认控件位置，
    或把属性填充改成「先关闭所有弹层 → 等待布局稳定 → 单字段单次点击」的更保守节奏。
- 2026-09-14（继续推进）：又验证并改掉了两处：
  - `page click` 落在 `.main_name` 上的"中性点击"在**新版标题模式**下会误触标题开关并弹出确认框，
    之后所有点击都失败——这正是前一版"四个字段全部 open-failed"的原因，已移除这段中性点击。
  - 对**选项目**做可信点击既会选中也会关闭弹层（实测 `openLists` 由 1 变 0），
    所以不再需要额外的关闭动作；改成了「标记控件 → 可信点击打开 → 滚动标记目标选项 → 可信点击选中 → 回读字段文本」。
  - 当前真实结果：`47`（跟底）已写入并回读为「坡跟」；`112` 点到了错误的选项
    （页面显示 EVA，目标应是超纤皮革）→ 说明滚动后位置漂移，可信点击落到了别的选项上；
    `68`/`1000003` 仍是 `open-failed`，即第一个字段成功之后，后续字段的可信点击打不开下拉。
  - 已加入点击重试（失败先等 700ms 再试，最多 3 次），仍不足以解决上述两个问题。

## Next steps

1. 后续字段 `open-failed`：确认选择第一个属性后页面是否出现残留浮层/遮罩，
   或该字段的可信点击是否被重渲染打断；必要时每次点击前重新回读控件位置。
2. 选项位置漂移：`scrollIntoView` 之后虚拟列表会重排，导致可信点击打到相邻选项；
   需要在点击前重新定位（例如先滚到目标附近再标记、或直接按选项序号定位后立即点击），
   并保留"回读不匹配就重试一次"的逻辑。

## Comments（2026-09-14 续）

- 2026-09-14（重大修正）：发布页其实是**分步向导**，不是一个长表单。
  顶部标签是 `div.soui-tabs-tab`：基础信息 / 属性信息 / 规格信息 / 媒体信息 / 供应及销售信息 / 其他信息；
  激活中的标签是蓝色 `rgb(25,122,250)` + 字重 500。之前的填表一直按单页处理，
  所以属性填充根本没在「属性信息」页上执行——这是"第二个字段打不开"的真正原因。
  已实现 `activateStepTab`（按标签文本定位，用可信点击切换；已在本步骤则跳过），
  填表顺序改为：基础信息 → 填标题/描述/货号 → 属性信息 → 填属性。
- 其他两处页面事实：
  - 普通属性在「展开所有属性」折叠区里，不展开就不渲染（这也是 `attr:68` 一开始点不到的原因之一）。
  - 页面底部有固定操作栏（发布商品 / 保存草稿），落在它下面的控件点不动；
    标记脚本已改为"滚到真正能命中控件的位置再标记"。
- 按用户提示改成**输入筛选**：SHEIN 的下拉支持直接输入内容筛掉无关项。
  实现为：标记下拉内的输入框 → `page input --text <平台值标签>` → 在筛选结果里标记唯一匹配项 → 可信点击。
  这比之前滚动虚拟列表准确得多。
- 当前进展：属性 `47`、`68` 已经能走到"选值"这一步；剩下的差异是选中环节
  （`field:112:no-match`、`field:…:select-failed`），即筛选后点击选项仍会被遮挡或命中不到，
  需要把"选项也在可点击位置"这条同样用滚动/重定位的方式补齐。
- 2026-09-14（继续）：把"滚到可命中位置再标记"用到**选项**上之后，差异变成了明确的
  `field:47/68/1000003:option-not-hittable` 和 `field:112:no-match`：
  - `option-not-hittable`：筛选后的候选 `li.soui-select-option` 已经找到，
    但按它中心点做 `elementFromPoint` 命中的不是这个选项，连续滚动 6 次仍未找到可命中位置。
    说明弹层本身或其祖先带 `pointer-events: none`（和字段控件同一类问题），
    或者弹层被底部固定操作栏覆盖。
  - `no-match`：输入筛选后没有产生与目标标签匹配的候选，可能是输入打进了显示框而不是筛选框
    （`page input --clear` 会先清空，可能把已选值一起清掉），需要在输入后确认弹层仍然打开且候选非空。
- 下一步候选做法：
  1. 打开弹层后**不输入**，直接在候选里按平台值 ID 对应的文本找（虚拟列表用滚动加载已验证可行）；
  2. 或者输入前先把页面滚到属性行位于视口上半部，避免弹层被底部操作栏覆盖；
  3. 若弹层祖先确实 `pointer-events: none`，改用页面点击（DOM `.click()` 对选项是有效的，
    之前手工验证过「超纤皮革」就是这样选中的）。
- 2026-09-14（突破）：按候选 3 改成**页面点击选项目**，并且把「标记 + 点击」合并到同一次
  `page exec` 里——分成两次调用时弹层会先自动关闭（表现为 `option-missing`）。
  实测结果：**属性 47 / 68 / 1000003 全部写入正确**：
  `47 = 坡跟`、`68 = 橡胶`、`1000003 = PU皮革`。
  另外确认筛选框可用：在 112 的下拉里输入「超纤」后候选只剩 `超纤皮革Microfiber Leather`。
- 仍剩一项：`field:112:no-match`。它已经带着上一次误点留下的值（页面显示「牛巴戈」），
  怀疑"已有值的下拉"里输入框就是显示值本身，筛选行为与空字段不同；
  下一步先清空该字段的值（或先处理无值字段再回头处理它），再走同一套筛选 + 页面点击。
- 2026-09-14（属性全部通过）：给"输入筛选"后面补了一拍等待（弹层重算候选需要时间）后，
  四个属性全部写入正确并回读通过：
  `47 = 坡跟`、`68 = 橡胶`、`112 = 超纤皮革`、`1000003 = PU皮革`。
  发布尝试的差异里 `field:*` 已经全部消失。
- 结论（属性填充的稳定做法）：
  1. 切到「属性信息」步骤（分步向导）；
  2. 普通属性需要先点「展开所有属性」；
  3. 用可信点击打开下拉（控件可能带 pointer-events: none，要标记真正可命中的元素）；
  4. 在同一个页面调用里完成"输入筛选 → 找到唯一候选 → 点击"，
     拆成两次调用弹层会先关闭（`option-missing`）；
  5. 输入取标签前两个字，输入后等约 700ms 再读候选；
  6. 回读字段显示文本确认写入。

- 用 `elementFromPoint` 验证了 `open-failed` 的原因方向：
  - `[data-field-path="attr:68"] .soui-select` 的 `getBoundingClientRect()` 是
    `x=1230 y=440 427×30`，`offsetParent` 存在；
  - 但在该矩形中心 `(1443, 455)` 上 `document.elementFromPoint` 返回的是外层
    `spmp_style__attributeContent--…` 容器，**不是这个下拉控件**，所以紫鸟 CLI 判定
    「鼠标指令：发送失败」（控件不可交互）。
  - 已改成"标记该点上真正可命中的元素（命中若在字段容器内就用它，否则退回 `.soui-select`）"，
    仍然 `open-failed`，说明那一刻该坐标上确实没有可命中的控件。
  - 相比之下第一个字段（跟底 47）每次都成功；因此更像是选择第一个属性之后，
    属性区的渲染/布局状态发生变化（面板重排、动画未结束或列表虚拟化重定位），
    使得后续字段测量到的矩形与实际可点击位置不一致。
- 待验证的具体做法：点击前用 `page screenshot` 对属性区取图核对实际位置；
  或在选中一个属性后重新加载/等待属性区稳定再继续下一个字段（每字段独立确认）。
- 页面当前值（人工核对用）：`47 = 坡跟`（正确），`112 = PP(聚丙烯)`（错误，应为超纤皮革）。

- 2026-09-14：属性下拉的实测结构（末级类目 2859、属性 112 鞋面材质）：
  - 打开后弹层 `.soui-select-picker-wrapper` 只渲染 10 个 `li.soui-select-option`
    （帆布/灯芯绒/棉/棉混纺/牛仔布/氨纶/织物/仿皮草/法兰绒/玻璃），
    底部有一个 `padding-top: 1084px` 的占位 div，`scrollHeight 1333 / clientHeight 250`。
  - 把该滚动容器滚到底（`page scroll --selector`，以及直接设置 `scrollTop`）都不会渲染出其余选项，
    因此不能靠滚动找到「超纤皮革 / Microfiber Leather」。
  - 选项 `li` 上没有任何带平台值 ID 的 data 属性，只能按文本匹配；
    规则里的 `optionLabels`（如 `"5930444": "超纤皮革 / Microfiber Leather"`）需要进入发布快照才能匹配。
  - 组件的 React props 里有完整数据：`data` 是 39 个平台值（`attribute_value_id/attribute_value/attribute_value_en`），
    `keygen === "attribute_value_id"`，并且有 `onChange` / `beforeChange`。
    但用 `onChange(id)`、`onChange({value, label})`、`onChange({target:{value}})`、`beforeChange(option)`
    试写都没有改变字段显示，payload 形状还需继续确认（或改用可信点击路径）。

## Notes

- 相关 ticket：`.scratch/shein-rule-driven-publishing/issues/03-fill-and-verify-shein-form.md`（已改回未完成）。
- 规则与规格轴读取见 `.scratch/publish-one-product/issues/02-read-publication-rule-variant-axes.md`。
- 平台侧流程、必填判定与坑见 `.scratch/publish-one-product/issues/05-shein-platform-publish-flow.md`。

## Comments（2026-09-14 晚：人工跑通一次发布）

- 在真实店铺 `GS5881775`（末级类目 `2859`）手工把一件女鞋填完并提交，作为写自动填表脚本的对照：
  颜色 `黑色 / 香槟色 / 米白色`（米白色走平台**自定义值**，多语言弹窗里中文简体改成完整「米白色」）、
  尺寸 `CN35–CN40`（平台「中国码单码」组）、18 行 价格 `99` / 商家SKU 按草稿对应 / 库存 **0**、
  包装 `500g + 30×20×12cm`、每色 3 张细节图 + 1 方形图 + 1 色块图（细节图首张自动成为主规格图）。
- 提交记录 `SPMPA420260914241701 / 241702 / 241704`（`2026/09/13 20:05:04`），状态已到 `待平台核价`；
  早期重复提交的 `216555 / 216557 / 216559` 已 `已归档`。
- 库存已按草稿的 `0` 提交（用的是「编辑库存」弹窗里的真实键入），不是中途用过的 `100`。
- 本 ticket 仍然指**适配器侧**的自动填表：`store-service` 的 `fillAndVerifyScript` 还停在
  「按字段 ID 猜控件」的阶段，上表这些行为尚未落进代码。

## 页面结构实测（2026-09-14，末级类目 2859，真实店铺 GS5881775）

人工把一件 3 色 × 6 码的女鞋填到「发布商品」之前，确认了下面这些可直接写进适配器的结构。

### 规格信息 `#spec_info`

- 主规格轴：`#spec_info .main_spec_name .so-select-inner`（`contenteditable` 输入框 + 下拉）。
  可信点击打开后，弹层是 `a.so-select-option`（不是 `li`），文案形如「尺寸 Size / 颜色 Color」。
- 轴值多选：`.specValues > .specValueItem`，**每一行 = 一个已选值**，末尾还有一个空行用来继续添加。
  空行是 `.specValues` 的倒数第二个子元素（最后一个是「调整顺序」），所以用
  `[class*="specValueItem"]:nth-last-child(2)` 定位；`:last-child` 取不到。
- 下拉筛选**可用输入法写入**：`contenteditable` 上派发 `InputEvent('input')` 即可触发组件过滤；
  也可以先给输入框打标记再用 `page input`（重渲染会清掉标记，所以两者要连着做）。
- 颜色轴走平台自定义值：输入枚举里没有的文本后，**在页面其他位置做一次可信点击**（弹层失焦）即提交为自定义值；
  之后用行内的「编辑规格」按钮打开「自定义属性值」多语言弹窗，把中文简体改成完整名称再点「确定」。
- 尺寸轴是**分组选择器**：左栏 `[class*=groupListItem--]` 分组（国际码 / 中国码单码 / 中国码双码 / 欧洲码…），
  右侧是 `label.so-select-option` 多选网格。目标值 `CN35–CN40` 在「中国码单码」组
  （规则快照里 `1004638–1004643`，`groupLabel = 中国码单码`）。
  ⚠️ 过滤是**按当前分组**生效的：没切组就输入 `CN35` 会得到「无数据」。

### 供应及销售信息 `#sales_info`

- `#sales_info` 里有 4 张表：`[0]` 供应信息表头、`[1]` 供应信息体（18 行 SKU）、
  `[2]` 包装信息表头、`[3]` 包装信息体（18 行）。
- 供应信息列（表头顺序）：`颜色 | 尺寸 | 价格(USD) | 库存 | 件数 | SKU图 | 商家SKU | 操作`；
  但每个颜色只有第一行带颜色单元格，后续行少一列，按 `cells.length >= 8` 判断是否要补偏移。
- 价格 = `tr.children[2].querySelector('input')`，商家SKU = `tr.children[6].querySelector('input')`，
  用 `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set` + `input/change` 事件写入，
  实测能同步进 React 状态（`__reactProps$.value` 一致）。
- 库存不能直接写：行内「编辑库存」按钮打开 `库存维护` 弹窗，弹窗里是每行一个 `input`（placeholder `请输入`）。
  **合成事件写值不生效**，必须用 `page input` 真输入；真实键入 `0` 可以保存
  （早期「0 不落库」是合成事件导致的误判，见 ticket 05）。
- 包装信息列：`颜色 | 尺寸 | 含包装重量(g) | 含包装尺寸(长/宽/高) | 包装类型`。

### 媒体信息 `#media_info`

- 表头：`颜色 | SKC标题（商详标题） | 细节图* | 方形图* | 色块图*`，另有 `主规格图*` 一列；
  每个颜色 3 个 `input[type=file]`（细节图/方形图/色块图），全页共 10 个 file input。
- 上传用 `page upload`：**文件在 `~/Documents` 下会先触发 macOS 的「文稿」目录授权弹窗**，
  该弹窗会把整个紫鸟浏览器卡死（CDP 全部超时），必须由用户点「允许」。
- 素材映射见 `.scratch/publish-one-product/media-upload-plan.md`（颜色 → 槽位 → 本地路径）。

### 后续（2026-09-14 晚更新）

- 上述 macOS「文稿」授权阻塞已解除，媒体上传、库存改为 0、提交发布全部完成。
- 平台侧流程、必填项判定与各类坑记在 `05-shein-platform-publish-flow.md`。

## Comments（2026-09-14 续：进入编辑器这一步落到代码里）

- 填表前一直"进不到编辑页"是这次的主线问题，已定位到三件事：
  1. **发布页是空白**：窗口停在卖家中心首页时 `store open --url` 不会导航已打开的窗口，
     只点「商品发布」得到的是空主体。现在 `fillAndVerify` 先判断是不是编辑器页，
     不是就显式 `page visit` 到 `sheinPublishingUrl`（与 `readRules` 同一做法）。
  2. **类目选择重写**：原来 `navigateToEditorScript` 按 `[data-category-id]` 找类目卡片，
     真实页面上不存在这个元素。现在把 `readRulesScript` 里实测可用的那套
     分类面板导航抽成 `publishingPagePrelude()` + `enterEditor()`，
     读规则与填表共用；`enterCategoryEditorScript()` 只做导航并回报失败点
     （`category-picker-missing` / `category-not-selected` / `store-login-required`）。
  3. **失败可定位**：进不到编辑页时返回 `category-editor:<reason>` 这一条差异，
     不再在分类页上比出十几条 `field:*` 假差异；发布调度台把这类原因译成中文，
     并提示"点一次「商品发布」完成登录交接"。
- 环境侧两条实测结论（写在这里省得下次重踩）：
  - `sellerhub.shein.com` 需要卖家中心做一次 SSO 交接。直接访问
    `https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list?externalSystem=spmp`
    在会话有效时能直接进类目页（12:52 实测成功），会话失效时会被送到
    `#/login/GMPSSO/...` 登录页（13:0x 实测）；这时必须先点一次「商品发布」。
  - **店铺窗口被外部以 headless 打开后，App 复用它时不会改回可见模式**：
    ZClaw 的"真鼠标"点击会因此失败（`ELEMENT_NOT_INTERACTABLE`），
    而 DOM `.click()` 仍可用——表现为"点了没反应"。排查时 `store close` 后重开会恢复可见。
    `openManagedSession` 只在进程内记模式，服务重启后丢状态，这是后续可以加固的点。
- 仍未完成：属性之后的规格轴、SKU 行、媒体上传（本 ticket 的主体验收项）。

- 2026-09-14（进编辑器打通后的第一次真实填表）：窗口停在类目页（`sso.geiwohuo.com/#/spmc/commodities-category/followsales-pro/list?auth_login_token=…`）时，
  `readPublishingPageState` 会识别为"已在分类面板"并跳过重复跳转，填表随之跑完整条链路（约 35 秒）：
  - **标题、描述、货号这次全部通过**，`title` / `description` / `productCode` 已从差异里消失。
  - 剩余差异：`field:68`、`field:106`（属性，本 ticket 之前记录四个属性都能写入，这次两个失败，
    属于属性下拉的时序抖动，需要按"每字段独立确认 + 重试"继续收敛）、
    `variant-value:source-3216:3216-1/8/9`（3 个颜色）、`variant-option:source-450:450-1…6`（6 个尺码）、
    `sku-matrix`（SKU 行）——即 Next steps 的第 2、3 步。
