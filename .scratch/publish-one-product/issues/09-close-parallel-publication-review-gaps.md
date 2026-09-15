# 09 - 修复多店铺发布审查阻断并完成验收

Status: ready-for-human

Type: task

## Problem Statement

多店铺发布已经具备每店 FIFO、机器级上传协调、持久 claim、心跳和浏览器目标绑定的基本框架，但票据 08 的代码审查发现当前实现还不能安全进入真实双店验收。

陈旧提交恢复的 SQL 参数顺序错误，可能把仍然健康的提交误记为结果未知；全局并发上限的统计、候选选择和领取不在同一个原子边界内，多个 worker 进程交错时可能突破两家目标店铺的限制；上传授权 challenge 过期后，店铺服务拥有的机器级授权闸门可能不会释放，从而长期阻止所有目标店铺的新上传。

浏览器页面目标也尚未形成硬边界。紫鸟结构化响应没有返回非空 `targetId` 时，后续命令仍可能只凭外部店铺 ID 执行；导航命令可能在发送前就丢弃旧目标。发布尝试的结构化错误和操作记录没有完整保留目标店铺、发布尝试、持久步骤和页面目标身份，发生串店风险时难以从公开边界审计。

此外，发布 worker 目前只持久化“整张表单”和“自动提交”两个步骤，没有按发布执行清单拆分编辑器绑定、基础信息、属性、规格、销售与包装、媒体、SKU 校验、人工复核或自动提交、状态同步。某个中间动作失败或服务重启后，系统仍可能重复整张表单，而不是从明确步骤恢复。

用户需要先修复这些并发与身份阻断，再用两家不同目标店铺完成不点击最终发布的真实验收。只有自动化和双店证据都通过后，才允许把并发上限从 2 独立调整到 4。

## Solution

把 claim 统计、候选选择和条件领取放进数据库原子边界，确保 SQLite 与 PostgreSQL 在多个 worker 进程下都只允许最多两家不同目标店铺持有有效 claim。修正陈旧恢复参数与状态转换，明确区分“已领取但尚未开始提交”和“平台提交已经可能发生”，只将后者恢复为结果未知。

让店铺服务作为上传授权闸门的唯一所有者，同时保存 challenge 身份与过期时间。任何上传或确认动作进入协调器时先清理已过期闸门；成功、过期和确定失败都必须释放闸门，且不阻塞非上传浏览器动作。

把紫鸟页面命令收紧为目标绑定状态机。只有打开或采用窗口后的一次有界目标发现允许没有 `targetId`；发现结果缺失、为空或身份不一致时立即停止当前目标店铺。绑定后包括导航在内的页面命令都必须携带固定外部店铺 ID 和页面目标 ID；需要换目标时，在原目标动作返回后作废并执行一次有界重新发现及完整身份复核。

在发布服务与店铺服务之间使用一份共享的浏览器执行身份结构，把目标店铺、发布尝试、当前步骤、外部店铺、平台店铺、页面目标、草稿修订和商品货号贯穿成功结果、可重试结果、身份失败和操作记录。不得记录凭据、Cookie、授权令牌或敏感页面内容。

最后按现有发布执行清单把浏览器工作拆成持久步骤。每个 worker 周期对每家目标店铺最多执行一步；等待资源、失败和重启都从相同步骤恢复。状态同步保持商家主动触发，不增加后台轮询。真实验收始终使用人工终点并停在最终发布之前。

## User Stories

1. As a service operator, I want stale-claim recovery to bind SQL parameters in the intended order, so that healthy submissions are not marked result unknown.
2. As a service operator, I want recovery to preserve an exact diagnostic reason, so that an ISO timestamp is never shown as a platform failure reason.
3. As a service operator, I want a fresh submission heartbeat to remain untouched, so that another worker cannot interrupt healthy work.
4. As a service operator, I want a stale pre-submit step requeued, so that a crashed worker does not block a target store forever.
5. As a service operator, I want a stale submission that may have reached the platform marked result unknown, so that it is never submitted automatically twice.
6. As a service operator, I want a claimed automatic-submission step that crashed before submission began to be safely recoverable, so that a narrow process-crash window does not leave a stale lock.
7. As a service operator, I want the transition into submitting persisted before the browser side effect, so that recovery can distinguish safe retry from uncertain result.
8. As a service operator, I want claim capacity checked and consumed atomically, so that multiple worker processes cannot exceed the configured store concurrency.
9. As a service operator, I want the concurrency limit counted by distinct target store, so that multiple records cannot consume or bypass capacity incorrectly.
10. As a service operator, I want only the earliest due publication attempt for each target store claimable, so that same-store ordering remains deterministic.
11. As a service operator, I want a conditional claim mutation to verify status, due time, store availability and global capacity, so that a stale candidate observation cannot authorize execution.
12. As a service operator, I want SQLite and PostgreSQL to expose the same claim behavior, so that local tests reflect production concurrency.
13. As a service operator, I want every completed, blocked, failed and retryable path to release its claim, so that capacity cannot leak.
14. As a merchant operator, I want an upload authorization challenge to expire automatically, so that ignoring an old dialog cannot block every later upload.
15. As a merchant operator, I want an expired challenge to require a newly generated confirmation, so that the system never reuses stale authorization.
16. As a merchant operator, I want the upload gate closed after success, expiry or definitive failure, so that other target stores can continue uploading.
17. As a merchant operator, I want ordinary navigation and form work to remain available while an upload challenge is pending, so that machine-level upload coordination does not become a global browser lock.
18. As a merchant operator, I want a second upload to receive an explicit retryable state while a valid challenge is pending, so that it does not hang in a store lane.
19. As a merchant operator, I want target discovery to return a non-empty browser target ID, so that page work cannot silently use the current or first tab.
20. As a merchant operator, I want missing target identity to stop only the affected target store, so that other stores remain available.
21. As a merchant operator, I want every bound page command to carry both external store ID and target ID, so that one store cannot execute against another store's page.
22. As a merchant operator, I want navigation sent to the currently bound target before that binding is invalidated, so that the navigation itself cannot land on an arbitrary tab.
23. As a merchant operator, I want a target-not-found response to trigger one bounded rediscovery, so that recovery is controlled and auditable.
24. As a merchant operator, I want a replacement target fully revalidated before use, so that reopening a window does not weaken identity guarantees.
25. As a merchant operator, I want the browser binding to verify the target store, external store, platform store, draft revision and product code, so that products and stores cannot cross-fill.
26. As a merchant operator, I want an identity mismatch to avoid tab enumeration and fallback selection, so that the system never guesses where to continue.
27. As a developer, I want browser results to carry publication attempt and step identity, so that a failure can be traced to one durable action.
28. As a developer, I want browser errors to carry every known store and page identity field, so that isolation can be audited through public responses.
29. As a developer, I want identity mismatch diagnostics to show expected and observed values, so that the incorrect binding can be diagnosed without private maps.
30. As a developer, I want operation records to preserve the same structured identity after serialization, so that service-boundary context is not lost.
31. As a developer, I want sensitive credentials and authorization tokens redacted from diagnostics, so that stronger observability does not weaken security.
32. As a merchant operator, I want editor binding, basic information, attributes, variants, sales and package data, media upload, SKU verification, review or submission, and status sync persisted as separate steps, so that progress survives process restarts.
33. As a merchant operator, I want one worker cycle to run at most one step per claimed target store, so that concurrency stays bounded and progress is observable.
34. As a merchant operator, I want a retryable resource wait to resume the same step after `nextAttemptAt`, so that completed earlier steps are not repeated.
35. As a merchant operator, I want modifying an upstream value to invalidate its dependent completed steps, so that stale SKU, media or review evidence is not trusted.
36. As a merchant operator, I want manual submission mode to stop at the review step, so that validation cannot accidentally list a product.
37. As a merchant operator, I want status synchronization to happen only when I request it, so that the system does not add background platform polling.
38. As a reviewer, I want two distinct target stores validated with distinct external, platform and target IDs, so that cross-store isolation is proven with real evidence.
39. As a reviewer, I want titles, product codes, colors, sizes, every store SKU row and every uploaded filename checked separately for both stores, so that subtle cross-contamination is detected.
40. As a reviewer, I want command evidence to contain no final publish click during validation, so that the review cannot accidentally create another platform product.
41. As a service operator, I want concurrency to remain exactly two until the dual-store checklist is signed off, so that scaling is an explicit decision.
42. As a maintainer, I want the remediation committed independently from UI redesign, category resolution and media-classification work, so that the concurrency fix can be reviewed and reverted as one topic.

## Implementation Decisions

- Preserve service ownership from the existing ADRs: the publishing service owns publication attempts, durable steps, claims and operation records; the store service owns target stores, browser sessions, per-store lanes and machine-level upload coordination; services communicate only through HTTP contracts and never share databases or browser profiles.
- Correct the stale-submission recovery statement so its reason and stale cutoff are bound in declaration order. Recovery must select only claims whose heartbeat or acquisition time is at or before the cutoff.
- Persist a submission-start transition before invoking the platform side effect. A stale claim at a pre-submit step is requeued; a stale claim whose submission-start transition was committed becomes result unknown.
- Implement global claim capacity inside one database atomic boundary. SQLite uses a write transaction that serializes capacity calculation and conditional updates. PostgreSQL may use a transaction with row locking or a single conditional statement, including `SKIP LOCKED` where appropriate. Dialect-specific SQL is internal; candidate order and observable results must match.
- Capacity is the number of distinct target stores with non-stale claims. The claim operation rechecks due time, attempt status, earliest-per-store ordering, absence of another live claim for the same store and remaining global capacity at mutation time.
- Keep a stable claim owner per worker process, periodic heartbeat refresh and `nextAttemptAt` retry backoff. Claim release remains conditional on the same owner.
- Give the upload authorization gate a challenge ID, owning target store and expiry time. The coordinator receives an injectable clock and clears an expired gate before evaluating every upload or confirmation request.
- An authorization confirmation can enter the upload mutex only for the matching, unexpired challenge. Success, expiry and definitive failure clear both pending challenge state and the gate; a transient upload-busy result preserves them.
- Use a single shared browser execution identity contract across the store-service response and publishing-service adapter. It contains `storeId`, `attemptId`, `step`, `externalStoreId`, `platformStoreId`, optional `targetId`, `revisionId` and `productCode`. Identity mismatch diagnostics additionally carry expected and observed identities.
- Browser execution results distinguish verified, retryable resource wait, connection required, identity mismatch, authorization required and result unknown without collapsing them into field mismatches.
- The only page operation allowed without a target ID is one bounded discovery immediately after opening or adopting a target-store window. A missing or empty discovery result is a non-retryable store-local identity failure.
- The bound command runner appends the fixed external store and target arguments to every subsequent page command, including navigation, trusted click, input, upload and script execution. Navigation invalidates the binding after the bound command returns, not before it is sent.
- Reopening a window, changing session mode, refresh, target-not-found or navigation requires one replacement target discovery followed by external-store, platform-store, revision and product-code validation. No code path enumerates other tabs or selects a current/first tab as fallback.
- Persist browser binding evidence on the publication attempt only after all non-empty required identity fields match. Public attempt responses continue returning the binding without exposing credentials.
- Operation records for browser failures and identity mismatches include the shared execution identity and the current durable step. Existing sensitive-field redaction remains mandatory.
- Replace the whole-form scheduling action with an enumerated publication-step service contract. One request executes exactly one of: editor binding, basic information, attributes, variants, sales/package data, media upload, SKU verification, manual review or automatic submission, and status sync.
- Persist step completion and evidence separately from publication business status and resource execution state. Retrying a step must not clear earlier valid step evidence; changing upstream content invalidates the affected downstream steps according to the existing execution checklist.
- Manual review and automatic submission are alternative branches. Status sync is a merchant-triggered durable action after submission or result unknown; no timer or background polling is added.
- Complete the remaining form behavior from ticket 04 before marking the corresponding attributes, variants, SKU and media steps complete. This ticket may consume that behavior through the new step contract but must not report placeholder steps as finished.
- Keep the public UI change limited to displaying required current-step, execution-state, structured reason and authorization actions. Do not include visual redesign, category-resolution scheduling, media classification or unrelated worker jobs in this remediation.
- Keep the first concurrency setting at 2. Changing it to 4 is a separate configuration and operational change after the real validation evidence is accepted.

## Testing Decisions

- Prefer two high-level behavioral seams: one publishing-worker scheduling cycle against a real service database, and store-service HTTP browser-action requests with controllable adapters. These tests assert durable/public behavior rather than queue sizes, lock holders or private maps.
- Retain the existing Ziniao command-runner seam only for the command-level invariant that cannot be observed through HTTP: every post-discovery page command contains the correct external store ID and target ID.
- Add a recovery regression containing one fresh submission, one stale pre-submit attempt and one stale in-flight submission. After recovery, assert the fresh row is unchanged, pre-submit work is queued, in-flight submission is result unknown, claims are released and the exact human-readable reason is preserved.
- Add the narrow crash-window case where automatic submission was claimed but the submission-start transition was not committed. It must be recoverable without being treated as a possibly submitted result.
- Race at least two independent workers or database connections while deliberately interleaving capacity observation and mutation. Across repeated runs, no more than two distinct target stores may hold live claims and each attempt may reach the adapter at most once.
- Run the same claim contract tests against SQLite and PostgreSQL. If PostgreSQL is unavailable in the default local suite, keep a separately runnable integration test in the repository and require it before production rollout; SQL normalization alone is not sufficient proof.
- Test upload challenge expiry with an injected clock through the store-service HTTP seam: leave one challenge unconfirmed, advance past expiry, prove another store can upload, and prove the old confirmation token is rejected.
- Test authorization success, definitive failure and transient upload contention. Success and definitive failure release the gate; transient contention leaves the matching challenge available for retry; non-upload work remains parallel throughout.
- Test missing, empty and mismatched target discovery as hard store-local failures. Assert no later page command is issued and another store's action completes unchanged.
- Test navigation using the old bound target, invalidation after navigation, one replacement discovery and identity revalidation before the next page action.
- Test two simultaneous stores with distinct external store IDs, platform store IDs, target IDs, revisions and product codes. No command or serialized binding for one store may contain the other's identity.
- Test every browser result and error variant at the store-service public response boundary and publishing operation-record boundary. Required known identity fields must survive JSON serialization; credentials and confirmation tokens must be absent.
- Test the durable step sequence from a real worker cycle. Each cycle advances at most one step per store, different stores may advance concurrently, and a retryable wait resumes the same step without rerunning earlier completed steps.
- Test dependency invalidation using the existing execution-checklist rules: changing variants invalidates SKU, media, sales/package and review; changing media invalidates media verification and review; changing price invalidates sales verification and review.
- Test manual mode stops at manual review with no submit adapter call. Test automatic mode invokes submission only in a later cycle after all prerequisite steps are durably complete.
- Test status sync only through an explicit merchant request. Creating a worker or enabling its normal cycle must not poll platform status automatically.
- Run focused store-service and publishing-service tests, then the full workspace test suite, typecheck and lint for changed files. Existing unrelated lint failures must be documented rather than hidden or reformatted into this change.
- After automated checks pass, perform the ticket 08 two-store manual checklist. Record both target-store identities, bound target IDs, revisions and product codes; compare title, product code, colors, sizes, every store SKU row and every uploaded filename independently; retain command evidence that no final publish action occurred.

## Out of Scope

- Automatically raising the concurrency limit from 2 to 4 or choosing a limit from CPU, memory, queue length or observed success.
- Clicking the final SHEIN publish button during dual-store validation.
- Retrying a result-unknown submission as a new submission.
- Adding background platform-status polling; status sync remains merchant initiated.
- Adding a global lock for navigation, form filling, DOM execution or all trusted clicks.
- Automatically approving macOS file access or Ziniao upload authorization.
- Enumerating other tabs, selecting the first/current tab, or guessing a replacement target after an identity mismatch.
- Changing the external Ziniao Bridge protocol, reading its profiles directly or managing sessions that the application does not own.
- Refactoring or reverting unrelated collection, selection, category-resolution, media-classification, draft-generation or frontend visual-design work already present in the working tree.
- Increasing the supported target-platform or product-category scope beyond the existing SHEIN US publishing work.

## Further Notes

- This ticket is the code-review remediation and completion gate for ticket 08. Ticket 08 must not enter real dual-store validation until the P0/P1 correctness cases and identity diagnostics here pass.
- Ticket 04 remains the source of truth for the unfinished SHEIN form behavior. Its attribute, variant, SKU and media work should be exposed as durable steps here rather than reimplemented in a second adapter path.
- Ticket 06 remains the source of truth for step ordering, evidence, dependency invalidation, bounded retries and the final manual-review checklist.
- Existing automated tests passing does not disprove the reviewed race conditions: the stale-recovery test did not include a fresh submitting row, the worker race did not force the count/select interleaving, and upload tests always confirmed the challenge before expiry.
- The known real product from ticket 04 must not be automatically republished. Any real validation uses manual submission mode and stops before the final publish click.

## Answer

代码侧审查阻断已修复，并已完成自动化验收：

- 修正陈旧提交恢复的参数顺序，区分可安全重排队的提交前崩溃与必须标记 `result_unknown` 的提交中断；新鲜心跳保持不动。
- SQLite 以 `BEGIN IMMEDIATE`、PostgreSQL 以事务级 advisory lock 原子化容量检查与领取；容量按不同目标店铺计数，并在条件更新时重检到期时间、同店 FIFO、同店活跃 claim 与全局上限。
- 店铺服务持有带 `storeId/challengeId/expiresAt` 的上传授权闸门；过期、成功与确定失败释放闸门，busy 保留挑战，普通页面动作不受上传闸门阻塞。
- 页面命令只允许固定身份发现脚本在无 `targetId` 时执行；导航先使用旧目标，返回后失效；`TARGET_NOT_FOUND` 只允许一次受控重发现，replacement 通过平台店铺、revision 和 product code 核对后才重放原命令。
- 固定页面目标的命令 runner 已从紫鸟适配器主体抽成独立模块，集中维护发现、失效、单次恢复与 replacement 身份校验。
- 浏览器执行身份贯穿发布步骤成功、等待、失败、身份不一致与操作日志；嵌套敏感字段递归脱敏，授权 token 不进入诊断。
- 跨服务发布步骤与浏览器执行身份放入独立 `@commerce/publishing-contracts` workspace，服务运行时包继续保持无领域所有权。
- 发布动作拆为持久步骤；每家店铺每个 worker 周期最多推进一步，等待资源时保留当前步骤，manual 模式停在 `manual_review`，automatic submission 在副作用前先持久化 `submitting`，status sync 仅由显式请求触发。
- 已在发布编辑器时不会重新进入类目面板，后续 durable step 会复用并核对现有 revision/product 身份；PostgreSQL 仅在显式 `databaseUrl` 或服务 `DATABASE_URL` 配置后启用，未配置仍使用 SQLite。
- `automatic_submission` 与 `status_sync` 已纳入统一 `/publication-steps/{step}` 服务合同；自动提交前再次核对固定编辑器的 revision 与 product code。
- 并发上限在代码中硬锁为 `2`，即使设置 `PUBLICATION_CONCURRENCY=4` 也不会提前放开。

验证结果：

- store-service：`76 passed`
- publishing-service：`155 passed / 1 skipped`
- 全仓：`513 passed / 1 skipped`
- 全 workspace typecheck：通过
- ticket 相关文件 ESLint：`0 errors / 1 warning`；warning 位于既有 field-schema 测试的未使用 `storeId`，与本票据无关，未顺手改动
- 真实 PostgreSQL 双进程 claim 集成测试：`1 passed`
- `git diff --check`：通过

尚需人工完成票据要求的两店真实验收：使用两家不同目标店铺和 manual 模式，分别记录 external/platform/target/revision/product 身份，逐项核对标题、货号、颜色、尺码、所有店铺 SKU 行和上传文件，并保留无最终发布命令的证据。ticket 04 记录的真实规格、库存、包装和媒体槽位行为仍应在这次人工核对中逐项确认；自动化测试结果不能替代该证据。

本轮没有点击最终发布，也没有把并发提高到 `4`。人工清单签字后才可把本 ticket 改为 `resolved`，放开并发仍须另开独立配置与运维变更。
