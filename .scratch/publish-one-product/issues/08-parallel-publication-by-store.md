# 08 - 多店铺并行、同店铺串行的发布调度

Status: ready-for-human

Type: task

Blocked by: 09

## Problem Statement

当前发布流程缺少一致的并发边界。发布 worker 虽然会并发处理不同店铺，但只依赖进程内运行标记和普通查询，多个 worker 可能重复领取同一发布尝试；店铺服务只统计正在执行的浏览器动作，没有按目标店铺串行，因此同一店铺的规则读取、填表、提交、状态同步和会话模式切换可能交错。

紫鸟页面动作目前主要依赖 `store-id` 和当前页面，没有在首次进入编辑器后固定、记录并持续校验 `target-id`。同店存在多个标签页、窗口重开、导航切换或其他店铺同时运行时，动作可能落到错误页面。上传及 macOS 系统授权弹窗又是机器级资源，如果与普通填表共用全局锁，会拖慢所有店铺；如果完全不加锁，则会争抢系统弹窗和本地文件授权。

用户需要稳定的并发模型：不同目标店铺可以同时推进，同一目标店铺的全部浏览器动作严格串行；某家店铺卡住、登录失效或等待授权时，不得拖住其他店铺的普通步骤，也不得发生串店、串标签或交叉上传。

## Solution

把并发控制放到真实资源的所有者处：发布服务负责跨店调度和数据库原子领取，店铺服务负责每店浏览器队列，紫鸟适配器负责固定页面目标，上传协调器负责机器级上传与系统授权门控，provider 切换协调器负责排空已经接收的浏览器动作。

第一阶段最多同时运行两个不同目标店铺。每个 worker 周期只领取每家店铺最早的一项可执行步骤，并通过持久 claim 防止多个 worker 重复领取。同店后续尝试保留业务状态，同时向 API 和界面暴露 `waiting_for_store_lane` 执行状态。

普通导航、DOM 执行和可信点击不使用全局填表锁。实际上传调用使用机器级互斥锁；系统授权 challenge 存在时使用独立上传门控暂停新的上传，但不占用店铺执行通道，也不阻塞其他店铺的非上传步骤。

每次发布首次进入编辑器时绑定并核对应用目标店铺 ID、紫鸟外部店铺 ID、SHEIN 平台店铺 ID、浏览器目标 ID、草稿修订 ID 和当前商品货号。绑定后所有紫鸟页面命令必须同时携带固定的 `store-id` 与 `target-id`。导航、刷新、窗口重开或目标失效后必须重新绑定并再次核对身份；身份不匹配时立即停止该店，不自动搜索或切换到其他窗口。

真实验收只使用两家店铺并停在人工复核终点，不点击最终发布。双店核对通过后再单独把并发上限从 2 调整为 4。

## User Stories

1. As a merchant operator, I want two different stores to fill forms concurrently, so that one slow store does not serialize all publication work.
2. As a merchant operator, I want all browser actions for one store to run in order, so that fields and page state cannot be changed by overlapping attempts.
3. As a merchant operator, I want the first production concurrency limit to be two stores, so that isolation can be proven before increasing load.
4. As a merchant operator, I want the concurrency limit increased to four only after dual-store validation, so that scaling is an explicit operational decision.
5. As a merchant operator, I want a later attempt for the same store to show that it is waiting for the store lane, so that a quiet task is not mistaken for a stalled task.
6. As a merchant operator, I want attempts for other stores to keep moving when one store is waiting for login, so that authentication problems remain isolated.
7. As a merchant operator, I want attempts for other stores to keep moving when one store times out, so that one unstable proxy does not cancel a batch.
8. As a merchant operator, I want attempts for other stores to keep moving when one store page crashes, so that recovery has store-level scope.
9. As a merchant operator, I want attempts for other stores to keep moving while one store waits for upload authorization, so that human response time does not occupy a worker lane.
10. As a merchant operator, I want uploads serialized across the machine, so that local file dialogs and system authorization prompts do not overlap.
11. As a merchant operator, I want a waiting upload to be visible as an explicit state, so that I can distinguish resource contention from a broken task.
12. As a merchant operator, I want ordinary navigation and form filling to remain parallel across stores, so that the upload lock does not become a global workflow lock.
13. As a merchant operator, I want a pending system upload authorization to pause new uploads only, so that non-upload work remains available.
14. As a merchant operator, I want the upload lock released immediately after an upload call returns, so that user authorization waiting never owns the mutex.
15. As a merchant operator, I want provider switching to stop admission of new browser steps, so that the old provider can reach a safe point.
16. As a merchant operator, I want provider switching to wait for active and already queued store actions, so that no window is closed in the middle of a step.
17. As a merchant operator, I want new browser actions to receive a clear busy response while provider switching is in progress, so that callers can retry intentionally.
18. As a merchant operator, I want each publication attempt tied to the intended application store, so that the result cannot be assigned to another store.
19. As a merchant operator, I want each Ziniao session tied to the expected external store ID, so that local browser routing is auditable.
20. As a merchant operator, I want the visible SHEIN store ID checked before form work begins, so that a reused login cannot publish into the wrong store.
21. As a merchant operator, I want the browser target ID fixed after editor entry, so that later commands cannot silently select the current or first tab.
22. As a merchant operator, I want the draft revision recorded with the browser binding, so that an old page cannot be filled with a newer revision by accident.
23. As a merchant operator, I want the current product code checked with the binding, so that two products in the same store cannot cross-fill.
24. As a merchant operator, I want navigation and window reopening to invalidate the old target binding, so that stale target IDs are never trusted.
25. As a merchant operator, I want a newly acquired target checked again before use, so that recovery does not weaken identity guarantees.
26. As a merchant operator, I want an identity mismatch to stop only the affected store, so that the system never guesses another usable tab.
27. As a merchant operator, I want a trusted-click interaction failure retried only for the same store and step, so that another store's page is untouched.
28. As a merchant operator, I want a headless reused session recovered by reopening only that store visibly, so that trusted clicks can work without restarting every store.
29. As a merchant operator, I want one bounded visible-session recovery attempt, so that a persistent page defect does not enter an infinite loop.
30. As a service operator, I want publication work claimed atomically in the database, so that multiple worker processes cannot execute the same attempt.
31. As a service operator, I want claims to contain owner, acquisition time, heartbeat and next-attempt time, so that live and abandoned work can be distinguished.
32. As a service operator, I want long browser steps to refresh their heartbeat, so that healthy work is not reclaimed as stale.
33. As a service operator, I want stale filling work requeued after its claim expires, so that a crashed worker does not block a store forever.
34. As a service operator, I want stale submitting work changed to result unknown, so that a possibly accepted platform submission is never repeated automatically.
35. As a service operator, I want only the earliest due attempt for each store to be claimable, so that same-store ordering is deterministic.
36. As a service operator, I want a worker cycle to claim at most two distinct stores, so that the initial concurrency cap is enforced across processes.
37. As a service operator, I want a claim released on every completed, failed, blocked or requeued path, so that store lanes cannot leak.
38. As a service operator, I want retry scheduling to use `nextAttemptAt`, so that a busy store or upload gate does not spin continuously.
39. As a developer, I want browser failures to carry store, attempt, step and target identity, so that logs explain exactly which lane failed.
40. As a developer, I want the target binding included in adapter results and diagnostics, so that cross-store isolation can be asserted without inspecting private maps.
41. As a developer, I want failure in store A to leave store B's durable status unchanged, so that failure isolation is testable as external behavior.
42. As a developer, I want store queue cleanup after the last waiter completes, so that long-running services do not retain idle lane objects.
43. As a developer, I want SQLite tests and PostgreSQL production to share the same claim semantics, so that local success reflects deployment behavior.
44. As a reviewer, I want real dual-store validation to stop before final publish, so that concurrency testing cannot accidentally list products.
45. As a reviewer, I want titles, product codes, colors, sizes, SKU rows and uploaded files checked separately for both stores, so that subtle cross-contamination is detected.

## Implementation Decisions

- Preserve current ownership: publishing service owns publication attempts and scheduling; store service owns browser operations and sessions; the Ziniao adapter owns page target routing; local uploads are a store-service machine resource.
- Add a small FIFO keyed queue to store service. The key is the application `storeId`. The queue must clean up an idle key after its final action settles.
- Route connect, publishing-page opening, rule reads, category catalog reads, form steps, submit, status sync and upload-authorization confirmation through the same store queue. Session visible/headless transitions performed by an adapter are part of that queued action.
- Count an operation as admitted before it waits in a store queue. Provider switching sets an admission barrier, waits for both running and queued admitted operations to finish, changes the provider, and only then closes sessions owned by the previous provider.
- Requests arriving after the provider admission barrier is raised fail with the existing provider-busy problem response and may be retried by their caller. The switch timeout remains bounded and must never force-close a window while an action is active.
- Do not introduce a global lock for form filling, DOM execution, navigation or trusted clicks. A short global trusted-click lock is deferred unless real dual-store evidence proves focus stealing between stores.
- Split publication browser execution into durable steps. The required minimum steps are editor binding, basic information, attributes, variants, sales/package data, media upload, SKU verification, manual review or automatic submission, and status sync. A worker cycle executes at most one step for each claimed store.
- Keep publication business status separate from scheduler/resource state. Expose an execution state such as `running`, `waiting_for_store_lane`, `waiting_for_upload_dialog` or `waiting_for_provider_switch` without rewriting a queued attempt into a terminal business status.
- Add `currentStep`, `lockedBy`, `lockedAt`, `heartbeatAt` and `nextAttemptAt` persistence for publication attempts. Browser identity evidence may use dedicated columns or one structured binding record, but it must be queryable on an attempt and not exist only in log text.
- The claim query selects only due work, chooses at most the earliest executable attempt per store, excludes stores with a current non-stale claim, orders deterministically by creation time and stable row identity, and enforces the initial limit of two distinct stores.
- Claiming must be a conditional database mutation, not a select followed by an unconditional update. Concurrent workers may both observe a candidate, but only one may successfully set its claim owner and execute it.
- Use the repository's database abstraction in both SQLite and PostgreSQL. If PostgreSQL requires a dialect-specific `SKIP LOCKED` path, keep a SQLite transaction-plus-conditional-update path with the same observable semantics.
- Give every worker process a unique claim owner. Refresh `heartbeatAt` during long browser work. Recovery requeues only stale pre-submit claims; it never resets every `filling` row at process startup.
- A stale `submitting` claim becomes `result_unknown`, because submission may have reached SHEIN. It is not automatically queued or resubmitted.
- Clear claim ownership in a finalization path for verified, awaiting manual review, awaiting connection, awaiting authorization, failed, rejected, published and explicitly requeued outcomes. Ownership is also cleared when a step returns a retryable resource-busy result.
- Use `nextAttemptAt` to back off store-busy, provider-busy and upload-busy retries. Tests use an injected clock; production retry timing must not rely on tight polling.
- The store-service publication request adds opaque publication identity: attempt ID, draft revision ID and product code. Store service must not read publishing-service data directly.
- On first editor entry, establish a browser execution binding containing application store ID, external store ID, platform store ID, target ID, revision ID and product code. Return this binding to publishing service so it can persist and compare it with the attempt.
- The only page call allowed without a target ID is the bounded target-discovery call immediately associated with opening or adopting a store window. It must extract the `targetId` from the structured response. All identity checks and subsequent page operations use both fixed `store-id` and `target-id`.
- Centralize Ziniao page command construction so `exec`, `click`, `input`, `upload`, `visit` and any future page operation cannot accidentally omit the fixed store and target arguments.
- After page navigation, refresh, store reopen, target-not-found response or provider/session mode transition, invalidate the old binding. Acquire one replacement target, recheck external store, platform store, revision and product identity, and only then continue the same store step.
- Do not enumerate other tabs or fall back to the first/current tab after an identity mismatch. Return a structured store-identity failure and stop that store lane.
- If a trusted click returns `ELEMENT_NOT_INTERACTABLE` and the store may have been reused headlessly, close and reopen only that application-owned store visibly, reacquire and validate its target, and retry the current bounded step once. Do not close borrowed user-owned sessions automatically and do not retry unrelated failure codes as mode failures.
- Add a single machine-level upload coordinator in store service and inject it into the Ziniao adapter. It coordinates all stores served by that process.
- The upload coordinator has two concepts: an exclusive critical section for the actual local upload call, and an authorization gate representing an unresolved system dialog/challenge. The gate does not occupy the mutex or a store queue.
- If another upload owns the critical section or the authorization gate is pending, return a structured retryable upload-busy result immediately. Publishing service records `waiting_for_upload_dialog`, clears the store claim and retries that same media step after `nextAttemptAt`.
- Release the upload mutex in a `finally` path as soon as the CLI upload call returns or throws. When the call produces an authorization challenge, persist the challenge through the existing publication-attempt contract, open the authorization gate and return from the store lane.
- Authorization confirmation is a new store action for the affected store. It may enter the upload mutex even while the authorization gate is open, retries the protected upload with the original target binding and confirmation token, then closes the gate on success, expiry or definitive failure.
- While an upload authorization gate is open, all non-upload actions for every store remain eligible. A second unrelated upload must report that it is waiting rather than hanging inside the adapter.
- Structured browser errors and browser-action results include `storeId`, `attemptId`, `step` and `targetId` when a target exists. Include `externalStoreId`, `platformStoreId`, `revisionId` and `productCode` in identity mismatch diagnostics without exposing credentials or authorization tokens.
- A store-level Bridge timeout, page crash, window reopen or element interaction failure changes only that attempt's current step and retry metadata. Batch aggregation must not cancel sibling promises when one store rejects.
- Use all-settled or per-store error capture for a claimed batch so store A's thrown error cannot abort status persistence for store B.
- The initial configured publication concurrency is exactly 2. Raising it to 4 is a separate operational/configuration change made only after the real validation checklist is signed off; do not auto-scale.
- Real validation uses two distinct application stores with distinct external store IDs and platform store IDs. Both run in manual submission mode and stop at manual review before any final publish click.

## Testing Decisions

- Prefer two high-level behavioral seams: store-service HTTP browser-action requests and one publishing-worker scheduling cycle. Assertions observe start order, response state and durable attempt state rather than private queue or lock internals.
- Extend the existing store-service service harness with controllable adapters. For one store, start two actions and prove the second adapter call does not begin before the first resolves. For two stores, prove both adapter calls are simultaneously active.
- Test FIFO ordering with at least three operations for one store, including a rejected operation, and prove rejection releases the lane for the next operation.
- Test provider switching with one running and one queued same-store action. Prove the close operation occurs only after both settle and that a newly arriving action receives provider-busy while the barrier is active.
- Test different-store failure isolation at the HTTP seam: store A throws or times out while store B completes and retains its successful result.
- Extend the existing Ziniao command-runner tests so every page operation after target discovery contains the expected external store ID and target ID.
- Test two stores with distinct external store IDs, platform store IDs and target IDs. Commands for store A must never contain store B's target and vice versa.
- Test target invalidation by returning a replacement target ID after navigation or reopen. Prove subsequent commands use only the replacement and that identity is rechecked before form work resumes.
- Test missing or mismatched target identity as a hard store-local failure. Prove the adapter does not issue a command against another target and does not scan for a fallback tab.
- Test the one-time visible reopen recovery for `ELEMENT_NOT_INTERACTABLE`, including success on the retry and no second reopen after another failure.
- Test the upload coordinator with two store adapters: ordinary steps overlap, two upload calls never overlap, and the second store receives an explicit upload-waiting result.
- Test authorization gating: the first upload returns a challenge and releases the mutex; non-upload work for the other store completes; a second upload reports waiting; confirmation reacquires the upload critical section and clears the gate.
- Extend publication lifecycle tests from the existing two-store concurrency test. Prove exactly two different stores can be running in one cycle and a third remains due but unclaimed.
- Create two workers against the same database and race one scheduling cycle. Prove one attempt is executed once and never reaches the adapter twice.
- Create two attempts for one store with deterministic creation order. Prove only the earlier attempt is claimable and the later API representation exposes `waiting_for_store_lane`.
- Prove a later same-store attempt becomes eligible after the earlier attempt releases its claim or enters a non-executable waiting state.
- Test heartbeat and stale recovery with an injected clock. A recent claim remains untouched; a stale pre-submit claim is requeued; a stale submitting claim becomes `result_unknown`.
- Test every exit path for claim cleanup, including verified manual review, login required, upload authorization, retryable busy, mismatch failure, thrown adapter error and automatic submission observation.
- Test batch failure isolation with store A blocked, timed out and window-reopened cases. In every case, store B reaches its own expected state and its binding fields remain unchanged.
- Test structured errors at the public service boundary and operation-log boundary. Required identity fields must remain present after serialization.
- Run focused store-service and publishing-service tests first, then the full test suite and workspace typecheck. Lint only changed files initially because the repository has a known unrelated frontend lint failure.
- The final manual test is evidence-based: for both stores record the bound IDs and independently compare title, product code, colors, sizes, every SKU row and every uploaded filename. Both attempts must stop at manual review and no final submit command may appear in command logs.

## Out of Scope

- Automatically increasing concurrency based on CPU, memory, queue length or observed success rate.
- Running more than two real stores before the dual-store manual validation is complete.
- Adding a global form-filling lock or serializing all trusted clicks preemptively.
- Replacing Ziniao, changing its Bridge protocol or managing external browser profiles owned by the Ziniao client.
- Automatically choosing another browser tab after an identity mismatch.
- Automatically approving macOS file access or Ziniao upload authorization.
- Clicking the final SHEIN publish button during the real concurrency validation.
- Retrying `result_unknown` attempts as new submissions.
- Refactoring unrelated draft generation, category resolution, selection, collection or frontend layout code.
- Making upload challenge persistence fully provider-neutral beyond the contracts required by the current store-service boundary.

## Further Notes

- Current publishing lifecycle already chooses at most one queued attempt per store and uses concurrent promises, but the current cap is four and the claim is not durable. Reuse the existing batch seam and reduce the initial cap to two while adding conditional claims.
- Current target-store profile leases are useful defense in depth but return a busy error instead of providing FIFO execution. They do not replace either the store-service keyed queue or publication-attempt claims.
- Current provider switching already has an active-operation counter and close-after-wait behavior. Preserve it, but count actions waiting in store lanes as admitted work.
- Current Ziniao page responses expose `targetId` in structured command data. Use that response as the binding source and update test fixtures to model it.
- Current adapter keeps completed upload targets and pending authorization challenges in memory. Do not broaden this ticket into a general workflow engine; only move the state necessary to make the upload gate and attempt recovery correct across the existing service lifecycle.
- The known real store and product from issue 04 must not be automatically republished while implementing this ticket. Real verification begins only after automated tests pass and must use manual submission mode.
- Completion of this ticket does not resolve the remaining issue 04 form gaps for variants, SKU matrix and media mapping. It makes those steps schedulable and isolated across stores.

## Answer

并发边界已经落到真实资源的所有者处，自动化测试全部通过（`npm test`：492 项，73 个文件；`npm run typecheck` 全 workspace 通过）。

### 店铺服务

- 新增 `services/store-service/src/store-lanes.ts`：每个应用店铺一条 FIFO 通道，不同店铺互不阻塞；动作在等待通道之前就计入「已接纳」，因此 provider 切换能同时等到运行中和已排队的动作；最后一个动作结束后立即释放通道键。
- `store-routes.ts` 的全部浏览器动作（连接、发布页、规则、类目目录、填表、提交、状态同步、授权确认）都改为走该店铺的通道。`PUT /v1/browser-settings` 先探测目标 provider，再抬起准入屏障、等待已接纳动作排空、切换、最后关闭旧 provider 的会话；屏障之后到达的请求得到 `browser_provider_busy`。
- 新增 `services/store-service/src/upload-coordinator.ts`：机器级上传互斥锁与授权闸门是两个概念。闸门不占互斥锁也不占店铺通道；拿不到锁或闸门未决时立即返回可重试的 `upload_busy`；互斥锁在实际上传调用返回或抛错的 `finally` 里立刻释放；授权确认可以穿过闸门进入互斥区，并在成功、过期或确定失败后关闭闸门。`main.ts` 里每个进程只有一个协调器。
- `ziniao-browser.ts` 新增 `createBoundPageRunner`：页面命令统一从这里构造，固定带 `store-id`；从结构化响应里发现 `targetId` 之后，该店铺的所有页面命令都同时带 `target-id`。`page visit`、`store open|close` 之后旧目标立即作废并重新获取。两个店铺的目标 ID 互相不会串（有测试断言）。
- `recoverVisibleSession`：可信点击返回 `ELEMENT_NOT_INTERACTABLE` 时，只把应用自己持有的无头店铺重开为可见窗口、重新获取并校验目标，然后重试当前步骤一次；用户自己打开的窗口不关闭，也只恢复一次。
- 同一店铺的固定目标页面只服务一个发布修订：换修订复用同一 target 会返回 `identity_mismatch` 并停止这家店铺，而不是覆盖填写。
- 连接时读到别的店铺号现在返回 `store_identity_mismatch`（原先被并进「需要登录」）。

### 发布服务

- `publication_attempts` 新增 `current_step`、`execution_state`、`locked_by`、`locked_at`、`heartbeat_at`、`next_attempt_at` 与 `binding_*` 列；调度状态与业务状态分开保存。
- `claimDuePublications` 用条件 `UPDATE` 领取：每个店铺只取最早的一条可执行尝试、跳过仍有有效 claim 的店铺、按整个数据库统计并发上限、按创建时间与 rowid 稳定排序。同一周期内和多个 worker 进程之间都最多只有 2 家店铺在执行。
- 长步骤期间刷新 `heartbeat_at`；`recoverInterruptedPublications(now)` 只回收真正陈旧的 claim：提交前的陈旧工作重排队，已进入提交流程的陈旧工作变成 `result_unknown`（不自动重试）。进程启动不再无差别重置所有 `filling`。
- 每个 worker 周期对每家店铺只推进一步，进度写在 `current_step`；等待上传、等待 provider 切换或店铺忙时清空 claim、写入 `next_attempt_at` 退避并暴露 `waiting_for_upload_dialog` / `waiting_for_provider_switch` / `waiting_for_store_lane`，业务状态保持 `queued`。
- 每条结束路径（人工终点、等待连接、等待上传授权、可重试忙、填表差异、适配器抛错、自动提交结果）都清空 claim 归属；批处理用 all-settled，一家店铺抛错不影响另一家店铺的状态持久化。
- 店铺服务在填表请求里带上 `revisionId` / `productCode`；返回的绑定与这次认领的修订、货号、平台店铺不一致时只停这家店铺。绑定写入 `publication_attempts` 并经 API 与界面暴露。
- `shein-publishing-adapter.ts` 把 409 `browser_provider_busy` 映射为可重试的 `provider_busy`，不再误判成填表差异或提交结果未知。

### 测试

新增 `store-lanes.test.ts`、`upload-coordinator.test.ts`、`store-concurrency.test.ts`（HTTP 缝：同店串行、跨店并行、失败隔离、切换期间 provider-busy）、`publication-claims.test.ts`（注入时钟的 claim/并发上限/心跳/陈旧回收），并扩展了 `publication-lifecycle.test.ts`（双店铺并发上限、两 worker 竞态、上传与 provider 退避、全路径 claim 清理、绑定记录与不一致停止）与 `ziniao-browser.test.ts`（目标隔离、绑定回传、可信点击恢复、换修订停止）。

### 仍未完成

1. **步骤粒度**：店铺服务的填表仍是一次浏览器调用，发布层因此只有 `browser_form` 与 `automatic_submission` 两个持久步骤。要按验收要求把「基础信息 / 属性 / 规格 / 销售包裹 / 媒体 / SKU 校验」拆成各自持久的一步，需要先给店铺服务加对应的分段端点，属于 issue 04 的后续工作。
2. **目标绑定强制**：只有在紫鸟结构化响应真的暴露 `targetId` 时才会发送 `target-id`；响应里没有目标时仍按 `store-id` 执行（今天的行为），没有硬失败。要在真实 CLI 上确认字段名后再收紧。
3. **真实验收**：US 44/45 的双店铺人工核对（两家不同店铺、同店串行、互不串店，停在人工终点不点最终发布）尚未执行；把并发从 2 调到 4 也仍然是有待这次核对后的独立运维决定。

## Comments

- 2026-09-14：代码审查发现陈旧提交恢复参数顺序、跨进程全局并发上限、上传授权闸门过期释放、目标绑定硬失败与结构化诊断仍有阻断；修复与完整验收规格见 ticket 09。在 ticket 09 完成前不运行真实双店验收，也不提高并发上限。
