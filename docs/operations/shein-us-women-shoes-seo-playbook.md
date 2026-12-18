# SHEIN US 爆款女鞋标题、关键词、搜索词与长尾词运营方法论

> **适用范围**：SHEIN US（北美英语站）女鞋类目自然搜索流量（标题 + 平台属性 + 详情描述协同埋词，不含站内付费广告投流）。  
> **核心原则**：零成本选词、一次建表多次复用、面向北美女性母语表达、严控材质/场景互斥与无证据承诺词。  
> **系统衔接**：发布服务的女鞋草稿 AI 使用 `draft-copy-v9`，沿用本文的证据优先级、标题结构和材质场景规则。标题推荐 **100–145 字符**（对照 TOP 200 中位数 137 字符），平台草稿在发布服务里的硬上限为 **150 字符**。

---

## 第 1 章：SHEIN US 自然搜索机制与四类词的本质区别

很多跨境卖家把“关键词、搜索词、长尾词”混为一谈，导致标题写成 1688 机翻词海。在 SHEIN US 自然搜索中，平台**没有独立的“后台关键词隐藏框（Backend Search Terms）”**，自然流量由三大板块共同索引和分配标签：

1. **商品标题（Title）**：权重最高，决定第一波精准搜索匹配与手机端点击率（CTR）。
2. **平台结构化属性（Category & Attributes）**：决定类目筛选流量（Filter Traffic，例如用户勾选 `Open Toe` + `Platform` + `Faux Fur`）。
3. **详情描述与卖点（Description & Bullets）**：承接次级长尾词与穿搭场景词，提升相关性与转化率（CVR）。

### 1.1 四类词的定义与分工对照

| 词类 | 英文对应 | 定义与示例（以厚底毛拖为例） | 流量体量 | 转化率 | 主要落位 |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **核心关键词（大词）** | Core Category Keywords | 决定“这是一双什么鞋”的品类主词，如 `Slippers`、`Slides`、`Loafers`、`Ankle Boots` | 极大 | 低–中 | **标题前 60 字符**（必放，每条标题 1–2 个） |
| **属性修饰词** | Attribute Modifiers | 描述肉眼可见材质、鞋头、鞋底、跟型、闭合方式的词，如 `Faux Fur`、`Fluffy`、`Open-Toe`、`Platform Wedge`、`Slip-On` | 大 | 中–高 | **标题核心段 + 平台属性枚举**（必放） |
| **搜索词** | Search Terms | 买家在 SHEIN 搜索框实际敲出来的 2–3 词自然组合，如 `fluffy platform slippers`、`faux fur slides` | 中–大 | 高 | **标题主干**（自然拼装而成） |
| **长尾词** | Long-Tail Phrases | 带具体场景、人群、风格或脚感诉求的 3–6 词精准短语，如 `cozy faux fur house slippers for indoor outdoor`、`y2k chunky platform wedge slides` | 小–中 | **极高** | **详情描述和 `searchKeywords`**，具体鞋型和规格可以写入标题 |

> 标题前段先交代准确鞋型和视觉卖点。后段有具体规格或贴合的同义鞋型才写，场景和风格长尾词可以自然写进详情描述。

---

## 第 2 章：零成本、低人工的搜词与长尾词挖掘 SOP

**降本原则：按子类目建一次词表，后续同品类上新直接复用**。不需要每次发品都手工查一遍数据，仅在**换季（春夏 / 秋冬切换）**或**新开子类目**时花 10 分钟跑一次免费更新。

标题和 `searchKeywords` 以 [SHEIN US 女鞋热门搜索 TOP 200](data/shein-us-women-shoes-popular-searches.csv) 为主要选词来源。先按商品事实和子类目筛选，再看搜索热度区间。同样贴合商品、热度相近的候选词，可以参考飙升榜的增长率决定先用哪个。热门榜缺少贴切词时，用准确的鞋型和属性词。

启动榜单采集任务时，默认在同一次任务中采热门搜索、飙升搜索和热销商品三张 TOP 200 榜。SEO 写作复用已导出的词表，草稿 AI 使用发布服务已有的关键词库。需要更新榜单时，单独发起采集任务。

### 2.1 四大零成本免费找词渠道

#### 渠道 1：SHEIN US 前台搜索框下拉联想（挖高频长尾搜索词）
1. 打开 SHEIN US 站点（英文界面，切至 US 区域），在搜索框输入子类目大词（如 `fluffy slippers`、`platform sandals`、`chunky loafers`）。
2. 记录下拉联想框出现的前 8–10 条完整短语——这些是 SHEIN 站内真实买家近期最高频的搜索词与长尾词。
3. 进阶技巧：在核心词后加空格再输入 `a / c / f / i / o / p / w` 等首字母（如 `fuzzy slippers w`），可快速挖出 `fuzzy slippers wedge`、`fuzzy slippers women indoor` 等高转化长尾词。

#### 渠道 2：SHEIN US 类目左侧筛选器（拿平台官方标准属性词）
1. 进入对应女鞋末级类目页（如 `Women Shoes > Slippers`）。
2. 直接抄录左侧筛选栏里的英文选项词：
   - **Toe（鞋头）**：`Open Toe`、`Square Toe`、`Round Toe`、`Pointed Toe`、`Peep Toe`
   - **Heel / Sole（跟型/鞋底）**：`Platform`、`Wedge`、`Chunky Heel`、`Block Heel`、`Kitten Heel`、`Flat`、`Stiletto`
   - **Style（风格）**：`Minimalist`、`Casual`、`Y2K`、`Dressy`、`Boho`、`Preppy`、`Cozy`、`Streetwear`
   - **Closure / Detail（闭合/工艺）**：`Slip-On`、`Lace-Up`、`Buckle`、`Ankle Strap`、`Ruched`、`Bow`、`Rhinestone`、`Faux Fur`
3. 这些词既是后台属性枚举，也是平台搜索权重最高的标准修饰词。

#### 渠道 3：站内 Best Sellers / Top Rated 前 10 爆款拆词（验证高转化词组合）
1. 在目标类目按 **Most Popular** 或 **Top Rated** 排序，挑出与你同款的 5–10 个爆款。
2. 拆解它们标题中**出现频率 ≥ 3 次**的词块（高频共现词就是该款型的“必带词”）。
3. 顺手扫 10 条高赞买家评论（Reviews），提取美国买家的真实口语表达用于详情描述（如 `cloud-like`、`easy to slip on`、`no break-in needed`、`true to size`、`super warm`）。

#### 渠道 4：免费趋势验证（仅换季/测新风格时用）
- **Google Trends（选 United States）**：对比两个同义词谁在美区搜索更高（例如对比 `fuzzy slippers` vs `fluffy slippers`、`platform slides` vs `wedge slides`）。
- **Pinterest 搜索联想**：抓取北美年轻女性最新的穿搭美学词（如 `coquette ballet flats`、`old money loafers`、`y2k chunky boots`），作为风格长尾词补充进标题或描述。

### 2.2 词表筛选三步法（30 秒淘汰废词）
拿到候选词后，只做三步过滤：
1. **核对商品事实**：鞋头、跟型和相对跟高、筒高、闭合、装饰、细分鞋型和主色，以同款对应色款的清晰实拍为准。比如 1688 写“方头”，实拍清楚显示杏仁头，就写 `Almond Toe`。图中看不清的外观留待核验。精确尺寸、尺码段、内里和鞋底成分、防滑及防水性能以已核验的对应规格为准。
2. **去重留强**：同义词在标题里最多留 1–2 个最高搜的（如 `Fluffy Faux Fur` 即可，不必同时堆 `Fluffy Fuzzy Furry Plush` 四个）。
3. **定级落位**：把留下的 8–10 个词按第 5 章配比分配到标题、属性和描述。

---

## 第 3 章：SHEIN US 爆款女鞋标题写法与黄金公式

### 3.1 通用黄金公式（2–3 段逗号结构）

```text
Women's + [主色/核心材质/最强视觉卖点] + [细分主品类词], [鞋头/跟型/闭合/剩余具体构造] + [同义品类大词], [For 适用季节 + 具体场景 / 已核验版型或风格尾标]
```

1. **第一段（前 55–65 字符，决定手机端首屏点击）**：放准确细分鞋型和最醒目的已核验卖点。全标题优先覆盖 2–3 个有区分度的结构或装饰细节（如搭扣、侧拉链、低粗跟）；能确定 `Riding Boots`、`Chelsea Boots`、`Mary Janes`、`Slingback Pumps` 时优先使用细分词。多色共用标题写共有卖点，单色款标题可写对应实拍主色。
2. **第二段（精准筛选词 + 同义大词，1 个逗号引出）**：承接鞋头、跟高/跟型、闭合方式等具体构造，并自然配一个高搜同义鞋型大词（如 `Riding Boots` 配 `Tall Boots`、`Slides` 配 `House Slippers`）。
3. **第三段（可选，第 2 个逗号引出）**：仅在有依据时补充适用季节 + 具体穿着场景（如 `For Fall & Winter Daily Wear`、`For Office & Party`），或已核验的版型/趋势尾标（如 `Wide Calf`、`Wide Fit`、`Balletcore`、`Y2K`、`Vacationcore`）。严禁写 `Casual Outings`、`Everyday Styling` 等空泛填充词；无补充依据时省略第三段。
4. **推荐 100–145 字符，硬上限 150，使用 `1–2` 个逗号（最多 3 段）**。对照实采 TOP 200（中位数 137 字符、59.5% 含 2 个及以上鞋类名词），该区间兼顾首屏可读性与长尾词覆盖；证据有限时允许短于 100 字符，严禁硬凑字数或堆砌 3+ 个逗号。

### 3.2 1688 原标题清洗三步法（实战示范）

以实拍的**黑色全包毛绒厚底坡跟一字拖**为例：

- **原始 1688 机翻/旧系统标题（反例）**：
  > ❌ `Women's Fluffy Open Toe Platform Slip-On Slippers Summer Beach Comfortable Non-Slip Plus Size Shoes`
  - **诊断**：
    1. `Summer Beach` 与全包毛绒底严重冲突（流量错配、点击转化双杀）；
    2. 漏掉可描述实物的 `Fuzzy`、`Wedge` 和 `Slides`；
    3. 前有 `Slippers` 后又拼泛词 `Shoes`（品类词重复）；
    4. 无真实大码证据硬塞 `Plus Size`、弱证据硬塞 `Non-Slip`；
    5. 连续 14 词 0 标点平铺堆砌，像关键词表。
- **Step 1 删废词与冲突词**：删除 `Summer Beach`、`Non-Slip`（无证据时）、`Plus Size`（无 EU 42+/US 10+ 时）、末尾冗余 `Shoes`。
- **Step 2 补全已核验卖点**：写清楚外观毛绒、坡跟厚底和一字拖结构。确认仿毛材质后可用 `Faux Fur`，`Cozy` 等体感词留给描述。
- **Step 3 按母语短语重组（正例）**：
  > ✅ `Women's Fluffy Faux Fur Platform Wedge Slides, Open-Toe Fuzzy House Slippers`

---

## 第 4 章：女鞋 6 大主流子类目专属公式、词库与爆款正反例

### 4.1 毛绒拖鞋 / 居家厚底拖（Fluffy / Fuzzy Slippers & Plush Slides）

- **专属公式**：`Women's + [已核验的毛绒外观与构造] + [Platform Slides/House Slippers] [, 次级鞋型或具体规格]`
- **四维核心词库**：

| 维度 | 高频推荐词（可直接组合） |
| :--- | :--- |
| **核心主词** | `House Slippers`, `Fuzzy Slippers`, `Fluffy Slides`, `Plush Slippers`, `Platform Slides` |
| **材质/构造** | `Faux Fur`, `Fluffy`, `Fuzzy`, `Plush`, `Fleece Lined`, `Open-Toe`, `Cross-Band`, `Platform Wedge`, `Chunky Platform`, `Slip-On`, `Closed-Toe` |
| **场景/风格** | `Indoor & Outdoor`, `Home Lounging`, `Bedroom`, `Cozy`, `Warm`, `Fall & Winter`, `Y2K`, `Dorm Living` |
| **高转化长尾词** | `fluffy faux fur platform wedge slides`, `cozy open toe house slippers`, `warm fuzzy slip on indoor outdoor slippers`, `plush cross band home slides` |

- **正反例对照**：
  - ❌ 反例：`Women's Fluffy Open Toe Platform Slip-On Slippers Summer Beach Comfortable Non-Slip Plus Size Shoes`
  - ✅ 正例：`Women's Fluffy Faux Fur Platform Wedge Slides, Open-Toe Fuzzy House Slippers`

---

### 4.2 凉鞋 / 一字凉拖（Sandals & Slide Sandals）

- **专属公式**：`Women's + [鞋头/鞋带/跟型] + [Slide Sandals/Strappy Sandals/Espadrille Wedges] [, 次级鞋型或具体规格]`
- **四维核心词库**：

| 维度 | 高频推荐词（可直接组合） |
| :--- | :--- |
| **核心主词** | `Slide Sandals`, `Flat Sandals`, `Wedge Sandals`, `Platform Sandals`, `Strappy Sandals`, `Flip Flops` |
| **材质/构造** | `Open-Toe`, `Square Toe`, `Crisscross Strap`, `Ankle Strap`, `Buckle`, `Braided`, `H-Band`, `Rhinestone`, `Cork Footbed`, `Chunky Platform`, `Espadrille Wedge`, `EVA` |
| **场景/风格** | `Summer`, `Beach`, `Vacation`, `Resort`, `Poolside`, `Boho`, `Minimalist`, `Dressy Casual`, `Everyday Walking` |
| **高转化长尾词** | `women braided square toe flat slide sandals`, `boho espadrille wedge platform summer sandals`, `dressy rhinestone strappy flat beach sandals`, `minimalist slip on vacation sandals` |

- **正反例对照**：
  - ❌ 反例：`Women's 2026 New Summer Beach Flat Sandals Roman Shoes Fashion Outdoor Wear Slippers`
  - ✅ 正例：`Women's Braided Square-Toe Slide Sandals, Crisscross Strap Flat Sandals`

---

### 4.3 乐福鞋 / 平底单鞋 / 玛丽珍（Loafers, Ballet Flats & Mary Janes）

- **专属公式**：`Women's + [鞋头/鞋面工艺/鞋底] + [Penny Loafers/Ballet Flats/Mary Janes] [, 次级鞋型或具体规格]`
- **四维核心词库**：

| 维度 | 高频推荐词（可直接组合） |
| :--- | :--- |
| **核心主词** | `Loafers`, `Penny Loafers`, `Ballet Flats`, `Mary Jane Flats`, `Slip-On Flats`, `Driving Moccasins` |
| **材质/构造** | `Square Toe`, `Round Toe`, `Pointed Toe`, `Chunky Lug Sole`, `Platform`, `Metal Buckle`, `Horsebit`, `Tassel`, `Bow Detail`, `Ankle Strap`, `Mesh`, `Patent`, `Suede-Look`, `Foldable` |
| **场景/风格** | `Office`, `Business Casual`, `Workwear`, `Preppy`, `Old Money`, `Coquette`, `Minimalist`, `Everyday Commute` |
| **高转化长尾词** | `chunky lug sole platform penny loafers`, `coquette bow strap mary jane ballet flats`, `minimalist square toe slip on work loafers`, `dressy pointed toe ballet flats for office` |

- **正反例对照**：
  - ❌ 反例：`Women's British Style Small Leather Shoes Thick Sole Loafers Student Flat Shoes All-Match`
  - ✅ 正例：`Women's Metal Buckle Penny Loafers, Slip-On Flats with Chunky Lug Soles`

---

### 4.4 高跟鞋 / 穆勒鞋 / 晚宴鞋（Heels, Pumps & Mules）

- **专属公式**：`Women's + [鞋头/装饰/跟型] + [Slingback Pumps/Kitten Heel Mules/Block Heel Sandals] [, 次级鞋型或具体规格]`
- **四维核心词库**：

| 维度 | 高频推荐词（可直接组合） |
| :--- | :--- |
| **核心主词** | `Stiletto Heels`, `Block Heel Sandals`, `Kitten Heel Mules`, `Slingback Pumps`, `Platform Heels`, `Dress Pumps` |
| **材质/构造** | `Pointed Toe`, `Square Toe`, `Open-Toe`, `Ankle Strap`, `Slingback`, `Lace-Up`, `Clear Strap`, `Rhinestone`, `Bow`, `Metallic`, `Patent`, `Low Kitten Heel`, `Chunky Block Heel` |
| **场景/风格** | `Dressy`, `Wedding Guest`, `Prom`, `Evening Party`, `Date Night`, `Cocktail`, `Office Chic`, `Elegant` |
| **高转化长尾词** | `pointed toe slingback kitten heel pumps`, `dressy rhinestone ankle strap stiletto sandals`, `chunky block heel open toe wedding sandals`, `minimalist square toe slip on heeled mules` |

- **正反例对照**：
  - ❌ 反例：`Women's Sexy High Heel Shoes Fairy Style Rhinestone Stiletto Banquet Sandals Waterproof Platform`
  - ✅ 正例：`Women's Burgundy Rhinestone Bow Slingback Pumps, Pointed-Toe Kitten Heels`

---

### 4.5 靴子（Ankle Boots, Chelsea Boots, Knee-High & Cowboy Boots）

- **专属公式**：`Women's + [鞋头/跟型/筒高/闭合] + [Riding Boots/Chelsea Boots/Combat Boots/Western Boots] [, 次级鞋型或具体规格]`
- **四维核心词库**：

| 维度 | 高频推荐词（可直接组合） |
| :--- | :--- |
| **核心主词** | `Ankle Boots`, `Chelsea Boots`, `Combat Boots`, `Knee-High Boots`, `Over-The-Knee Boots`, `Western Cowboy Boots`, `Snow Boots` |
| **材质/构造** | `Chunky Lug Sole`, `Block Heel`, `Platform`, `Pointed Toe`, `Square Toe`, `Side Zip`, `Lace-Up`, `Pull-On`, `Elastic Gore`, `Embroidered`, `Slouchy`, `Faux Suede`, `Fleece Lined` |
| **场景/风格** | `Fall & Winter`, `Streetwear`, `Edgy`, `Western`, `Country Concert`, `Festival`, `Casual Daily`, `Chic` |
| **高转化长尾词** | `chunky lug sole platform chelsea ankle boots`, `embroidered pointed toe western cowboy boots`, `faux suede block heel knee high boots`, `warm fleece lined mini platform winter boots` |

- **正反例对照**：
  - ❌ 反例：`Women's Autumn Winter Martin Boots Thick Bottom Short Boots Side Zipper Height Increasing Shoes`
  - ✅ 正例：`Women's Black Buckle Strap Riding Boots, Knee-High Side-Zip Boots with Low Block Heels`

---

### 4.6 运动鞋 / 厚底老爹鞋 / 帆布鞋（Sneakers, Chunky Dad Shoes & Platform Trainers）

- **专属公式**：`Women's + [表面纹理/鞋底/闭合] + [Platform Sneakers/Lace-Up Trainers/Garden Clogs/Water Shoes] [, 次级鞋型或具体规格]`
- **四维核心词库**：

| 维度 | 高频推荐词（可直接组合） |
| :--- | :--- |
| **核心主词** | `Chunky Sneakers`, `Platform Sneakers`, `Low-Top Sneakers`, `Walking Sneakers`, `Canvas Sneakers`, `Slip-On Sneakers` |
| **材质/构造** | `Mesh`, `Breathable Knit`, `Colorblock`, `Lace-Up`, `Slip-On`, `Chunky Sole`, `Platform Sole`, `Cushioned`, `Lightweight`, `Retro`, `Round Toe` |
| **场景/风格** | `Everyday Walking`, `Casual Streetwear`, `Athleisure`, `Travel`, `Commute`, `Gym & Fitness`（仅限运动功能款）, `Y2K`, `Retro` |
| **高转化长尾词** | `y2k chunky platform lace up dad sneakers`, `breathable mesh lightweight casual walking sneakers`, `retro colorblock low top streetwear trainers`, `minimalist white platform everyday sneakers` |

- **正反例对照**：
  - ❌ 反例：`Women's 2026 New Breathable Dad Shoes Sports Running Shoes Thick Sole Casual Sneakers Hot Sale`
  - ✅ 正例：`Women's Chunky Platform Lace-Up Sneakers, Colorblock Mesh Low-Top Trainers`

---

## 第 5 章：标题、属性、描述与 `searchKeywords` 的协同埋词策略

### 5.1 8–10 条 `searchKeywords` 的标准配比
无论是人工运营整理词单，还是系统生成 `searchKeywords`，都按 **2 : 3 : 4** 结构规划（共 8–10 条，去重、纯小写自然短语）：

1. **2 条核心品类大词组合**：锁定主流量池（如 `fluffy platform slippers`、`faux fur slides`）。
2. **3 条精准属性修饰词组合**：覆盖鞋头、鞋底、闭合方式（如 `open toe wedge slippers`、`chunky platform house slides`、`slip on plush slippers`）。
3. **3–5 条高转化场景/风格长尾词**：承接精准买家的差异化搜法（如 `cozy indoor outdoor fur slippers`、`warm winter bedroom slides`、`y2k fuzzy platform sandals`、`black fluffy wedge house slippers`）。

### 5.2 三大落位的互补与去重原则

| 落位位置 | 放什么词 | 严禁做什么 |
| :--- | :--- | :--- |
| **标题（Title）** | 准确鞋型和 2–3 个有证据的结构或装饰卖点。需要时用后段补充具体规格或同义鞋型 | 避免重复品类词、泛场景填充词和标题末尾的泛词 `Shoes` |
| **平台属性（Attributes）** | 从目标末级类目的当前有效枚举选择。鞋头、跟型、闭合等用实拍确认，尺码、材质成分和性能用已核验规格确认。必填项缺证据时留待复核 | 避免从榜单词或草稿文案反推属性，如凭 `Beach` 热度给毛绒拖勾沙滩场景 |
| **详情描述（Description）** | 1–2 句自然 Hook 加 3–4 条要点，覆盖可见构造和已确认规格。有实拍依据时，用其中一条说明适合的场合、环境或气候 | 避免衣物搭配、无依据的环境气候推断、独立 `Keywords:` 词表和供应链信息 |

### 5.3 写一个有依据的适用场景

先看同款实拍里的上脚环境、动作和鞋的构造。只挑一项最有证据的使用场景，用一句英文说明。例如，实拍是日常户外上脚的骑士靴，可以写 `Wear these riding boots for a casual weekend outing.` 明确露趾的凉鞋可以写适合温暖天气。图里只有布景，且鞋款结构也无法支持具体用途时，省略这条。气候和环境建议只写能确认的范围，防水、防滑、保暖等级等性能仍需核验资料。

---

## 第 6 章：高危红线、材质场景互斥与中式直译黑名单矩阵

### 6.1 材质 × 场景互斥矩阵（严禁同时出现）

| 商品视觉/材质特征 | 严禁出现的冲突词 | 应替换为 |
| :--- | :--- | :--- |
| **毛绒 / 仿毛 / 羊羔毛**（`Fluffy / Faux Fur / Fuzzy / Plush / Fleece / Shearling`） | `Summer`, `Beach`, `Pool`, `Shower`, `Waterproof`, `Quick-Dry` | `Indoor & Outdoor`, `Home`, `Cozy`, `Warm`, `Fall & Winter`, `Lounging` |
| **塑胶凉拖 / 浴室拖**（`EVA / PVC / Rubber Slides`） | `Warm`, `Winter`, `Plush`, `Fleece`, `Cozy`, `Faux Fur` | 按实物选 `Molded Slides`、`Shower Slides` 或已确认的场景词 |
| **露趾或细带凉鞋**（`Open-Toe / Strappy Sandals`） | `Winter`, `Snow` | 写鞋带、鞋头、跟型或确实适用的季节 |
| **细高跟 / 晚宴水钻鞋**（`Stiletto / Rhinestone Evening Pumps`） | `Walking`, `Running`, `Hiking`, `Beach`, `Home Slippers` | `Wedding`, `Party`, `Prom`, `Date Night`, `Dressy`, `Cocktail` |
| **雪地靴 / 厚绒短靴**（`Snow Boots / Fleece-Lined Boots`） | `Summer`, `Breathable Mesh`, `Beach`, `Sandals` | `Winter`, `Cold Weather`, `Warm`, `Cozy`, `Everyday Fall & Winter` |

互斥规则以整鞋结构和用途为准，适用于标题、描述和关键词。橡胶外底的加绒靴仍按靴子判断。

### 6.2 必须绑定真实 SKU / 参数证据的承诺词清单

以下词汇**默认禁止写入标题**，只有满足右列硬条件时才允许使用：

| 承诺词 | 允许写入的硬证据条件 |
| :--- | :--- |
| `Plus Size` / `Extended Sizes` | SKU 尺码表真实覆盖大码（女鞋至少含 EU 42+ / US 10+ / XXL+） |
| `Wide Fit` / `Wide Width` | 商品明确为加宽楦型且参数/说明已标注 |
| `Non-Slip` / `Anti-Slip` | 有相应商品的已核验防滑参数或测试资料。实拍纹路可写成 `Textured Outsole` |
| `Waterproof` | 对应款的防水性能有已核验的规格或测试资料。`Platform` 描述厚底结构 |
| `Genuine Leather` / `Real Suede` / `Memory Foam` | 有对应款的真实材质规格。证据缺失时省略材质声明 |

### 6.3 1688 中式直译 & 营销水词黑名单

| 严禁出现（黑名单） | 问题类型 | 正确美式替代 |
| :--- | :--- | :--- |
| `Home Shoes` | 中式直译 | `House Slippers` / `Indoor Slides` |
| `Outdoor Wear Slippers` | 中式直译 | `Indoor & Outdoor Slides` |
| `Waterproof Platform` | “防水台”误译 | `Platform Sole` / `Chunky Platform` |
| `Big Size` | 中式直译 | 有真实大码用 `Extended Sizes` / `Plus Size`，否则删除 |
| `Height Increasing` | 中式直译 | `Platform` / `Chunky Heel` / `Wedge` |
| `All-Match` / `Versatile All-Match` | “百搭”直译 | `Everyday` / `Easy-to-Style` / `Minimalist` |
| `Fairy Style` / `British Style` / `INS Style` | 中式风格词 | `Romantic / Coquette` / `Preppy` / `Trendy / Chic` |
| `For Women Girls` | 中式拼接 | 统一用 `Women's` 开头即可 |
| `2026 New` / `Hot Sale` / `Cross-Border` / `In Stock` | 1688 营销/供应链水词 | 直接删除 |
| `Casual Outings` / `Everyday Styling` / `Fashionable Wear` / `Daily Outfits` | 标题和搜索词中的泛化场景填充词 | 删除，或补充已核验的鞋型、闭合方式和跟型等具体信息 |
| `...Slippers ... Shoes` / `...Sandals ... Shoes` | 品类主词与泛词重复 | 删除末尾 `Shoes` |
| 知名品牌词（如 `UGG`, `Crocs`, `Birkenstock`, `Chanel`） | **严重侵权红线** | 绝不出现，改写结构特征词（如 `Cork Footbed Slides`、`Mini Platform Fleece Boots`） |

---

## 第 7 章：发品 1 分钟自查清单 & 后续系统衔接

### 7.1 运营发品前自查清单

- [ ] 标题推荐 **100–145 字符**（硬上限 **150 字符**）。短于 100 时已检查是否遗漏真实卖点或同义鞋型，多出的字符全部用于具体构造、同义大词或有依据的季节/场景词。
- [ ] 标题前 **60 字符**包含实拍确认的细分鞋型和最强卖点。有 2–3 个已确认的结构或装饰亮点时，标题已覆盖。
- [ ] 标题采用清晰的 2–3 段结构（**`0–2` 个逗号**），没有超过 2 个逗号的碎片堆砌或连续 12+ 词的无标点词海。
- [ ] 第二、三段只有具体规格、贴合的同义鞋型或有依据的季节/具体场景/版型风格尾标；标题和关键词已清除 `Casual Outings` 等泛化填充词。
- [ ] 标题、描述和关键词均通过整鞋材质场景检查。实拍与 1688 参数冲突的外观取值已按实拍纠正。
- [ ] 已有 `Slippers / Slides / Sandals / Loafers / Boots / Heels / Sneakers` 时，末尾是否已删掉冗余的 `Shoes`？
- [ ] 若出现 `Plus Size`、`Non-Slip`、`Waterproof`，是否都有真实尺码/参数证据？
- [ ] 是否已彻底清零中式直译词（`Home Shoes`、`Waterproof Platform`、`Big Size`、`2026 New`、`All-Match`）与品牌侵权词？
- [ ] 平台属性按目标类目有效枚举和已核验证据填报，缺证据的必填项已标待复核。
- [ ] 有可核验的穿着场合、环境或气候时，描述是否恰好写了一条具体建议？没有依据时是否省略？描述同时检查无货号、发货天数或产地泄露。
- [ ] 8–10 条 `searchKeywords` 是否符合“2 核心大词 + 3 属性词 + 3–5 长尾词”配比？

### 7.2 发布服务中的执行方式

草稿 AI 根据视觉简报优先选择女鞋子类目的示例和词库。有实拍场景依据时，生成后自动把通过质检的一条用途建议加到描述。首轮生成和自动重写都使用本页的标题和描述规则。服务会检查可明确识别的外观冲突、细分鞋型遗漏、填充词、材质场景冲突和无依据的承诺。最强卖点的选择及其位置仍按实拍核对。平台属性由属性流程填报，发布确认时复核。

---

## 第 8 章：SHEIN US 官方热销榜实采词库快照（2026/12/02–2026/12/08）

> **数据来源**：紫鸟店铺「鞋06」（`shein-us` 半托管后台 `market-analysis?activity=MarketingGoodsRank`），类目「女士鞋子（Women Shoes）」，近 7 天热销榜 TOP 200（200/200 条完整采集）。

### 8.1 全类目官方关联热搜词 TOP 榜（按上榜商品关联频次）

| 排名 | 官方关联热搜词（原文） | 关联频次 | 词类归属与运营洞察 |
| :---: | :--- | :---: | :--- |
| 1 | `boots for women` | 40 | 靴子第一核心搜词（全榜靴子合计 53 款） |
| 2 | `sandals` / `sandals for women` | 33 / 24 | 凉鞋全年常青核心大词（合计 55 款，含平底/高跟/度假） |
| 3 | `slippers` / `slippers women` | 24 / 14 | 居家毛绒拖鞋核心大词（家居拖鞋 30 款） |
| 4 | `heels` / `heels for women` | 19 / 5 | 高跟凉鞋 + 浅口高跟核心大词 |
| 5 | `flats` / `ballet flats` | 15 / 9 | 平底单鞋核心搜词，**芭蕾平底鞋（`ballet flats`）**转化极强 |
| 6 | `black boots` / `brown boots` | 11 / 4 | **颜色+品类高转化词**：靴子必带真实颜色词 |
| 7 | `fur boots` / `winter boots` | 10 / 2 | 毛绒靴/雪地靴冬季强需求词（中筒靴 15 款中占 6 款） |
| 8 | `burgundy heels` / `black heels` / `gold heels` | 7 / 5 / 4 | **美区爆火颜色词**：勃艮第酒红（`burgundy`）与金色（`gold`）高跟鞋在 12 月节日季表现突出 |
| 9 | `slides` / `flip flops` / `house shoes` | 3 / 3 / 2 | 拖鞋细分入口（`slides`、`flip flops` 优先放标题；`house shoes` 建议标题用 `house slippers`） |
| 10 | `kitten heels` / `wedges` | 2 / 2 | 细跟低跟（猫跟）与坡跟专属高转化搜词 |
| 11 | `toe shoes` / `water shoes` / `cruise essentials` | 4 / 3 / 1 | 细分黑马品类（五指赤足训练鞋、涉水/邮轮度假鞋） |
| 12 | `christmas slippers` / `cheetah print` | 1 / 1 | 节日季与流行花纹长尾词（圣诞节、豹纹） |

> **西语客群信号（SHEIN US 站内）**：实采出现高频西语搜索词 `botas para mujer`(13)、`zapatos de mujer`(6)、`sandalias de mujer`(5)、`pantuflas de mujer`(3)、`tacones`(2)，说明美区拉美裔客群在靴子、凉鞋、毛拖、高跟鞋上购买力极强（标题仍保持英文即可，平台会自动跨语言匹配）。

### 8.2 按细分类目聚合的官方关联热搜词表

| SHEIN 细分类目 | TOP 200 上榜数 | 官方高频关联热搜词（按频次排序） |
| :--- | :---: | :--- |
| **平底凉鞋（Women Flat Sandals）** | 31 款 | `sandals`(23), `sandals for women`(19), `brown sandals`(2), `gold sandals`(2), `black sandals`(2), `flip flops`, `slides` |
| **家居拖鞋（Women Home Slippers）** | 30 款 | `slippers`(23), `slippers women`(14), `slides`(2), `christmas slippers`, `cheetah print` |
| **平底单鞋（Women Flats）** | 26 款 | `flats`(13), `ballet flats`(9), `shoes for women`(12), `winter shoes`, `red shoes`, `yellow shoes` |
| **高跟凉鞋（Women Heeled Sandals）** | 20 款 | `heels`(8), `gold heels`(4), `black heels`(3), `heels for women`(3), `kitten heels`(2) |
| **及膝靴（Women Knee-High Boots）** | 17 款 | `boots for women`(11), `black boots`(6), `heels`(2), `brown boots`, `burgundy boots`, `fur boots` |
| **及踝靴/短靴（Women Ankle Boots & Booties）** | 15 款 | `boots for women`(11), `black boots`(2), `fur boots`, `women boots` |
| **中筒靴（Women Mid-Calf Boots）** | 15 款 | `boots for women`(12), `fur boots`(6), `black boots`(3), `brown boots`(3), `furry boots`, `winter boots` |
| **浅口高跟鞋（Women Pumps）** | 13 款 | `heels`(8), `burgundy heels`(6), `black heels`(2), `heels for women`(2), `black heels for women` |
| **人字拖（Women Flip-Flops）** | 7 款 | `sandals`(7), `sandals for women`(4), `flip flops`(2), `black sandals`, `white sandals`, `pink sandals` |
| **厚底/坡跟凉鞋（Platforms & Wedge Sandals）** | 4 款 | `wedges`(2), `wedges heels for women`, `heels`, `sandals` |
| **过膝靴（Over-the-Knee Boots）** | 3 款 | `boots for women`(2), `fur boots`, `thigh high boots women` |
| **雪地靴（Women Snow Boots）** | 3 款 | `boots for women`(3), `fur boots`, `winter boots` |
| **训练鞋 / 涉水鞋 / 休闲运动鞋** | 4 / 3 / 3 款 | `toe shoes`(4), `finger shoes` / `water shoes`(3), `water shoes women`(2), `cruise essentials`, `swim shoes` / `sneakers for women` |

### 8.3 从 200 条真实热销英文标题反推的高频视觉修饰词

在 200 条上榜英文标题中，出现频次最高的视觉与结构词为：
- **鞋头与鞋面**：`toe`(106)、`round`(31)、`square`(29)、`strap`(29)、`pointed`(24)、`bow`(21)
- **鞋底与跟型**：`flat`(76)、`heel`(52)、`high`(43)、`sole`(27)、`slip-on`(31)
- **季节与质感**：`winter`(70)、`summer`(46)、`warm`(42)、`soft`(38)、`autumn`(31)、`plush`(23)、`faux`(23)、`fluffy`(20)
- **场景与风格**：`fashion`(54)、`outdoor`(38)、`casual`(36)、`beach`(35)、`indoor`(30)、`elegant`(30)、`party`(27)、`black`(27)、`home`(24)、`daily`(21)

> **实操增量结论**：相比泛词，美区女鞋爆款标题如果能准确带上**高搜颜色词**（如 `Black`、`Brown`、`Burgundy`、`Gold`）与**强视觉构造词**（如 `Buckle Strap`、`Bow`、`Kitten Heel`、`Fur / Fluffy`、`Round / Square / Pointed Toe`），能直接命中 `black boots`、`burgundy heels`、`gold heels`、`fur boots`、`ballet flats` 等官方高转化热搜词。

### 8.4 官方热门搜索词（Popular Searches TOP 200）精华与完整词表

- **完整 200 条原始表（含热度区间、增长率与细分类目）**：[shein-us-women-shoes-popular-searches.csv](data/shein-us-women-shoes-popular-searches.csv)

| 子类目分组 | 上榜词数 | 高热度官方搜索词（热度区间 / 增长率） |
| :--- | :---: | :--- |
| **靴子（Boots）** | 71 条 | `boots`(250k-500k/+26.52%)、`boots for women`(100k-250k/+18.7%)、`black boots`(75k-100k/+12.39%)、`fur boots`(50k-75k/+16.11%)、`brown boots`(50k-75k/+23.37%)、`burgundy boots`(25k-50k/+8.67%)、`winter boots`(25k-50k/+28.16%)、`wide calf boot women`(7.5k-10k/+5.29%) |
| **高跟/浅口鞋（Heels & Pumps）** | 40 条 | `heels`(100k-250k/+9.61%)、`black heels`(75k-100k/+3.48%)、`heels for women`(50k-75k/+4.19%)、`gold heels`(25k-50k/+1.58%)、`burgundy heels`(25k-50k/+5.38%)、`white heels`(25k-50k/+0.51%)、`red heels`(25k-50k/+5.3%)、`kitten heels`(25k-50k/+16.79%)、`silver heels`(10k-25k/+6.74%) |
| **平底/乐福（Flats & Loafers）** | 36 条 | `flats`(25k-50k/+13.76%)、`ballet flats`、`black shoes`(25k-50k/+6.99%)、`red shoes`(25k-50k/+3.14%)、`brown shoes`(10k-25k/+12.09%)、`dress shoes`(7.5k-10k/+8.1%) |
| **凉鞋/凉拖（Sandals & Slides）** | 24 条 | `sandals`(50k-75k/+13.99%)、`sandals for women`(50k-75k/+7.72%)、`slides`(25k-50k/+10.32%)、`white sandals`(10k-25k/+10.45%)、`black sandals`(10k-25k/+10.02%)、`wedges`(10k-25k/+6.74%)、`platform shoes`(10k-25k/+12.72%)、`flip flops`(10k-25k/+14.95%)、`gold sandals`(10k-25k/+10.79%) |
| **毛拖/居家拖（Slippers）** | 13 条 | `slippers`(50k-75k/+18.68%)、`slippers women`(25k-50k/+14.58%)、`house slippers`(5k-7.5k/+6.55%)、`christmas gifts`(7.5k-10k/+23.15%)、`cheetah print`(5k-7.5k/+18.09%)、`leopard print`(5k-7.5k/+14.22%) |
| **运动/洞洞鞋/雨靴（Sneakers & Others）** | 16 条 | `clogs`(10k-25k/+23.79%)、`clogs for women`(10k-25k/+28.93%)、`sneakers`(10k-25k/+19.15%)、`sneakers for women`(10k-25k/+18.53%)、`white shoes`(10k-25k/+7.73%)、`rain boots for women`(10k-25k/+12.3%)、`toe shoes`(10k-25k/+3.85%)、`y2k shoes`(5k-7.5k/+22.59%) |

### 8.5 官方飙升搜索词（Fast-Growing Searches TOP 200）精华与合规避坑

- **完整 200 条原始表（含热度区间、增长率与细分类目）**：[shein-us-women-shoes-fast-growing-searches.csv](data/shein-us-women-shoes-fast-growing-searches.csv)

**供趋势比较的候选词（按品类）**：
- **靴子**：`cowgirl boots women`（+14.52%）、`red boots for women`（+13.28%）、`black fur boots`（+6.84%）、`white boots`（+5.37%）、`wide calf boot women`（+5.29%，仅限真实加宽靴筒）、`fur heels`（+3.16%）、`fur boots women`（+2.32%）
- **高跟/派对鞋**：`blue heels`（+15.72%）、`red heels for women`（+9.7%）、`pink heels`（+8.08%）、`silver heels`（+6.74%）、`burgundy heels`（+5.38%）、`clear heels`（+1.93%）、`wedge heels`（+1.23%）
- **凉鞋/度假鞋**：`sandals for women vacation`（+3.68%）、`platform sandals`（+8.76%）、`pink sandals`（+9.13%）、`black sandals for women`（+7.67%）、`white sandals for women`（+6.4%）
- **毛拖/休闲**：`cheetah print`（+18.09%）、`leopard print`（+14.22%）、`clogs for women`（+28.93%）、`y2k shoes`（+22.59%）、`tennis shoes women`（+15.27%）

> **高危侵权/违规词警示（榜单真实出现，严禁照抄进标题！）**：
> - 品牌/IP 侵权词：`uggs`、`crocs`、`hello kitty`、`harry potter`、`cuccoo`、`motf`（仅用于理解买家需求，写标题时必须改写为中性款式词，如 `Mini Platform Fleece Boots`、`Garden Clogs`）。
> - 商标风险词：`red bottom heels`（涉及红底鞋商标风险，禁止写入标题）。
> - 促销/低质词：`clearance`（`boots for women clearance`、`shoes for women clearance`）、`nasty heel`（俚语低俗风险）均不建议写入商品标题。
