# 电商商品采集与发布助手设计规格

## 1. 目标与边界

本地助手由统一 Next.js 前端和两个可独立部署的后端微服务组成。`collection-service` 把授权来源商品采集为统一商品快照并管理共享商品池；`publishing-service` 导入商品快照包，将其认领到多个目标店铺，生成平台专属发布草稿，并通过店铺浏览器登录态完成新品提交。

首期范围：

- 来源平台：1688、SHEIN、速卖通。
- 目标平台：SHEIN 美国 Marketplace、速卖通全球店。
- 商品范围：成人时尚首饰中的项链、耳饰、手链和普通戒指。
- 运行方式：两个 TypeScript/Node.js 微服务可分别部署；首期在 macOS 自用环境中通过受保护的 HTTP API 通信。
- 技术栈：Next.js、TypeScript、Tailwind CSS、shadcn/ui、Node.js 服务、SQLite、本地文件系统、CloakBrowser。
- 规模假设：每批最多 100 个商品，每个平台最多 5 个店铺，总量约 1 万个商品快照。

首期明确不做：

- 多租户、团队权限和局域网访问。
- 关键词搜索、全站扫描和递归推荐采集。
- 视频采集、品牌痕迹检测及 AI 图片放大。
- 目标平台商品的后续价格、库存、内容和上下架同步。
- OpenAPI 发布；未来取得资格后以 API 适配器替换店铺浏览器适配器。

## 2. 总体架构

```mermaid
flowchart LR
    UI["统一 Next.js 前端\nTailwind CSS + shadcn/ui"]

    subgraph Collection["collection-service"]
        CollectionAPI["版本化 HTTP API"]
        Inputs["商品 URL / URL 清单 / 店铺或分类列表"]
        Collectors["1688 / SHEIN / 速卖通采集适配器"]
        Normalize["校验与规范化"]
        Pool["共享商品池"]
        CollectionData["采集 SQLite / 媒体 / Profiles / Worker"]
        CollectionAPI --> Inputs --> Collectors --> Normalize --> Pool
        Collectors --> CollectionData
        Normalize --> CollectionData
    end

    Contract["ProductSnapshotPackageV1\nJSON + 原图 + 证据清单"]

    subgraph Publishing["publishing-service"]
        PublishingAPI["版本化 HTTP API"]
        Import["导入不可变商品快照副本"]
        Claim["认领与目标类目确认"]
        Draft["店铺发布草稿"]
        Validate["平台规则校验"]
        Publish["SHEIN / 速卖通发布适配器"]
        Review["审核商品与状态同步"]
        PublishingData["发布 SQLite / 媒体 / Profiles / Worker"]
        PublishingAPI --> Import --> Claim --> Draft --> Validate --> Publish --> Review
        Import --> PublishingData
        Draft --> PublishingData
        Publish --> PublishingData
    end

    Pool --> Contract --> Import
    UI --> CollectionAPI
    UI --> PublishingAPI
```

### 2.1 微服务独立性

`collection-service` 和 `publishing-service` 是两个不同的后端部署产物和运行进程，可单独安装、启动、停止、升级、备份和恢复。每个服务分别拥有版本化 HTTP API、Node worker、SQLite、媒体目录和 CloakBrowser Profile，不共享表、数据库文件、任务队列或 Profile；首期每个服务按单实例运行。

采集服务拥有来源商品、采集批次、商品快照、原始证据、原始媒体和共享商品池。发布服务拥有导入商品快照副本、目标店铺、店铺连接、店铺类目映射、投放任务、平台规则、发布草稿、店铺媒体和发布尝试。

发布服务只能通过采集服务 API 或本地包导入 `ProductSnapshotPackageV1`，不得：

- 调用具体采集器；
- 判断商品来自 1688、SHEIN 还是速卖通后走不同映射分支；
- 读取来源专属字段完成正常发布；
- 把平台字段、店铺媒体 ID 或目标 SKU 回写商品快照。

统一 Next.js 前端只是两个 API 的客户端，不拥有业务数据库，不跨服务拼接事务。浏览器请求先到 Next.js 服务端，由服务端使用各服务凭据调用微服务；服务地址和令牌不得进入浏览器 bundle。同机部署时，发布服务通过采集服务的版本化只读 API 获取商品快照包；跨机器或离线使用时可以传输相同格式的包。认领完成后，发布服务使用自己的不可变快照副本，采集服务离线不会阻塞草稿编辑、发布或状态同步。

## 3. 统一商品契约

商品快照权威 Schema 位于 [`product-snapshot.v1.schema.json`](../schemas/product-snapshot.v1.schema.json)，服务间传输清单位于 [`product-snapshot-package.v1.schema.json`](../schemas/product-snapshot-package.v1.schema.json)。所有采集适配器必须输出统一快照；采集服务导出包和发布服务导入包时都必须校验 Schema、所有包内 `assetRef`、文件大小和 SHA-256。

### 3.1 核心结构

```ts
interface ProductSnapshotV1 {
  schemaVersion: "1.0.0";
  snapshotId: string;
  source: {
    platform: "1688" | "shein" | "aliexpress";
    productId: string;
    canonicalUrl: string;
    submittedUrl: string;
    parserVersion: string;
    sourceCategory?: SourceCategory;
  };
  standardCategoryId:
    | "adult-fashion-jewelry.necklace"
    | "adult-fashion-jewelry.earring"
    | "adult-fashion-jewelry.bracelet"
    | "adult-fashion-jewelry.ring";
  content: SourceContent;
  media: OriginalMedia[];
  jewelry: JewelryFacts;
  variants: { axes: VariantAxis[]; skus: SourceSku[] };
  purchasePrice?: PriceObservation;
  sourceAttributes: SourceAttribute[];
  qualityIssues: QualityIssue[];
  evidence: { rawDocuments: EvidenceDocument[] };
  capturedAt: string;
}
```

### 3.2 不变量

- `source.platform + source.productId` 在当前商家内唯一。
- 标题、主图和至少一个可识别且可销售的来源 SKU 是采集成功硬门槛。
- 媒体保存来源提供的最高可验证分辨率原文件、尺寸、哈希和来源 URL。
- 低分辨率媒体可以进入商品池，但对不满足要求的目标平台产生阻塞问题。
- 规格既保留来源 ID/原文，也保存确定性规范化值或人工确认值。
- 模糊规格只作为建议；不得把两个来源 SKU 意外合并。
- 采购价优先取无优惠单件成交价，否则取可实际成交候选的最高单价；不采用划线参考价。
- 目标平台类目、销售价、发布库存、店铺 SKU、平台属性 ID 和平台媒体 ID 不属于该契约。
- 商品快照只使用包内相对 `assetRef`，不得包含采集部署的绝对文件路径。
- 商品快照包包含快照、原始媒体和证据清单；发布服务导入后重写为自己的内部存储引用，但不修改快照内容。

### 3.3 草稿结构

目标平台字段动态变化，不适合纳入统一商品 Schema。发布服务内部使用以下平台中立外壳承载平台专属字段：

```ts
interface ListingDraftRevision {
  revisionId: string;
  draftId: string;
  revisionNumber: number;
  sourceSnapshotId: string;
  target: {
    platform: "shein-us-marketplace" | "aliexpress-global";
    storeId: string;
    categoryId: string;
    ruleSnapshotId: string;
  };
  language: "en";
  fields: Record<string, DraftFieldValue>;
  skus: ListingSku[];
  media: StoreMediaRef[];
  validationIssues: ValidationIssue[];
  createdAt: string;
}

interface DraftFieldValue {
  value: unknown;
  provenance: "snapshot" | "store-default" | "platform-rule" | "ai" | "manual";
  generatedFrom?: string[];
  manuallyEdited: boolean;
}
```

`fields` 的键是目标平台当前规则中的稳定字段 ID，而不是页面中文文案。自动重新生成只能覆盖仍等于上次自动值的字段，不覆盖人工编辑值。

## 4. 服务接口

### 4.1 采集服务领域接口

```ts
interface CollectionModule {
  submit(request: CollectionRequest): Promise<CollectionBatchId>;
  cancelBatch(batchId: CollectionBatchId): Promise<void>;
  retryItem(itemId: CollectionItemId): Promise<void>;
  invalidateAndRecapture(
    sourceProductId: SourceProductId,
    reason: string,
  ): Promise<CollectionItemId>;
  getBatch(batchId: CollectionBatchId): Promise<CollectionBatchView>;
  listPool(query: PoolQuery): Promise<Page<PoolItemView>>;
  exportSnapshotPackage(snapshotId: string): Promise<ProductSnapshotPackageV1>;
  compare(oldSnapshotId: string, newSnapshotId: string): Promise<SnapshotDiff>;
}
```

采集服务内部适配器：

```ts
interface CollectorAdapter {
  readonly platform: "1688" | "shein" | "aliexpress";
  recognize(inputUrl: URL): Promise<RecognizedInput>;
  discover(input: RecognizedInput, session: BrowserSession): AsyncIterable<SourceLocator>;
  capture(locator: SourceLocator, session: BrowserSession): Promise<RawCapture>;
  normalize(raw: RawCapture, stagedMedia: StagedMedia[]): Promise<ProductSnapshotV1>;
}
```

每个平台适配器只负责 URL 识别、列表发现、页面采集、原图候选解析和来源字段规范化。保存商品、去重、任务恢复和共享商品池归采集服务核心负责。

### 4.2 发布服务领域接口

```ts
interface PublishingModule {
  importSnapshotPackage(packageInput: PackageInput): Promise<ImportedSnapshotId>;
  claim(importedSnapshotId: string, storeIds: string[]): Promise<DeploymentTaskId[]>;
  confirmCategory(taskId: string, targetCategoryId: string): Promise<void>;
  generateDraft(taskId: string): Promise<ListingDraftId>;
  saveRevision(draftId: string, patch: DraftPatch): Promise<DraftRevisionId>;
  validate(revisionId: string): Promise<ValidationReport>;
  confirmPublication(revisionId: string): Promise<PublicationAttemptId>;
  syncPublicationStatus(attemptId: string): Promise<PublicationResult>;
  archiveDraft(draftId: string): Promise<void>;
}
```

`PackageInput` 可以来自采集服务的只读导出响应或本地商品快照包文件。发布服务必须先完整校验并原子导入，再允许认领；导入后不通过采集数据库 ID 建立外键。

目标平台适配器：

```ts
interface TargetPlatformAdapter {
  readonly platform: "shein-us-marketplace" | "aliexpress-global";
  inspectRules(input: RuleInspectionInput, session: BrowserSession): Promise<PlatformRuleSnapshot>;
  project(snapshot: ProductSnapshotV1, context: ProjectionContext): Promise<DraftProjection>;
  validate(revision: ListingDraftRevision, latestRules: PlatformRuleSnapshot): Promise<ValidationReport>;
  submit(input: SubmitInput, session: BrowserSession): Promise<SubmitObservation>;
  syncStatus(input: StatusSyncInput, session: BrowserSession): Promise<PublicationResult>;
}
```

`submit` 不接受来源平台参数。浏览器实现被 API 实现替换时，发布服务接口、草稿结构和状态机不变。

### 4.3 浏览器会话边界

```ts
interface BrowserSessionProvider {
  withSession<T>(
    profileId: string,
    options: { visible: boolean; maxPages: number },
    work: (session: BrowserSession) => Promise<T>,
  ): Promise<T>;
}
```

- 实现使用 CloakBrowser JavaScript wrapper，并返回标准 Playwright Context/Page。
- wrapper、`playwright-core` 和 Chromium Binary 使用精确版本，不使用 caret 范围。
- 禁止静默切换系统 Chrome、硬编码旧 User-Agent 或全局安装路径。
- 一个 Profile 只能获得一个进程租约和一个持久 Context。
- 采集 Profile 最多 3 个页面；每个店铺发布 Profile 最多 2 个页面。
- 登录、验证码或人工接管期间暂停该 Profile 的其他页面任务。

### 4.4 微服务 HTTP API

两个服务分别维护 OpenAPI 文档，并以 `/v1` 作为首个网络契约版本。统一前端的 Next.js 服务端只依赖这些网络契约，不导入服务内部 TypeScript 类型；浏览器端不直接持有微服务凭据。

`collection-service` 公开：

- 创建、读取和取消采集批次；
- 重试采集项目和发起纠错式重新采集；
- 查询共享商品池和商品详情；
- 下载 `ProductSnapshotPackageV1`，响应包含清单与包内资产流。

`publishing-service` 公开：

- 从已配置的采集服务按快照 ID 导入商品快照包，或上传离线包；
- 查询已导入商品并创建多店投放任务；
- 确认类目、生成/保存/校验草稿修订；
- 发布确认、读取发布尝试和人工同步平台状态；
- 管理目标店铺连接、店铺默认值、提交模式与备份。

网络规则：

- 创建采集批次、导入快照、批量认领和发布确认等有副作用请求必须接受 `Idempotency-Key`。
- 错误响应使用 `application/problem+json`，包含稳定错误码、用户可读信息和可否重试标记。
- 发布服务只能从预先配置并授权的采集服务地址拉取包，不接受任意远程 URL，避免成为 SSRF 代理。
- 商品快照包完整校验并原子落库后，导入 API 才返回成功；服务之间不使用分布式事务。
- 首期不引入消息总线。采集服务的纠错不会自动推送，发布服务通过再次导入或显式检查更新得知替代快照。
- 同机自用通过独立服务令牌认证，令牌只保存在 Next.js 服务端或调用方服务端；跨主机部署必须使用 HTTPS，并为前端到服务、发布服务到采集服务分别配置凭据。

## 5. 数据模型

```mermaid
erDiagram
    COLLECTION_CONNECTION ||--o{ COLLECTION_BATCH : serves
    COLLECTION_BATCH ||--o{ COLLECTION_ITEM : contains
    SOURCE_PRODUCT ||--o{ COLLECTION_ITEM : attempted_by
    SOURCE_PRODUCT ||--o{ PRODUCT_SNAPSHOT : captured_as
    PRODUCT_SNAPSHOT ||--o{ ORIGINAL_MEDIA : contains
    PRODUCT_SNAPSHOT ||--o{ RAW_EVIDENCE : contains
    PERSISTED_JOB }o--|| COLLECTION_ITEM : executes
```

采集数据库到此为止。商品快照包是传输边界，不是跨库外键。

```mermaid
erDiagram
    IMPORTED_SOURCE_PRODUCT ||--o{ IMPORTED_SNAPSHOT : imported_as
    IMPORTED_SNAPSHOT ||--o{ IMPORTED_MEDIA : contains
    IMPORTED_SOURCE_PRODUCT ||--o{ DEPLOYMENT_TASK : claimed_as

    TARGET_STORE ||--|| STORE_CONNECTION : connects_with
    TARGET_STORE ||--o{ STORE_DEFAULT : owns
    TARGET_STORE ||--o{ STORE_CATEGORY_MAPPING : owns
    TARGET_STORE ||--o{ DEPLOYMENT_TASK : receives
    DEPLOYMENT_TASK ||--o| LISTING_DRAFT : creates
    LISTING_DRAFT ||--o{ LISTING_DRAFT_REVISION : revises
    LISTING_DRAFT_REVISION ||--o{ STORE_MEDIA : references
    LISTING_DRAFT_REVISION ||--o{ PUBLICATION_ATTEMPT : submitted_as
    PUBLICATION_ATTEMPT ||--o{ PUBLICATION_OBSERVATION : observed_by
    TARGET_STORE ||--o{ PLATFORM_RULE_SNAPSHOT : scopes

    PERSISTED_JOB }o--|| PUBLICATION_ATTEMPT : executes
```

### 5.1 采集服务表

| 表 | 关键字段与约束 |
|---|---|
| `collection_connections` | `platform UNIQUE`、`profile_id UNIQUE`、`status`、`last_verified_at` |
| `collection_batches` | 输入类型、原始输入、状态、计数、创建/取消时间 |
| `collection_items` | `batch_id`、规范 URL、发现位置、状态、错误、重试次数 |
| `source_products` | `platform + platform_product_id UNIQUE`、`canonical_url`、`active_snapshot_id`、归档状态 |
| `product_snapshots` | Schema 版本、JSON、内容哈希、有效/作废状态、纠错原因、采集时间 |
| `original_media` | 快照、用途、本地引用、来源 URL、SHA-256、尺寸、字节数、低分辨率目标 |
| `raw_evidence` | 快照、类型、本地引用、SHA-256、来源 URL |
| `persisted_jobs` | 只执行采集服务任务的队列、租约、重试和进度 |
| `profile_leases` | 只管理采集 Profile 的单进程租约 |
| `operation_log` | 采集、纠错、导出和连接操作记录 |

`product_snapshots` 是不可变记录。纠错时创建新快照并切换 `source_products.active_snapshot_id`，不更新旧 JSON。

### 5.2 发布服务表

| 表 | 关键字段与约束 |
|---|---|
| `imported_source_products` | `source_platform + platform_product_id UNIQUE`、当前导入快照、归档状态 |
| `imported_snapshots` | 包 ID、来源快照 ID、Schema 版本、不可变 JSON、内容哈希、导入时间 |
| `imported_media` | 导入快照、包内 assetRef、发布服务本地引用、SHA-256、尺寸、字节数 |
| `target_stores` | 平台、店名、市场、币种、提交模式、状态 |
| `store_connections` | `store_id UNIQUE`、`profile_id UNIQUE`、登录状态、最后验证时间；不保存密码/Cookie |
| `store_defaults` | 店铺字段 ID、值、规则版本、最后确认时间 |
| `store_category_mappings` | `store_id + standard_category_id UNIQUE`、目标末级类目、规则有效性 |
| `platform_rule_snapshots` | 店铺、类目、解析器版本、获取时间、规则 JSON、内容哈希 |
| `deployment_tasks` | 导入来源商品、导入快照、店铺、目标类目、状态；有效任务对 `imported_source_product_id + store_id` 唯一 |
| `listing_drafts` | 投放任务、当前修订、草稿状态、归档时间 |
| `listing_draft_revisions` | 修订号、不可变草稿 JSON、内容哈希、创建时间；`draft_id + revision_number UNIQUE` |
| `store_media` | 店铺、原始媒体、派生文件、平台媒体身份、上传状态 |
| `publication_attempts` | 草稿修订、幂等指纹、状态、提交模式、外部商品 ID、开始/结束时间 |
| `publication_observations` | 发布尝试、观察状态、外部文案、时间、证据摘要 |
| `persisted_jobs` | 只执行发布服务任务的队列、租约、重试和进度 |
| `profile_leases` | 只管理店铺 Profile 的单进程租约 |
| `operation_log` | 导入、认领、编辑、发布和状态同步操作记录 |

发布幂等指纹使用 `store_id + revision_id + operation`。平台提交附近发生超时或进程中断时，不创建第二个尝试，而是把原尝试标记为 `result_unknown`。

两个 SQLite 都使用外键、事务和 WAL，但迁移、备份和任务恢复完全独立。采集库不得出现店铺或草稿表；发布库不得出现采集批次或采集连接表。服务间身份通过包 ID、来源平台、平台商品 ID、来源快照 ID 和内容哈希关联，不建立跨库外键。

## 6. 状态机

### 6.1 采集项目

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> collecting
    collecting --> needs_login
    needs_login --> collecting
    collecting --> succeeded
    collecting --> duplicate
    collecting --> failed
    collecting --> interrupted
    interrupted --> queued
    failed --> queued: 人工重试
    queued --> cancelled
```

只有 `succeeded` 创建或替换有效商品快照。重复商品直接指向已有共享商品池记录。

### 6.2 投放任务与草稿

```mermaid
stateDiagram-v2
    [*] --> waiting_store_connection
    waiting_store_connection --> waiting_category: 店铺已连接
    waiting_category --> generating: 类目已确认
    generating --> needs_input
    generating --> ready
    needs_input --> ready: 保存修订并通过校验
    ready --> needs_input: 平台规则变化或来源作废
    ready --> archived
    needs_input --> archived
```

草稿状态只表达内容就绪程度，不表达浏览器或平台进度。

### 6.3 发布尝试

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> filling
    filling --> awaiting_manual_submit: 人工终点
    filling --> submitting: 自动终点
    awaiting_manual_submit --> submitting: 商家在平台提交
    submitting --> platform_processing
    submitting --> failed
    submitting --> result_unknown
    platform_processing --> published: 人工同步确认可销售
    platform_processing --> rejected: 人工同步发现拒绝
    platform_processing --> result_unknown: 无法找到或识别结果
    result_unknown --> platform_processing: 同步找到待审商品
    result_unknown --> published: 同步确认可销售
    result_unknown --> rejected: 同步确认拒绝
    rejected --> [*]
    published --> [*]
    failed --> [*]
```

审核拒绝后保留原尝试，草稿产生新修订并回到 `needs_input`。系统只有确认平台没有收到原提交后，才允许用户发起新的发布尝试。

## 7. 关键流程

### 7.1 采集

1. 商家提交详情 URL、多行 URL 或店铺/分类列表 URL。
2. 采集适配器识别平台和输入类型；非法或不支持的列表立即拒绝。
3. 列表只遍历明确分页和直接商品链接，最多发现 100 个商品。
4. 规范化 URL 并解析平台商品 ID；已存在商品提示重复，不重新采集。
5. CloakBrowser 使用对应采集 Profile 获取页面和网络数据。
6. 解析结构化数据、`srcset`、放大图和已知 CDN 候选；下载后比较真实像素，选择最高分辨率原图。
7. 原始页面、JSON 和媒体先写暂存区，校验文件数量、大小、哈希和 Schema。
8. 在一个提交点把快照、证据和媒体转入正式存储并进入共享商品池。
9. 按需生成商品快照包，通过只读导出接口返回或保存为可搬运文件；导出不会改变共享商品池状态。

采集失败不会产生半成品快照。采集服务重启时 `collecting` 项变为 `interrupted`，可安全回到队列。

### 7.2 认领与草稿生成

1. 统一前端通过采集服务 API 浏览共享商品池；认领时发布服务从已配置的采集服务下载商品快照包，离线场景也可接收商家选择的本地包文件。
2. 发布服务校验包 Schema、来源身份、所有 assetRef、文件大小和 SHA-256，并在一个提交点保存不可变导入副本；失败包不产生半成品。
3. 商家选择一个或多个目标店铺进行认领。
4. 每个店铺独立创建投放任务；已有有效任务时直接打开，不创建重复草稿。
5. 未连接店铺停在 `waiting_store_connection`。
6. 使用有效店铺类目映射；没有可靠映射时要求商家先选目标末级类目。
7. 浏览器适配器打开该店铺发布页，选择类目并读取当前字段、选项、条件规则和必填状态。
8. 发布适配器从导入快照生成英文草稿：所有商品选择“无品牌”，每个 SKU 首次随机并持久化 100–300 库存，销售价保持待填写。
9. 导入原图派生为店铺媒体；允许无损缩放、格式转换和留白，不自动裁掉主体。
10. 商家编辑并保存草稿修订。AI 只生成可选建议，不阻塞流程。

### 7.3 发布

1. 发布前重新读取或验证最新平台规则。
2. 校验所有启用 SKU 的销售价、店铺 SKU、图片、平台必填属性和合规事实。
3. 商家确认指定草稿修订和目标店铺；发布确认后不再修改该修订。
4. 浏览器适配器填表、上传店铺媒体并逐字段回读验证。
5. 人工终点停在平台提交按钮前；自动终点在助手内确认后完成最终提交。
6. 点击最终提交后出现任何不确定性都进入 `result_unknown`，绝不盲重试。
7. 平台接受后进入审核商品页面。商家主动点击状态同步，浏览器按平台商品 ID、店铺 SKU、标题和提交时间查找状态。
8. 只有平台确认可销售才标记 `published`。

### 7.4 纠错式重新采集

1. 商家填写纠错原因并明确作废当前快照。
2. 重新采集产生新快照，旧快照保持不可变并用于审计；新商品快照包声明被替代的来源快照 ID。
3. 发布服务只有在导入替代包或主动调用采集服务检查更新后，才会得知旧快照已作废；两个微服务之间不共享隐藏状态。
4. 得知替代关系后，基于旧快照的未发布草稿标记“来源已作废”并阻止提交。
5. 商家查看差异，选择基于新导入快照重新生成，或明确继续使用旧数据。

## 8. 页面设计

### 8.1 采集任务

- URL/多行 URL/列表 URL 输入。
- 平台识别结果、发现数量和 100 件上限提示。
- 批次进度：排队、采集中、需要登录、成功、重复、失败。
- 单项重试、取消未开始项目和打开既有商品。

### 8.2 共享商品池

- 按来源平台、标准类目、质量问题和归档状态筛选。
- 显示最高分辨率主图、来源标题、采购价格观察值、SKU 数量和问题摘要。
- 多选商品并导出商品快照包，或通过服务 API 交给发布服务导入。
- 同平台来源、低分辨率原图和疑似跨平台重复提示。

### 8.3 采集连接与设置

- 三个采集连接的独立 Profile 状态、可见窗口登录、重新登录、验证和安全删除。
- 采集并发、数据目录、共享商品池只读导出和采集部署备份。
- 不显示目标店铺、草稿或发布设置。

### 8.4 导入与认领

- 连接采集服务的只读共享商品池，或选择本地商品快照包。
- 展示 Schema、哈希和资产校验结果；导入失败不写入半成品。
- 多选导入商品和多个目标店铺，分别创建投放任务。
- 显示已导入快照版本、替代关系和来源作废提示。

### 8.5 店铺草稿箱

- 先选店铺，再按草稿状态、类目和问题筛选。
- 统一编辑框架展示内容、媒体、规格、价格库存和平台字段分组。
- shadcn/ui 用于表单、表格、对话框、Tabs、Toast 和状态标识；平台差异由字段 Schema 驱动，不复制平台后台视觉。
- 字段显示来源和人工覆盖状态。
- 保存修订、重新校验、归档和发布确认。

### 8.6 审核商品

- 显示平台处理中、结果未知、审核拒绝和已发布商品。
- 按店铺单项或批量触发人工状态同步。
- 登录失效时引导重新打开对应店铺连接。
- 展示平台商品 ID、店铺 SKU、提交时间、最近同步时间和平台原因。

### 8.7 发布连接与设置

- 每个目标店铺的独立 Profile 状态、可见窗口登录、重新登录、连接验证和安全删除。
- 店铺发布默认值、人工/自动终点切换及完整闭环门禁。
- 类目映射、平台规则获取时间、采集服务 API 连接、发布服务备份和恢复。
- 不显示采集任务或采集 Profile 设置。

统一 Next.js 前端根据页面调用对应服务 API，不直接读取任一数据库。首页进入最近使用的工作区，不另建统计仪表盘；某个微服务离线时，只禁用属于该服务的工作区。

## 9. 本地运行与存储

建议数据目录：

```text
collector-data/
├── collector.sqlite
├── media/original/<snapshot-id>/<sha256>.<ext>
├── evidence/<snapshot-id>/<sha256>.<ext>
├── exports/<package-id>/
├── staging/<job-id>/
├── profiles/<platform>/
└── backups/

publisher-data/
├── publisher.sqlite
├── imports/<package-id>/
├── media/stores/<store-id>/<sha256>.<ext>
├── staging/<job-id>/
├── profiles/<store-id>/
└── backups/
```

- 两个数据目录没有共享可写子目录；导入/导出只通过完整商品快照包发生。
- 两边的 `profiles/` 都限制为当前 OS 用户，不进入 Git、日志或备份。
- 暂存目录只有完成校验后才能提交；启动时清理没有活跃任务引用的过期暂存数据。
- 图片按 SHA-256 去重，但不得重压缩或降分辨率。
- 采集备份包含采集 SQLite、原始媒体、证据和非敏感配置；发布备份包含发布 SQLite、导入副本、店铺媒体和非敏感配置。两者分别恢复并重新登录各自连接。
- 每个微服务都有自己的版本化 HTTP API 和 Node worker；worker 只从本服务 SQLite 领取持久任务，避免在请求生命周期中运行长浏览器作业。
- 统一 Next.js 前端不拥有业务数据库；只有其服务端配置采集服务与发布服务地址和服务令牌，浏览器端不接触这些凭据。
- 首期同机部署可以使用 `127.0.0.1` HTTP；跨主机部署必须使用 HTTPS 和独立服务凭据，不暴露 SQLite、媒体目录或 CloakBrowser Profile。
- 使用一个包管理器和一个锁文件；所有命令从仓库根目录运行。

## 10. 安全与失败原则

- 只接受支持平台的 HTTPS URL；禁止把任意 URL 当作通用浏览器代理。
- 不保存用户密码；浏览器登录由商家在可见窗口完成。
- Cookie、Token、页面敏感内容不写入数据库、操作记录或错误日志。
- 一个 Profile 只能由一个进程租约持有。
- 页面结构、字段或提交结果无法可靠识别时停止并暴露问题，不猜测成功。
- 不生成虚假条码，不推断合规事实，不把 AI 建议当事实。
- 首期不检测品牌痕迹，但所有目标草稿使用平台“无品牌”选项；发布确认由商家负责最终检查。
- 随机库存是商家确认的铺货默认值，只生成一次并允许发布前修改。

## 11. 测试策略

### 11.1 契约测试

- 三个采集适配器使用脱敏页面/网络响应 fixture，输出均通过同一个 JSON Schema。
- 采集导出与发布导入使用同一个商品快照包契约测试，验证 Schema、assetRef、大小和哈希，并证明发布端不读取采集端文件路径或数据库。
- 用同一发布适配器分别消费三个来源的等价快照，验证目标输出不因来源平台改变。
- JSON Schema 版本、媒体引用、SKU 组合和价格选择规则建立边界用例。

### 11.2 状态与事务测试

- 重复采集不创建第二个有效商品。
- 同一导入来源商品与店铺不创建第二个有效投放任务。
- 发布服务导入完成后停止采集服务，草稿生成、编辑、发布和状态同步仍可继续。
- 替代商品快照包导入后阻塞基于旧快照的未发布草稿，但不静默覆盖草稿内容。
- 草稿修订不可变，发布确认绑定准确修订。
- 点击提交附近崩溃进入 `result_unknown`，不会自动生成新尝试。
- 批量认领与发布允许部分成功。
- 任一微服务重启后，本服务的任务租约过期并按阶段安全恢复。

### 11.3 浏览器适配器测试

- 平台选择器和页面解析器带显式版本及脱敏 fixture。
- 对登录失效、验证码、字段条件变化、图片上传失败、提交后页面无响应建立冒烟场景。
- 每个真实店铺先完成人工终点闭环，才验收自动终点。
- 实时店铺测试不进入普通 CI，不复制或提交 Profile。

### 11.4 UI 验收

- 统一前端的采集任务、共享商品池和采集设置只调用采集服务；导入认领、店铺草稿箱、审核商品和发布设置只调用发布服务。
- 所有阻塞问题都能导航到需要补充的字段或连接。
- 人工编辑在重新生成和规则刷新后保持不被覆盖。
- 100 商品批次和 2 页面单店发布并行下，进度与错误保持可辨认。

## 12. 分阶段实施计划

### 阶段 0：可行性验证

- 锁定并验证 CloakBrowser、`playwright-core` 和 Chromium Binary 组合。
- 分别验证五种 Profile：三个采集连接、一个 SHEIN 店铺、一个速卖通店铺。
- 验证成人时尚首饰页面的原图解析、目标类目选择、字段读取、图片上传和人工终点提交。

验收：每个平台保存一套脱敏 fixture；Profile 不并发冲突；没有静默系统 Chrome 降级。

### 阶段 1：独立部署基础与传输契约

- 建立统一 Next.js、Tailwind CSS、shadcn/ui 前端，以及两个独立 TypeScript/Node.js 微服务；每个服务分别配置 HTTP API、SQLite migrations、本地文件存储和 worker。
- 实现 `ProductSnapshotV1` 与 `ProductSnapshotPackageV1` 校验、包内资产哈希、两个独立数据目录、持久任务、Profile 租约和操作记录。
- 建立两个服务的 `/v1` OpenAPI 契约和服务认证，前端按服务工作区调用 API，不引入共享数据库包。

验收：两个微服务可分别启动、停止、迁移和恢复；任一服务离线不影响另一服务启动；前端能独立显示对应服务不可用；商品快照包往返校验通过；两边备份都不包含 Profile。

### 阶段 2：可独立使用的采集部署

- 实现 1688 采集适配器、共享商品池和成人时尚首饰标准化。
- 实现商品快照包导出、只读共享商品池接口、采集部署备份和恢复。
- 采集服务不包含任何目标店铺、草稿或发布代码。

验收：发布服务不存在或离线时，采集服务仍可从 1688 URL 完成采集、共享商品池管理和可校验商品快照包导出。

### 阶段 3：发布部署首条纵向链路

- 实现商品快照包原子导入和导入商品管理。
- 实现速卖通店铺连接、认领、目标类目确认、规则读取、英文草稿编辑和人工终点发布。
- 完成人工状态同步与结果未知恢复。
- 采集服务离线后继续使用已导入快照。

验收：发布服务导入 1688 商品快照包，在不访问采集数据库和文件目录的情况下生成速卖通草稿并完成人工终点闭环。

### 阶段 4：补齐来源平台

- 增加 SHEIN、速卖通采集适配器。
- 增加店铺/分类列表、三页面采集并行、跨平台疑似重复提示。
- 验证同一速卖通发布适配器消费三种来源快照而没有来源分支。

验收：三个来源输出相同 Schema，发布服务不读取来源专属字段。

### 阶段 5：补齐 SHEIN 发布

- 实现 SHEIN 美国 Marketplace 店铺连接、类目与动态规则读取、图片派生、草稿和人工终点发布。
- 实现两平台审核商品列表和人工状态同步。

验收：同一商品可同时认领到 SHEIN 与速卖通多个店铺，目标任务独立成功或失败。

### 阶段 6：自动终点与加固

- 在每店完成一次人工闭环后开放自动终点。
- 完成两页面单店发布并行、微服务崩溃恢复、纠错重采、规则失效、媒体不足和批量部分成功场景。
- 完成两个部署分别备份恢复、离线包迁移和 1 万商品规模测试。

验收：所有状态机、事务与浏览器异常场景通过；没有自动重复发布路径。

## 13. 完成定义

首期完成必须同时满足：

1. `collection-service` 与 `publishing-service` 分别拥有可独立部署的 HTTP API、worker、SQLite、媒体目录、Profile 和备份，不共享数据库或跨服务外键；统一 Next.js 前端只依赖版本化 API。
2. 三个平台可以从授权详情页、URL 清单及支持的店铺/分类列表采集成人时尚首饰。
3. 所有有效商品通过统一 JSON Schema，在共享商品池中只出现一次，并能导出完整可校验的商品快照包。
4. 发布服务可以导入商品快照包，在采集服务离线时完成认领、编辑、发布和状态同步。
5. 商品可以同时认领到多个 SHEIN/速卖通店铺，各自产生独立可编辑英文草稿。
6. 平台字段来自当前店铺页面规则；低分辨率图片、缺价、缺合规值和规则失效会阻塞发布。
7. 人工终点和满足门槛后的自动终点均能完成提交，结果未知不会盲重试。
8. 审核商品可以人工同步为处理中、拒绝或已发布。
9. 任一服务重启不会丢失本服务商品、草稿、任务或审计；两个备份均不泄漏登录态。

领域词汇以根目录 [`CONTEXT.md`](../../CONTEXT.md) 为准，架构原因以 [`docs/adr`](../adr/) 中的 ADR 为准。本规格如与二者冲突，应先更新领域词汇或 ADR，再修改实现。
