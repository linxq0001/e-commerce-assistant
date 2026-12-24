import { mkdir, writeFile } from "node:fs/promises";
import { access } from "node:fs/promises";
import { join } from "node:path";
import {
  claimNextPersistedJob,
  completePersistedJob,
  failPersistedJob,
  pausePersistedJobForAuth,
  resolveWorkerIdentity,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import { buildInboundWorkbookBytes } from "./inbound-excel.js";
import { runLogisticsRefresh } from "./logistics-refresh.js";
import {
  CLOUD_LOGISTICS_BIND_JOB_KIND,
  CLOUD_LOGISTICS_CONNECT_JOB_KIND,
  CLOUD_LOGISTICS_IMPORT_JOB_KIND,
  CLOUD_LOGISTICS_REFRESH_JOB_KIND,
  CLOUD_LOGISTICS_SYNC_JOB_KIND,
  executeBindRun,
  executeDirectImport,
} from "./logistics-routes.js";
import {
  getBindRun,
  getInboundExport,
  getInboundExportContent,
  getRefreshRun,
  getSyncRun,
  markConnection,
} from "./logistics-store.js";
import {
  LogisticsLoginRequiredError,
  LogisticsProfileInUseError,
  runLogisticsSync,
} from "./logistics-sync.js";
import type {
  LogisticsAutomation,
  LogisticsNodeKey,
  LogisticsSystem,
  ProcurementLogisticsClient,
} from "./logistics-types.js";

export interface ProcessCloudLogisticsJobsOptions {
  dataDir: string;
  automation: LogisticsAutomation;
  logisticsClient: ProcurementLogisticsClient;
  now: () => Date;
  workerId?: string;
  capabilities?: string[];
}

export async function processCloudLogisticsJobs(
  database: AsyncServiceDatabase,
  options: ProcessCloudLogisticsJobsOptions,
): Promise<boolean> {
  const identity = resolveWorkerIdentity();
  const job = await claimNextPersistedJob<Record<string, unknown>>(database, {
    workerId: options.workerId ?? identity.workerId,
    capabilities: options.capabilities ?? identity.capabilities,
    kinds: [
      CLOUD_LOGISTICS_CONNECT_JOB_KIND,
      CLOUD_LOGISTICS_SYNC_JOB_KIND,
      CLOUD_LOGISTICS_REFRESH_JOB_KIND,
      CLOUD_LOGISTICS_BIND_JOB_KIND,
      CLOUD_LOGISTICS_IMPORT_JOB_KIND,
    ],
    now: options.now(),
  });
  if (!job) return false;

  const exportDir = join(options.dataDir, "exports");

  try {
    if (job.kind === CLOUD_LOGISTICS_CONNECT_JOB_KIND) {
      const system = String(job.payload.system ?? "shopmell") as LogisticsSystem;
      const checked = await options.automation.connect(system, false);
      const status = checked === "connected"
        ? "connected"
        : await options.automation.connect(system, true);
      await markConnection(database, system, status, options.now());
      if (status === "needs_login") {
        await pausePersistedJobForAuth(database, job.jobId, {
          checkpoint: { stage: "connect", system },
          reason: `未检测到 ${system} 登录完成，请在本地浏览器登录后重试。`,
          now: options.now(),
        });
        return true;
      }
      await completePersistedJob(database, job.jobId, { system, status }, options.now());
      return true;
    }

    if (job.kind === CLOUD_LOGISTICS_SYNC_JOB_KIND) {
      const runId = String(job.payload.runId ?? "");
      const startFromNodeKey = typeof job.payload.startFromNodeKey === "string"
        ? (job.payload.startFromNodeKey as LogisticsNodeKey)
        : undefined;
      await runLogisticsSync(database, runId, options.automation, options.now, {
        exportDir,
        ...(startFromNodeKey ? { startFromNodeKey } : {}),
        logisticsClient: options.logisticsClient,
      });
      const run = await getSyncRun(database, runId);
      if (run?.status === "needs_login") {
        await pausePersistedJobForAuth(database, job.jobId, {
          checkpoint: { stage: "sync_run", runId },
          reason: run.errorDetail ?? "需要登录 ShopMell 或妙手。",
          now: options.now(),
        });
        return true;
      }
      await completePersistedJob(database, job.jobId, { runId, status: run?.status ?? "completed" }, options.now());
      return true;
    }

    if (job.kind === CLOUD_LOGISTICS_REFRESH_JOB_KIND) {
      const refreshId = String(job.payload.refreshId ?? "");
      await runLogisticsRefresh(database, refreshId, {
        logisticsClient: options.logisticsClient,
        automation: options.automation,
        now: options.now,
      });
      const run = await getRefreshRun(database, refreshId);
      if (run?.status === "needs_login") {
        await pausePersistedJobForAuth(database, job.jobId, {
          checkpoint: { stage: "refresh_run", refreshId },
          reason: run.errorDetail ?? "需要登录 ShopMell。",
          now: options.now(),
        });
        return true;
      }
      await completePersistedJob(database, job.jobId, { refreshId, status: run?.status ?? "completed" }, options.now());
      return true;
    }

    if (job.kind === CLOUD_LOGISTICS_BIND_JOB_KIND) {
      const bindId = String(job.payload.bindId ?? "");
      const orderNos = Array.isArray(job.payload.orderNos)
        ? job.payload.orderNos.map(String)
        : undefined;
      await executeBindRun(database, bindId, options.automation, options.now, orderNos);
      const run = await getBindRun(database, bindId);
      if (run?.status === "needs_login") {
        await pausePersistedJobForAuth(database, job.jobId, {
          checkpoint: { stage: "bind_run", bindId },
          reason: run.errorDetail ?? "需要登录 ShopMell。",
          now: options.now(),
        });
        return true;
      }
      await completePersistedJob(database, job.jobId, { bindId, status: run?.status ?? "completed" }, options.now());
      return true;
    }

    if (job.kind === CLOUD_LOGISTICS_IMPORT_JOB_KIND) {
      const exportId = String(job.payload.exportId ?? "");
      const record = await getInboundExportContent(database, exportId);
      if (!record) {
        await failPersistedJob(database, job.jobId, `Inbound export ${exportId} not found.`, options.now());
        return true;
      }
      const localFilePath = await ensureLocalExportFile(exportDir, record);
      await executeDirectImport(database, exportId, localFilePath, options.automation, options.now);
      const updated = await getInboundExport(database, exportId);
      if (updated?.importStatus === "import_failed") {
        const reason = updated.importDetail ?? "ShopMell 导入失败。";
        if (/登录|login/i.test(reason)) {
          await pausePersistedJobForAuth(database, job.jobId, {
            checkpoint: { stage: "import_inbound", exportId },
            reason,
            now: options.now(),
          });
          return true;
        }
        await failPersistedJob(database, job.jobId, reason, options.now());
        return true;
      }
      await completePersistedJob(database, job.jobId, { exportId, status: updated?.importStatus ?? "imported" }, options.now());
      return true;
    }

    await failPersistedJob(database, job.jobId, `Unsupported logistics job kind: ${job.kind}`, options.now());
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      error instanceof LogisticsLoginRequiredError
      || error instanceof LogisticsProfileInUseError
      || /login|登录|profile/i.test(message)
    ) {
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: { stage: job.kind },
        reason: message,
        now: options.now(),
      });
      return true;
    }
    await failPersistedJob(database, job.jobId, message, options.now());
    return true;
  }
}

async function ensureLocalExportFile(
  exportDir: string,
  record: NonNullable<Awaited<ReturnType<typeof getInboundExportContent>>>,
): Promise<string> {
  try {
    await access(record.filePath);
    return record.filePath;
  } catch {
    await mkdir(exportDir, { recursive: true });
    const targetPath = join(exportDir, record.fileName);
    const bytes = record.fileContent ?? buildInboundWorkbookBytes(record.rows);
    await writeFile(targetPath, bytes);
    return targetPath;
  }
}
