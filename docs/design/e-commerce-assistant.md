# 电商商品采集与发布设计

## 目标

统一 Next.js 前端连接三个独立的 Node.js 服务：`selection-service` 负责选品评估与选品记录，`collection-service` 负责授权来源采集和本地资源，`publishing-service` 负责平台级发布草稿、店铺发布快照与发布。选品服务通过采集服务 API 创建和读取采集批次；采集成功后，商品资料和图片/视频都已经落盘；发布服务通过只读 API 直接读取采集商品。

## 前端视觉基准

所有业务页面统一采用已确认的原型 A「商品花园」视觉语言，不再按页面各自选择主题。页面可以根据任务使用不同的信息布局，但必须共享以下基准：

- 背景使用柔和的暖米色，主文字使用深梅色；主操作使用珊瑚玫红，成功状态使用叶绿色，提示与辅助信息使用桃色和淡紫色。
- 标题使用衬线字体、紧凑字距；字段标签、来源标识、状态和 ID 使用等宽小号字，形成“商品档案 / 花园”气质。
- 面板采用大圆角、细边框和克制阴影；主导航、关键状态和空状态可以使用深梅色或叶绿色的整块区域形成层次。
- 原型切换器只属于设计探索，不进入生产页面。确认后的方向必须沉淀为真实页面的共享令牌和组件样式。

视觉令牌在 `apps/web/src/app/globals.css` 的 `--garden-*` 变量中维护；页面迁移时优先复用这些令牌，不新增孤立的主题色。

## 服务边界

```mermaid
flowchart LR
  Browser[Next.js 前端] --> Collection[collection-service]
  Browser --> Selection[selection-service]
  Browser --> Publishing[publishing-service]
  Selection -->|POST/GET collection batches| Collection
  Publishing -->|GET shared product| Collection
  Selection --> SelectionDB[(selection.sqlite)]
  Collection --> CollectionDB[(collection.sqlite)]
  Collection --> CollectionFiles[resources/<sourceProductId>/skc/<skc>/{images,videos}]
  Publishing --> PublishingDB[(publishing.sqlite)]
  Publishing --> StoreFiles[store-media/<storeId>/...]
```

三个服务各自拥有自己的数据库；采集和发布服务拥有各自的媒体目录、worker 和浏览器 Profile。选品服务不访问采集数据库，只通过采集服务 API 创建和读取批次状态。发布服务只能通过采集服务 API 读取商品，不能访问采集数据库或资源目录。

## 采集商品模型

采集商品由来源平台和平台商品 ID 唯一识别。`source_products` 使用明确列保存来源身份、URL、解析版本、标题、标准类目和生命周期；来源类目、属性、规格轴、SKU、采购价格观察值、包装参数和质量问题使用各自固定语义的 JSON 列。图片与视频保存在 `collected_resources`，原始采集证据保存在 `collected_evidence`，不在商品内容中重复保存资源元数据。

```ts
interface CollectedProduct {
  sourceProductId: string;
  archived: boolean;
  source: {
    platform: string;
    productId: string;
    canonicalUrl: string;
    submittedUrl: string;
    parserVersion: string;
    sourceCategory?: { id?: string | null; name: string; path: string[] };
  };
  title: { language: string; text: string };
  standardCategoryId?: string;
  attributes: Array<{
    attributeId?: string | null;
    name: string;
    valueId?: string | null;
    value: string;
  }>;
  variants: { axes: unknown[]; skus: Array<{
    sourceSkuId: string;
    enabled: boolean;
    selections: unknown[];
    imageResourceIds: string[];
  }> };
  purchasePrice: {
    money: { amount: string; currency: string };
    basis: "non_discounted_unit" | "highest_executable_unit";
    observedAt: string;
  } | null;
  package?: {
    weightGrams?: number;
    dimensionsCm?: { length: number; width: number; height: number };
    volumeCubicCm?: number;
  };
  qualityIssues: Array<{
    code: "original_media_low_resolution";
    severity: "warning";
    message: string;
    resourceId: string;
  }>;
  collectedAt: string;
  resources: Array<{
    resourceId: string;
    kind: "image" | "video";
    skcId: string | null;
    resourceRef: string;
    localPath: string;
    mimeType: string;
    sha256: string;
    width: number | null;
    height: number | null;
  }>;
  evidence: Array<{
    evidenceId: string;
    kind: "html" | "json" | "network-response" | "binary";
    evidenceRef: string;
    sha256: string;
    byteSize: number;
  }>;
}
```

`source_products` 不保存多态 `product_json`，也不存在商品快照或 `productPackage`。旧数据目录不会自动迁移；服务检测到旧商品表时会停止启动并要求使用新的 `COLLECTION_DATA_DIR`。

采集器整理详情页的包装参数。1688 的「包装信息 / 商品件重尺」按 SKU 给出长宽高、体积和重量：采集器优先读取页面内嵌的 `productPackInfo` JSON 并按 `skuId` 对齐来源 SKU，页面没有该 JSON 时解析同名的服务端表格，两者都没有时按属性名读取 `毛重`、`包装体积`。只有来源给出商品级数据或各 SKU 完全一致时才写入商品级 `package`；各 SKU 不一致时只逐 SKU 保存，不替商家选值。含包装重量按克保存，三边按最长边、次长边、最短边排列并统一为厘米；来源省略重量单位时按小于 10 为千克、其余为克解释。来源给出“联系客服”“其他”“/”或无法组成三边的数值时不生成结构化参数，只保留原始来源属性，由商家在发布前补充。

采集器必须下载并校验详情页发现的全部图片和视频。图片使用文件头校验 MIME、尺寸和哈希；视频支持 MP4/WebM 文件头校验。SHEIN 发布适配器只使用 `kind: "image"` 的本地资源，视频不上传但继续保存在采集目录。

资源引用按 SKC 分类：

```text
resources/<sourceProductId>/skc/<safeSkcId>/images/<sha256>.<ext>
resources/<sourceProductId>/skc/<safeSkcId>/videos/<sha256>.<ext>
```

没有 SKC 时使用 `unassigned`；路径段经过安全归一化并带哈希后缀避免碰撞。`resourceRef` 是商品内稳定相对引用，服务端资产接口只允许读取该商品自己的资源。

## 采集流程

1. 商家提交详情 URL 或明确分页的列表 URL，生成采集批次。
2. worker 使用来源平台独立的浏览器 Profile 读取页面，解析统一商品字段、SKU、价格、图片和视频 URL。
3. worker 下载全部媒体并在内存中校验；标题、可销售 SKU、主图缺失时失败。
4. `persistCollectedProduct` 在一次 SQLite 事务中写入商品和 `collected_resources`，文件采用 staging + rename 原子落盘。
5. 重复来源商品返回已有 `sourceProductId`；失败项目可重试。重复提示只做人工判断，不自动合并商品。

## 发布流程

1. 前端从 `/v1/shared-products` 读取可用采集商品。
2. 认领请求使用 `{ sourceProductId, platform }`。发布服务通过配置的 collection API 读取商品，为“来源商品 × 目标平台”立即创建或复用发布草稿；此时不选择店铺、不创建投放任务。
3. 运营人员在发布草稿中统一编辑内容、类目、动态字段、SKU 售价与库存和履约配置；每次保存形成不可变修订。
4. 点击发布时选择一个或多个同平台店铺。发布服务逐店读取最新规则完成预检，最终确认必须绑定预检返回的当前草稿修订。
5. 确认后，发布服务为每个通过校验的店铺生成内部店铺发布快照、店铺 SKU、店铺媒体和独立发布尝试；失败店铺不回滚其他店铺。视频不进入 SHEIN 图片上传，目标店铺仍拥有自己的 Profile。

发布服务备份只包含发布服务自有的 `store-media`；采集资源由采集服务备份，避免跨服务复制和路径失效。

## API 约束

采集服务提供：

- `GET /v1/shared-products`
- `GET /v1/shared-products/{sourceProductId}`
- `GET /v1/shared-products/{sourceProductId}/assets?ref=...`
- 批次、连接、重复提示、归档和服务备份/恢复接口

以下接口已删除，不得重新加入：商品快照历史、快照比较、商品快照包导入/导出、纠错替代快照、发布侧 imported product 管理。

发布服务提供：

- `POST /v1/platform-drafts/claims`
- `GET /v1/platform-drafts` 与发布草稿详情、修订接口
- `POST /v1/platform-drafts/{draftId}/preflight`
- `POST /v1/platform-drafts/{draftId}/publish`
- 历史店铺发布快照、媒体、人工结果和状态同步兼容接口

前端不保存服务令牌到浏览器 bundle；Next.js 服务端代理三个服务的请求。

## 数据库核心表

选品服务：`product_selections`。

采集服务：`collection_batches`、`collection_items`、`source_products`、`collected_resources`、`collected_evidence`、`duplicate_hint_decisions`、`collection_operations`。

发布服务：`target_stores`、`platform_products`（发布草稿兼容表）、`platform_product_revisions`、`platform_rule_versions`、`store_category_mappings`、`placement_tasks`、`publishing_drafts`（店铺发布快照兼容表）、`store_media`、`draft_revisions`、`publication_attempts`、`publishing_operations`、`platform_draft_publication_idempotency`。

`placement_tasks.source_product_id` 只保存 API 身份，不建立跨库外键。历史数据库迁移会将旧快照数据转换为采集商品和资源记录，并删除旧快照表；新安装不会创建快照表。

## 验收重点

- 三个平台均能下载并校验全部图片和视频。
- 同一商品的资源目录按 SKC 分组，图片和视频均可通过资源接口读取。
- SHEIN 草稿只引用本地图片，绝不使用远程 URL。
- 发布认领只接受 `sourceProductId` 和目标平台，不依赖导入副本或目标店铺，并立即返回发布草稿。
- 发布前才选择同平台店铺；预检不创建发布尝试，最终确认绑定明确修订且允许逐店部分成功。
- 快照、快照包、导入页及其 API 不存在，OpenAPI 也不再描述这些操作。
- 三个服务可独立备份/恢复，备份不包含浏览器 Profile、Cookie 或令牌。
