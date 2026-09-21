# 07 — 卡住的发布尝试永久阻塞同一店铺的后续发布

Status: resolved

Type: task

## Problem

商品池里对 `女鞋-002` 发布「Women's Square Toe Thong Sandals …」时，弹窗报
「该店铺已有进行中的发布，请到发布调度台确认结果后再重试」，之后无论重试多少次都停在同一条提示；
发布调度台里这条记录只有状态，没有任何可以推进或放弃它的操作，形成死路。

## Evidence

- 记录：`publication_attempts` 中 `8d3feefe-f2ea-49fd-9d13-2cde830deb22`，店铺
  `911082e8`（女鞋-002），状态 `awaiting_connection`，`platform_reason` 为
  `The open SHEIN session belongs to a different store.`，创建于 2026-09-14T04:04:40Z。
- 该尝试之后的三次发布（04:08:26、04:08:46、04:10:05）全部 `successCount: 0`；
  `publication_attempts` 里始终只有这一条非终态记录。
- `assertNoActivePublication` 只放过 `failed` / `rejected`，`awaiting_connection` 被当成
  「进行中的发布」，而 `connectStore` 之外没有任何流程会把这类尝试重新排队。

根因有三处：

1. `openManagedSession` 在 `store open` 之后只读一次页面身份。卖家后台还没渲染出店铺号时，
   页面在卖家域但读不到任何店铺号，被直接判成 `store_mismatch`，发布尝试因此停在
   `awaiting_connection`（`fillAndVerify` 原样返回 `connection_required`）。
2. `confirmPublication` 复用到同一份草稿 revision 的旧尝试时直接返回，不区分状态。
   尝试变成 `failed` 之后，再点「进入发布页面」会返回 `ok: true`，但**不会重新排队任何任务**：
   界面显示已启动，浏览器不会打开，用户看到的就是「点了没反应」。`rejected` 同理。
3. `fillAndVerify` 只靠点击「商品 → 商品发布 → 类目卡片」导航。店铺窗口本来停在卖家中心首页时
   `store open --url` 不会真正导航，点出来的发布页主体是空白的，
   于是填表脚本在空白页上比对出 18 项差异（`field:47, title, description, sku-matrix …`）。

## Answer

- `services/store-service/src/ziniao-browser.ts`：`readExpectedStoreStatus` 增加 `loading`
  状态，只有确实读到另一个店铺号才判定串店；`openManagedSession` 改为
  `waitForStoreIdentity`（默认 15s、`identityWaitMs` 可覆盖，超时按未登录处理）。
  `waitForExpectedStore` 遇到 `store_mismatch` 立即返回，不再空等到登录超时。
- `services/publishing-service/src/platform-draft-publication.ts`：`assertNoActivePublication`
  不再把 `awaiting_connection` 当成进行中的发布。
- `services/publishing-service/src/publication-lifecycle.ts`：`confirmPublication` 复用到已有尝试时，
  若它停在 `awaiting_connection` / `failed` / `rejected`（都没有向平台提交成功过），
  由 `requeueRetryableAttempt` 放回 `queued`，交给 worker 继续；已有结果或正在提交的尝试不动。
- `services/store-service/src/ziniao-browser.ts`：`fillAndVerify` 在填表前先确认是否已经停在编辑器页，
  否则显式 `page visit` 到 `sheinPublishingUrl`——与 `readRules` 里已有的做法一致
  （`store open --url` 不会导航已打开的窗口）。
- `apps/web`：发布调度台显示尝试的 `platformReason`，卡住时能看到具体原因。

回归测试：`services/store-service/tests/ziniao-browser.test.ts`（渲染前不误判串店、确实串店仍报错）、
`services/store-service/tests/ziniao-browser.test.ts`（填表前显式打开发布页、已在编辑器页则不重新加载）、
`services/publishing-service/tests/publication-lifecycle.test.ts`（会话未就绪的尝试可以重试并继续；
失败过的尝试重新排队而不是原样返回）。

## Comments

- 2026-09-14：`npm test`（459 个用例）、`npm run typecheck` 通过；新增用例在还原修复后都会失败，
  确认覆盖的是本次缺陷。剩余 `npm run lint` 的 1 个 error 在未改动的
  `platform-product-spec-selector.tsx`，与本次修改无关。
- 2026-09-14：用真实店铺复现修复后的路径——`POST /api/publishing/platform-drafts/d115fc89/publish`
  返回 `ok` 且尝试从 `failed` 回到 `queued`、worker 真的跑了一遍
  （`04:58:34 platform_draft_published` → `04:58:35 publication_form_failed`），
  女鞋-002 窗口停在 `https://sellerhub.shein.com/#/spmc/commodities-category/...`、页面已渲染。
  仍会停在填表差异上，因为选类目→编辑器 DOM 的自动填写属于本 spec 未完成的
  `issues/04-fill-shein-form-from-draft.md` 范围。
