# SHEIN US 女鞋商品发布表单实现规格

## 1. 文档目的

本文档描述 SHEIN 全球商家中心新增商品流程中需要采集、生成、校验和回填的数据，供 `store-service` 的浏览器适配器、`publishing-service` 的发布草稿以及 Web 草稿编辑器共同实现。

页面实测时间为 2026-09-12，环境为已登录的 SHEIN 美国本土半托管女鞋店。代表末级类目为：

```text
鞋子 > 女士鞋子 > 女士平底单鞋
categoryId = 1881
```

该类目只用于说明真实页面结构。属性、枚举、规格轴、图片限制、仓库和站点必须按“目标店铺 + 末级类目”在运行时读取，不能把本文示例硬编码为所有女鞋类目的规则。

本文遵守现有边界：

- `store-service` 唯一拥有店铺登录态、紫鸟绑定、页面定位和浏览器动作。
- `publishing-service` 拥有发布草稿、草稿修订、平台规则版本、店铺发布快照和发布尝试。
- 页面选择器不得进入发布服务的数据模型。
- 本项目固定使用旧版标题：单一英文文本输入，不使用新版结构化标题组件。
- 测试及初次接入默认停在人工终点，不自动点击 SHEIN 的“发布商品”。

## 2. 页面流程

用户给出的新增商品地址不会直接显示商品表单。未选择类目时，SHEIN 会先进入类目选择页：

```text
新增商品 URL
  -> 类目选择页
  -> 选择末级类目
  -> 可选品牌/系列
  -> 确认，下一步
  -> 商品编辑页
  -> 填写并回读验证
  -> 人工复核或受控提交
```

关键约束：

- 必须选择末级类目，不能只保存“鞋子”或“女士鞋子”。
- 发品审核通过后，页面提示商品分类不可修改。
- 错放类目可能造成流量降权、下架整改等违规处理。
- 页面提供关键词推荐、手动类目树和识图发品三种入口；自动化首期应使用确定的末级类目 ID，不依赖模糊推荐结果。
- 类目页的“品牌”和“系列”不是当前代表页面的强制项；没有可信品牌时必须使用平台正式的无品牌选项，不能把来源品牌直接提交。

## 3. 页面字段清单

### 3.1 类目选择页

| 字段/动作 | 控件 | 必填 | 填写方式 |
| --- | --- | --- | --- |
| 搜索关键词 | 文本 | 否 | 可输入商品关键词、描述或类目，仅用于推荐，不作为最终类目身份 |
| 识图发品图片 | 图片上传 | 否 | 可辅助识别类目；首期自动化不以识图结果代替已确认类目 |
| 目标平台类目 | 级联类目树 | 是 | 保存完整路径和末级 `categoryId`；代表值为 `3293 > 1745 > 1881` |
| 品牌 | 可搜索选择 | 条件必填 | 有授权品牌时选平台枚举；否则选择平台正式无品牌值 |
| 系列/标品 | 可搜索选择 | 否/随品牌联动 | 只保存平台返回的 ID，不创建猜测值 |
| 上新检测 | 按钮 | 否 | 规则辅助动作，不是发布必需数据 |
| 确认，下一步 | 按钮 | 是 | 末级类目确定后进入商品编辑页 |

### 3.2 基础信息

| 字段 | 页面状态 | 规则 | 建议数据来源 |
| --- | --- | --- | --- |
| 商品标题（英语） | 必填，旧版单一文本框 | 最多 150 字符；固定以旧模式填写 | AI 建议或人工；不得生成品牌、材质等未经证实事实 |
| 标题模式开关 | 开关 | 编辑页默认可能是新版；填写任何标题数据前切到旧版 | 页面适配器识别并切换 |
| 多语种标题 | 弹窗 | 当前显示 0/1 | 英语为主；其他语种单独存储，不拼入英语字段 |
| 商品描述（英语） | 文本域 | 页面显示最多 5000 字符 | 来源描述清洗、AI 建议或人工 |
| 多语种描述 | 平台弹窗 | 不属于本系统草稿范围 | 不生成、不保存、不校验，也不操作“多语种补充” |
| 商品品牌 | 自定义选择 | 条件必填 | 平台授权品牌 ID；无品牌发布使用平台正式值 |
| 货号 | 文本 | 必填 | 采集商品货号；商家自用且同一发布草稿中稳定 |
| 产地 | 可搜索选择 | 页面未标强制，但属于合规事实 | 仅来源证据或人工 |
| 商品 IP | 自定义选择 | 页面未标强制 | 仅选择已在平台 IP 管理中维护的记录 |

本项目不把新版的“量词、风格、细节、品类词、场合、季节、卖点”作为草稿字段。页面适配器必须先确认标题模式，再定位旧版的单一输入框：

```text
开关文案为“切回旧版标题”
  -> 点击开关
  -> 确认“切换后当前已填写信息将无法保存，需重新填写”
  -> 等待标题区重渲染
  -> 确认开关文案变为“切换新版标题”
  -> 定位 placeholder="最多输入150个字符" 的单一文本框
```

如果开关文案已经是“切换新版标题”，说明当前就是旧版，不再点击。模式切换必须发生在填写标题和其他基础信息之前，因为确认切换会清空当前已填写信息。旧版标题输入框实测没有稳定 `name/id`，不能只靠原生表单字段名定位。

### 3.3 商品属性

代表类目显示以下属性。页面把属性分成“必填”“重要”和普通属性三组。

#### 必填属性

| 中文名 | 英文名 | 特殊规则 |
| --- | --- | --- |
| 危险品分类 | Hazardous materials classification | 必须选择平台枚举；涉及比例时合计应为 100% |
| 鞋面材质 | Upper Material | 必须来自证据或人工；多材质比例合计应为 100% |

#### 重要属性

| 中文名 | 英文名 |
| --- | --- |
| 节日 | Festivals |
| 场合 | Occasion |
| 风格 | Style |
| 季节 | Season |
| 细节 | Details |
| 跟底 | Heels |

重要属性虽然不等同于必填，但页面计算“重要属性填写率”。草稿校验应把它们标为 `recommended`，Web 端应展示完整度，不应把它们伪装成提交硬错误。

#### 其他属性

| 中文名 | 英文名 | 备注 |
| --- | --- | --- |
| 系列 | Series | 与类目页系列可能联动 |
| 帮面缝制国 | Stitching | 合规事实，不允许 AI 推断 |
| 修整国 | Finishing | 合规事实，不允许 AI 推断 |
| 组装国 | Assembling | 合规事实，不允许 AI 推断 |
| 鞋垫次要材质 | Other Insole Material | 可为多选/比例型 |
| 内衬次要材质 | Other Lining Material | 可为多选/比例型 |
| 鞋底次要材质 | Other Outsole Material | 可为多选/比例型 |
| 鞋面次要材质 | Other Upper Material | 可为多选/比例型 |
| 敏感类别 | Hazard Category | 合规事实 |
| 内衬材质 | Lining Material | 材质比例按平台规则校验 |
| 类型 | Type | 平台枚举 |
| 鞋垫材质 | Insole Material | 材质比例按平台规则校验 |
| 电池使用方式 | Battery Usage Type | 不适用时也必须使用平台允许的“不适用”值，不能留猜测值 |
| 是否加绒 | Lined For Added Warmth | 平台枚举 |
| 尺寸大小 | Size Fit | 平台枚举 |
| 鞋尖 | Toe | 平台枚举 |
| 带子类型 | Strap Type | 平台枚举 |
| 鞋底材质 | Outsole Material | 材质比例按平台规则校验 |
| 闭合方式 | Closure Type | 平台枚举 |
| 成分 | Composition | 所有成分比例之和必须等于 100% |

实现要求：

- 属性身份使用平台 `attributeId`，中英文标签只用于显示。
- 枚举值使用平台 `valueId`，不能只保存中文或英文文本。
- 记录 `required | recommended | optional`，不能只有布尔型 `required`。
- 支持 `single-select`、`multi-select`、`ratio-list` 和条件显示。
- 字段值优先从 1688 采集商品的来源参数映射，并保存对应来源参数的 `evidenceRef`。
- 必填字段先尝试来源参数映射；来源缺失、含义不明确或无法转换成平台枚举时，标记为待人工补充。
- `recommended` 和 `optional` 字段仅在来源参数存在且能明确映射时写入；没有来源值时不创建草稿值，不填空字符串或默认值。
- 来源参数不能按中英文显示名称直接复制到平台；必须通过稳定内部语义或已确认映射转换为平台 `attributeId/valueId`。
- 页面支持“引用其他商品属性”，但自动化不能把另一个商品的合规事实静默复制到当前商品。

推荐的初始值生成顺序为：

```text
读取 SHEIN 当前类目字段规则
  -> 读取 1688 采集商品参数及证据
  -> 按稳定语义查找字段映射
  -> 将来源值转换为 SHEIN 平台枚举 ID 或合规文本
  -> 写入映射成功的字段并记录 collected + evidenceRef
  -> 必填字段映射失败：加入 needs_input
  -> 非必填字段映射失败或来源缺失：保持字段不存在
```

### 3.4 规格信息

页面实测规则：

- 最多添加 3 个销售属性。
- 主销售属性可以关联图片。
- 商品发布后规格不可随意修改。
- 当前类目主规格候选仅显示“颜色 Color”，并标为重要。
- 颜色值支持平台枚举和自定义；优先使用平台枚举 ID。
- 每选择一个颜色会生成一个 SKC，并继续生成该颜色下的 SKU 组合。
- 页面通过“添加规格类型”增加其他规格；该按钮不是规格类型下拉框本身。
- 点击“添加规格类型”后会新增一行“其他规格”，先在规格类型下拉选择“尺寸 Size”，再在规格值下拉选择尺码。
- 当前类目实测可选规格类型为“尺寸 Size”和“颜色 Color”；颜色已作为主规格时，在其他规格下拉中会禁用，不能重复选择。
- 尺码下拉提供国际码、中国码、欧洲码、美国码、巴西码、英国码、墨西哥码、均码和其他等码制入口；具体码制和值必须运行时读取。
- 规格值可调整顺序；顺序影响页面展示，应持久化 `position`。

颜色下拉实测包含 Black、White、Beige、Brown、Pink、Red、Blue、Multicolor 等平台颜色枚举，但列表为虚拟滚动且可能变化，禁止在代码中维护静态颜色全集。

添加尺寸的页面动作顺序为：

```text
确认主规格“颜色”及至少一个颜色值
  -> 点击“添加规格类型”
  -> 等待“其他规格”空行出现
  -> 打开该行的规格类型下拉
  -> 按平台规格轴 ID 选择“尺寸 Size”
  -> 等待该行规格值下拉重渲染
  -> 选择目标码制下的一个或多个尺码值 ID
  -> 回读“颜色 × 尺寸”组合及生成的 SKU 行
```

自动化不能根据页面中第几个下拉框判断它是“尺寸”。应先在“其他规格”行读取规格类型枚举并匹配平台轴 ID，再读取该轴对应的值。点击“添加规格类型”后如果没有出现新行，应返回 `additional_sales_axis_unavailable`；目标“尺寸”不在枚举中时返回 `size_axis_unavailable`，不得把自由文本伪装成平台尺码。

产品尺码表是推荐信息，不是当前页面硬性必填。代表类目显示的动态测量列包括：

- 掌围（cm）
- 可穿脚长（cm）
- 鞋内长（cm）
- 筒高（cm）
- 鞋台高（cm）
- 腿围（cm）
- 鞋跟高度（cm）

这些列来自类目/尺码模板，代码必须按规则返回的列定义渲染，不能为所有鞋类固定七列。

### 3.5 媒体信息

旧版图片区在选择主规格值后按 SKC 展开：

| 字段 | 作用 | 页面提示/约束 |
| --- | --- | --- |
| 主规格图 | 每个颜色的主展示 | 必填区；背景简洁、突出商品卖点、高清大图 |
| SKC 标题（商详标题） | 每个颜色的展示标题 | 支持多语种补充 |
| 细节图 | 商品细节 | 页面要求高清大图 |
| 方形图 | 方形展示位 | 页面要求高清大图 |
| 色块图 | 颜色识别 | 应与颜色规格一一对应 |
| SKU 图 | 供应表 SKU 图 | 支持 JPEG、PNG、GIF，可批量上传 |
| 商品视频 | 商品级视频 | 可选；页面提示优质视频可能提升销量 |

发布草稿按颜色 `colorValueId` 形成 SKC 图片组。每组整体对应“主规格图”的一行，组内所有同色图片依次上传到该行的“细节图”槽位。初次生成草稿时保留来源图片顺序；用户可在草稿中删除不需要发布的图片并调整组内顺序，保存后的图片清单和顺序是实际发布依据。每个颜色组至少保留一张图片，不同颜色不得混传到同一行。

媒体颜色分类完成后，发布服务按 SKC 额外生成两张上传图，店铺上传优先用它们填“方形图”和“色块图”：

- 方形图取自该颜色的图片，优先穿戴/上脚场景，其次商品主图，裁成 1:1；没有可用来源时仍按来源图片兜底。
- 色块图是该颜色主规格图的主体颜色生成的 80x80 纯色图；取不到主体颜色时改用主规格图缩成的 80x80 方图。

生成图随发布草稿修订保存，人工保存草稿不会丢掉它们；运营删空某个颜色的来源图片后，该颜色连同生成图一起不再上传。

页面提供“新版图片上传”。点击后会明确提示：新版支持商品轮播图（SPU 图）及 SKU 图，切换后无法返回旧版上传样式。自动化不得在规则探测阶段确认该切换；只有发布草稿明确记录媒体模板版本时才能切换。

图片最小尺寸、最大数量、单文件大小和视频限制在当前静态正文中没有完整展示，必须从媒体配置或上传控件规则中动态读取。未读取到时应阻止自动发布，而不是使用猜测默认值。

### 3.6 供应及销售信息

选择颜色后，页面按 SKC/SKU 生成供应表：

| 字段 | 层级 | 必填 | 规则 |
| --- | --- | --- | --- |
| 价格 | SKU | 是 | 当前站点币种为 USD；使用十进制定点数，具体范围和小数位动态读取 |
| 库存 | SKU × 仓库 | 是 | 通过“编辑库存”维护；不得继承来源库存 |
| 件数类型 | SKU | 否/动态 | 平台枚举 |
| 件数数量 | SKU | 否/动态 | 正数；与件数类型、单位联动 |
| 件数单位 | SKU | 否/动态 | 平台枚举 |
| SKU 图 | SKU | 页面未显示强制标记 | 与颜色/尺码组合关联 |
| 商家 SKU | SKU | 业务上必须稳定 | 使用店铺 SKU；首次提交后锁定 |
| 仓库 | SKU | 是 | 当前店铺仓库枚举，不能硬编码测试店铺观察值 |

页面支持按规格筛选后批量填写，也支持不筛选时填写全部 SKU。业务模型仍应保存每个 SKU 的最终值，不能只保存一次批量操作。

### 3.7 包装信息

| 字段 | 层级 | 必填状态 | 规则 |
| --- | --- | --- | --- |
| 含包装重量 | SKU/SKC 行 | 页面标记必填 | 单位固定显示为 g；必须为正数 |
| 包装长度 | SKU/SKC 行 | 动态 | 最长边，正数 |
| 包装宽度 | SKU/SKC 行 | 动态 | 次长边，正数且不大于长度 |
| 包装高度 | SKU/SKC 行 | 动态 | 最短边，正数且不大于宽度 |
| 尺寸单位 | SKU/SKC 行 | 与三边联动 | 选择平台枚举，例如 cm；不得猜测默认 |
| 包装类型 | SKU/SKC 行 | 动态 | 选择平台枚举 |

页面支持按规格筛选批量填写。若填写尺寸，则应本地校验 `length >= width >= height > 0`，同时保留平台最终校验结果。

### 3.8 站点和其他信息

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| 上架站点 | 是 | 当前只显示美国站且默认勾选；仍保存平台站点 ID，不保存中文名作为身份 |
| 首次上架日期 | 页面未标强制 | 当前代表页面未显示可填写控件，按平台规则条件渲染 |
| 资质信息 | 已迁移 | 页面提示此模块即将下线，商品发布后前往合规中心上传 |
| 参考产品链接 | 否 | 必须为合法 URL；用于采购/价格证据，不作为商品描述 |
| 供货价截图 | 否 | 与参考链接关联，属于证据媒体，不是商品展示图 |

## 4. 建议的代码数据模型

下面的 TypeScript 结构用于说明边界，不要求逐字复制。核心要求是业务数据与页面定位分离。

```ts
type RequirementLevel = "required" | "recommended" | "optional";
type FieldControl =
  | "text"
  | "textarea"
  | "single-select"
  | "multi-select"
  | "ratio-list"
  | "boolean"
  | "number"
  | "date"
  | "media";

interface PlatformOption {
  id: string;
  label: string;
  labelEn?: string;
  position?: number;
}

interface PlatformFieldRule {
  id: string;
  section: "basic" | "attribute" | "spec" | "media" | "supply" | "package" | "site" | "other";
  scope: "product" | "skc" | "sku" | "sku-warehouse";
  label: string;
  labelEn?: string;
  control: FieldControl;
  requirement: RequirementLevel;
  options?: PlatformOption[];
  constraints?: {
    minLength?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    step?: number;
    pattern?: string;
    ratioTotal?: number;
    maximumSelections?: number;
    acceptedMimeTypes?: string[];
    minimumWidth?: number;
    minimumHeight?: number;
    maximumFiles?: number;
  };
  conditions?: Array<{
    fieldId: string;
    operator: "equals" | "includes" | "present";
    value?: string;
  }>;
}

interface SheinPublishingRules {
  parserVersion: string;
  fetchedAt: string;
  storeId: string;
  category: {
    id: string;
    path: Array<{ id: string; label: string }>;
  };
  fields: PlatformFieldRule[];
  salesAxes: Array<{
    id: string;
    label: string;
    requirement: RequirementLevel;
    isMainAllowed: boolean;
    supportsImages: boolean;
    options: PlatformOption[];
  }>;
  measurementColumns: PlatformFieldRule[];
  sites: PlatformOption[];
  warehouses: PlatformOption[];
  titleMode: "legacy";
  mediaTemplate: "legacy" | "new";
}

interface RuleBoundValue<T> {
  value: T;
  source: "collected" | "platform-rule" | "ai-suggestion" | "human";
  evidenceRef?: string;
}

interface SheinListingDraft {
  ruleVersionId: string;
  categoryId: string;
  title: {
    language: "en";
    mode: "legacy";
    value: RuleBoundValue<string>;
  };
  description: RuleBoundValue<string>;
  productCode: RuleBoundValue<string>;
  brandOptionId?: RuleBoundValue<string>;
  originOptionId?: RuleBoundValue<string>;
  productIpId?: RuleBoundValue<string>;
  dynamicFields: Partial<Record<string, RuleBoundValue<string | string[] | Array<{ optionId: string; ratio: number }>>>>;
  salesAxes: Array<{
    axisId: string;
    isMain: boolean;
    values: Array<{ optionId: string; customLabel?: string; position: number }>;
  }>;
  skus: Array<{
    combination: Array<{ axisId: string; optionId: string }>;
    storeSku: string;
    price: { currency: "USD"; amount: string };
    inventoryByWarehouse: Record<string, number>;
    piece?: { typeId: string; quantity: number; unitId: string };
    package: {
      weightGrams: number;
      length?: number;
      width?: number;
      height?: number;
      sizeUnitId?: string;
      packageTypeId?: string;
    };
  }>;
  media: Array<{
    assetRef: string;
    role: "spu-carousel" | "main-spec" | "detail" | "square" | "swatch" | "sku" | "video" | "evidence";
    colorValueId?: string;
    skuKey?: string;
    position: number;
  }>;
  siteIds: string[];
  referenceLinks?: Array<{ url: string; screenshotAssetRef?: string }>;
}
```

## 5. 最小校验规则

草稿在打开浏览器前至少应完成以下校验：

```ts
function validateDraft(draft: SheinListingDraft, rules: SheinPublishingRules): string[] {
  const errors: string[] = [];

  if (draft.ruleVersionId !== currentRuleVersionId(rules)) errors.push("stale_rule_version");
  if (draft.categoryId !== rules.category.id) errors.push("category_mismatch");
  if (draft.title.mode !== "legacy") errors.push("unsupported_title_mode");
  if (!draft.title.value.value.trim()) errors.push("title_required");
  if (draft.title.value.value.length > 150) errors.push("title_too_long");
  if (draft.description.value.length > 5000) errors.push("description_too_long");
  if (!draft.productCode.value.trim()) errors.push("product_code_required");
  if (!draft.siteIds.length) errors.push("publish_site_required");
  if (!draft.salesAxes.some((axis) => axis.isMain && axis.values.length)) errors.push("main_sales_axis_required");
  if (draft.salesAxes.length > 3) errors.push("too_many_sales_axes");

  for (const rule of rules.fields.filter((field) => field.requirement === "required")) {
    if (!hasRuleValue(draft, rule)) errors.push(`field_required:${rule.id}`);
  }
  for (const [fieldId, field] of Object.entries(draft.dynamicFields)) {
    const value = field.value;
    if (Array.isArray(value) && value.length && typeof value[0] === "object") {
      const total = (value as Array<{ ratio: number }>).reduce((sum, item) => sum + item.ratio, 0);
      if (rules.fields.find((rule) => rule.id === fieldId)?.constraints?.ratioTotal === 100 && total !== 100) {
        errors.push(`ratio_total:${fieldId}`);
      }
    }
  }
  for (const sku of draft.skus) {
    if (!sku.storeSku.trim()) errors.push("store_sku_required");
    if (!isPositiveMoney(sku.price.amount)) errors.push(`price_invalid:${sku.storeSku}`);
    if (!hasRequiredInventory(sku.inventoryByWarehouse)) errors.push(`inventory_required:${sku.storeSku}`);
    if (!(sku.package.weightGrams > 0)) errors.push(`package_weight_required:${sku.storeSku}`);
    if (sku.package.length != null && sku.package.width != null && sku.package.height != null &&
        !(sku.package.length >= sku.package.width && sku.package.width >= sku.package.height && sku.package.height > 0)) {
      errors.push(`package_dimensions_invalid:${sku.storeSku}`);
    }
  }
  return errors;
}
```

此外必须执行以下安全规则：

- 材质、危险品、产地、认证、品牌和生产国家只能来自证据或人工，不接受纯 AI 建议直接成为已确认值。
- 非必填动态字段缺失不是草稿错误；只有平台规则标记为必填且条件生效的字段缺失时才阻止发布。
- 来源参数存在但无法唯一映射到平台枚举时，不自动选取最相似项，保留未填写并提示人工确认。
- SKU 笛卡尔积必须与规格轴组合完全一致，不能缺行或重复。
- `storeSku` 首次提交前可编辑，进入店铺发布快照后固定。
- 价格使用字符串/十进制定点数，不使用 JavaScript 浮点数做金额持久化。
- 来源库存不能直接映射为发布库存。
- 图片必须是采集服务保存并验证的本地资源；上传后的平台媒体身份属于目标店铺。

## 6. 规则读取与页面自动化策略

### 6.1 不要依赖原生表单扫描

实测页面大量使用 Shineout/SHEIN 自定义控件：

- 多数属性和规格选择器内部是文本 `<input>` 或可聚焦 `<div>`，没有稳定业务 `name/id`。
- 新版标题是多个组件；切到旧版后才出现单一文本框，但该文本框没有稳定 `name/id`。
- 颜色选项在虚拟滚动列表中，未滚动项可能不在 DOM。
- SKU、包装和媒体区只有在选择主规格值后才生成。
- 页面生成的 `data-id`、随机 DOM ID 和带 hash 的 CSS 类只在当前渲染中有效。

因此，当前只扫描 `input,textarea,select,[contenteditable]`，再要求元素具有 `data-field-id/name/id` 的规则读取实现会漏掉核心字段。相关实现位置：

- `services/store-service/src/ziniao-browser.ts` 的 `readRulesScript`
- `services/store-service/src/store-browser.ts` 的 `extractSheinRules`

推荐解析层级：

1. 先确定页面身份、目标店铺身份和已选末级类目。
2. 按稳定区块语义解析 `.main_name`、`.supplier_code`、`.product_attribute`、`#spec_info`、`#media_info`、`.supplier_info`、`.package_info`、`.publish_site`。
3. 在每个商品属性 form item 内从标签、必填 class、分组标题和自定义 select 容器推导规则。
4. 可信点击自定义下拉，等待选项渲染；从选项的业务 ID/请求响应读取枚举，不使用下标作为身份。
5. 选择主规格和至少一个临时规格值后，再读取动态生成的媒体、SKU、包装和站点规则。
6. 读取完成后丢弃临时草稿页面，不保存也不提交。
7. 规范化结果做内容摘要；相同内容复用平台规则版本，变化时新建版本。

页面定位细节只保留在对应浏览器适配器。发布服务只接收规范化规则。

### 6.2 建议的浏览器动作顺序

```text
connect and verify store
  -> open exact add-product URL
  -> ensure category-selection page or editor page
  -> select category path by IDs
  -> confirm next
  -> verify selected category text/ID
  -> read rule set
  -> compare draft rule version
  -> switch to legacy title mode and verify the switch label
  -> fill the single English title input and description
  -> fill brand/product code/origin/IP
  -> fill required attributes
  -> fill recommended and optional attributes
  -> configure main axis and at least one main-axis value
  -> click add-spec-type for every requested additional axis
  -> select each additional axis (for example Size) and its ordered values by platform IDs
  -> verify generated SKC/SKU rows
  -> upload and associate media
  -> fill price, inventory and store SKU
  -> fill package data
  -> select sites and reference data
  -> wait for platform validation
  -> read back critical values
  -> stop at awaiting_manual_submit, or submit only after explicit authorized mode
```

任何页面导航、刷新或明显重渲染后，都必须重新定位控件。不得复用旧的临时 ref、随机 `data-id` 或位置索引。

### 6.3 回读验证键

不一致项应能定位到业务字段：

```text
category
title
description
productCode
field:<attributeId>
axis:<axisId>
axis-value:<axisId>:<valueId>
media:<assetRef>
media-color:<assetRef>:<colorValueId>
price:<storeSku>
inventory:<storeSku>:<warehouseId>
package-weight:<storeSku>
package-size:<storeSku>
site:<siteId>
```

不能只返回 `verified: false`，也不能仅验证输入动作已触发；必须比较页面最终显示/内部接受值与不可变店铺发布快照。

## 7. 实测到的页面配置请求

以下为页面加载时观察到的内部请求路径，可用于定位配置来源和编写网络夹具。它们不是公开 OpenAPI，不能由发布服务直接调用，也不能作为长期稳定契约。

| 请求路径后缀 | 推测用途 |
| --- | --- |
| `spmp/supplier/query_category_tree` | 类目树 |
| `spmp/supplier/query_top_category` | 一级类目 |
| `spmp/supplier/query_brand_list` | 可用品牌 |
| `standard/product/apply/template_by_category` | 类目标品/系列模板 |
| `spmp/product/get_all_category` | 商品编辑页类目数据 |
| `spmp/product/publish/config/query_product_name_length_config` | 标题长度规则 |
| `spmp/config/query_product_name_fill_in_tips` | 标题填写提示 |
| `spmp/product/publish/config/query_media_upload_config_combine` | 图片/视频上传规则 |
| `spmp/supplier/query_site_list` | 上架站点 |
| `spmp/supplier/query_sale_attribute_template` | 销售规格轴及值 |
| `spmp/product/publish/config/query_publish_page_configs` | 发布页整体配置 |
| `spmp/attribute/query_attribute_multi` | 类目动态属性及枚举 |
| `spmp/attribute/query_custom_attribute_filling_spec` | 自定义属性填写规则 |
| `spmp/product/query_size_recommend_attr_config` | 尺码推荐属性 |
| `spmp/size_template/query_size_template` | 尺码表模板 |
| `spmp/inventory/query_merchant_warehouse` | 店铺仓库 |
| `spmp/product/publish/assist/query_origin_info` | 产地枚举 |
| `spmp/supplier/list_available_ip_characters` | 商品 IP 列表 |
| `spmp/product/publish/config/query_rule_config_combine` | 组合校验规则 |
| `spmp/product/publish/config/query_process_flow` | 发布流程配置 |

推荐由 `store-service` 在浏览器会话内观察/解析这些响应，转换为稳定的 `SheinPublishingRules`；`publishing-service` 不持有 Cookie、请求头或私有接口调用能力。

## 8. 服务接口映射

现有接口边界可以继续使用：

| 接口 | 职责 |
| --- | --- |
| `POST /v1/stores/{storeId}/rules` | 打开真实页面、选择类目、读取并规范化规则 |
| `POST /v1/stores/{storeId}/publication-form` | 接收不可变店铺发布快照，填表并回读 |
| `POST /v1/stores/{storeId}/publication-submit` | 仅在提交模式允许且提交前二次回读通过时点击发布 |
| `POST /v1/stores/{storeId}/publication-status` | 主动同步平台处理中、已发布、审核拒绝或结果未知 |

`rules` 响应至少应包含：

```json
{
  "parserVersion": "shein-women-shoes-ziniao-3",
  "categories": [{
    "id": "1881",
    "label": "鞋子>女士鞋子>女士平底单鞋",
    "path": [
      { "label": "鞋子" },
      { "label": "女士鞋子" },
      { "id": "1881", "label": "女士平底单鞋" }
    ]
  }],
  "title": { "mode": "legacy", "language": "en", "maxLength": 150 },
  "fields": [],
  "variantAxes": [],
  "variantAxisLimit": 3
}
```

父级类目 ID 在当前编辑页 DOM 中没有可靠暴露，因此运行时响应只承诺末级类目 ID，不能把实测的
`3293/1745` 静态写入其他类目。示例中的空数组必须由真实页面规则填充；读取失败应返回稳定错误，
不能回退到静态模板继续发布。

截至 2026-09-12，`shein-women-shoes-ziniao-3` 已在 `女鞋-002` 的未保存页面验证：可读取旧版英文标题
150 字符限制、28 个真实 `attributeId`、`required/recommended/optional`、属性枚举 `valueId`、颜色轴
`27`、尺寸轴 `87`、15 个尺码分组及最多 3 个销售属性。该验证未保存草稿，也未点击发布。

## 9. 状态与失败处理

推荐状态流：

```text
draft_editing
  -> preflight_checking
  -> needs_completion | ready
  -> form_filling
  -> authorization_required | connection_required | mismatch
  -> awaiting_manual_submit | submitting
  -> platform_processing
  -> published | rejected | result_unknown
```

处理原则：

- 登录失效：进入 `connection_required`，不丢弃草稿。
- 店铺身份不一致：立即停止，禁止切换到其他店铺替代。
- 规则版本变化：重新生成规则版本并校验；新增必填项时回到 `needs_completion`。
- 图片上传需要紫鸟授权：保存同一个有过期时间的 challenge，人工确认后继续。
- 页面接受值与预期不一致：进入 `mismatch`，返回字段/SKU 级差异。
- 点击提交后无法确认平台结果：进入 `result_unknown`，禁止自动重试创建商品。

## 10. 测试要求

### 10.1 脱敏 DOM/网络夹具

至少保存以下页面阶段的脱敏夹具：

1. 未选择类目的类目页。
2. 已选择末级类目但未进入编辑页。
3. 编辑页初始状态（新版标题）。
4. 切换旧版标题的确认弹窗。
5. 已切换旧版标题并出现单一文本框。
6. 已选择主规格“颜色”，未选择颜色值。
7. 已选择一个颜色并生成 SKC/SKU 表格。
8. 点击“添加规格类型”后出现空的“其他规格”行。
9. 已选择“尺寸 Size”但尚未选择尺码值。
10. 多颜色、多尺码生成笛卡尔积。
11. 平台校验错误展示状态。
12. 新旧媒体模板确认弹窗。

夹具不得包含 Cookie、token、紫鸟 Profile、真实店铺 ID、真实 SKC/SKU 或商家业务图片。

### 10.2 解析器用例

- 识别完整类目路径和末级类目 ID。
- 识别当前标题模式；需要时切换旧版并确认重渲染。
- 识别旧版单一标题输入框及 150 字符限制。
- 识别描述 5000 字符限制。
- 区分必填、重要、普通属性。
- 1688 来源参数可明确映射时，生成带 `evidenceRef` 的 `collected` 字段值。
- 非必填字段没有来源参数时保持不存在，草稿仍可通过该项校验。
- 必填字段没有来源参数或映射存在歧义时进入 `needs_input`。
- 识别比例型属性合计 100%。
- 读取虚拟列表中的全部枚举，而不是只读取当前可见项。
- 识别“添加规格类型”动作、新增的“其他规格”行、可选规格轴及其禁用状态。
- 选择“尺寸 Size”后读取码制和尺码值 ID，不把显示文本当作稳定身份。
- 选择主规格值后读取动态 SKU、媒体和包装字段。
- 读取店铺站点和仓库 ID。
- 页面 selector/hash 变化但语义结构未变时解析结果保持一致。
- 无法识别关键区块时返回 `platform_rules_unrecognized`。

### 10.3 填写与回读用例

- 旧版单一标题输入、描述、货号和所有动态属性触发框架认可的 input/change 事件。
- 标题模式已是旧版时不重复点击开关；切换失败时返回 `legacy_title_mode_unavailable`，不继续填写。
- 平台枚举按 ID 选择，标签仅用于人工显示和回读诊断。
- 添加尺寸规格后，颜色与尺寸的笛卡尔积会生成完整且不重复的 SKU 行。
- 规格组合、价格、库存、包装和媒体逐 SKU 对齐。
- 人工字段不会被自动生成覆盖。
- 合规事实缺少证据时不填入猜测值。
- 默认人工模式停在页面复核，不点击最终发布。
- 自动模式在提交前再次回读关键字段。

## 11. 尚需运行时确认的规则

本次实测能够确认页面结构和字段关系，但以下数值没有在静态页面正文中完整暴露，必须由规则读取器在实际店铺页面中获取：

- 商品图片的精确分辨率、文件大小、数量和顺序限制。
- 商品视频格式、大小、时长和分辨率限制。
- 价格的最小值、最大值和小数位数。
- 库存上下限及各仓库可用性。
- 件数类型、件数单位、包装单位和包装类型枚举。
- 各女鞋末级类目的完整属性 ID、枚举 ID 和条件必填规则。
- 品牌、系列、商品 IP、产地、站点和仓库的店铺级可用列表。
- 新版媒体模板的完整字段及其与旧版的迁移行为。

这些内容读取不到时，系统应把对应发布草稿标为无法预检或需要人工补充，而不是使用本文中的展示文本作为提交值。

## 12. 当前实现进度

截至 2026-09-12，已落地以下能力：

- 紫鸟规则读取器按店铺和末级类目实时生成字段、规格轴、枚举与约束，不把“28 个属性”或某个女鞋类目的字段数量写死到代码。
- 1688 来源参数通过稳定的 SHEIN `attributeId` 语义映射到目标字段；只有来源值与平台枚举能够精确且唯一匹配时才自动填写。
- 自动映射值保存 `collected_product` 来源与 `evidenceRef`；人工修改后改记为 `manual`，不会继续伪装成来源原值。
- 必填字段映射失败时保持缺失并进入 `needs_input`；重要和普通字段没有来源值时不写入空字符串、不创建草稿字段。
- 店铺草稿编辑页按当前类目规则生成必填、重要、普通字段，支持文本、数字、单选、多选和比例列表，并显示条件、最大选择数和比例合计约束。
- 平台草稿编辑页按“平台 + 末级类目”维护唯一字段方案，不要求选择参考店铺；系统自动使用任一已连接的同平台店铺读取页面规则并显示来源参数预填，保存后发布仍按每家目标店铺重新预检连接和店铺配置。
- 规则版本变化时按新旧规则字段集合计算新增字段，不再把所有未填写的普通字段误报为新增规则。
- 多语种描述继续由 SHEIN 系统生成，本系统不生成、不保存、不校验。

当前边界：来源参数映射只覆盖已经确认稳定语义的属性 ID；新类目中未确认的属性仍会由规则表单生成，但不会靠名称猜测来源值，需要人工填写或后续补充显式映射。
