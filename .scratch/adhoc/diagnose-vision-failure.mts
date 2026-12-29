// 一次性诊断：用带日志的 fetch 跑真实视觉分类，打印被拒请求的状态与错误体（不写库）。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openServiceDatabase } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "../../services/publishing-service/src/definition.js";
import { getPlatformProduct } from "../../services/publishing-service/src/platform-products.js";
import { readVisionClassifierConfig } from "../../services/publishing-service/src/vision-classifier-config.js";
import { readCollectedProduct } from "../../services/publishing-service/src/collection-service-import.js";
import { classifyProductMediaWithVision } from "../../services/publishing-service/src/vision-media-color-classifier.js";

for (const line of readFileSync(resolve(".env"), "utf8").split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
  const key = trimmed.slice(0, trimmed.indexOf("=")).trim();
  if (process.env[key] === undefined) process.env[key] = trimmed.slice(trimmed.indexOf("=") + 1).trim();
}

const target = process.argv[2] ?? "3b5577b1-b203-4730-b9ec-f8c9ad5bafb1";
const database = openServiceDatabase(publishingServiceDefinition, {
  dataDir: resolve("data/publishing-service"),
});
try {
  const draft = getPlatformProduct(database, target) as { sourceProductId: string };
  const connection = {
    baseUrl: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
    token: process.env.COLLECTION_SERVICE_TOKEN ?? "",
  };
  const product = await readCollectedProduct(connection, draft.sourceProductId);
  const config = readVisionClassifierConfig()!;
  console.log(JSON.stringify({
    event: "diagnose_start",
    platformProductId: target,
    sourceProductId: draft.sourceProductId,
    images: product.resources.filter((resource) => resource.kind === "image").length,
    provider: config.provider,
    model: config.model,
    fallbackModels: config.fallbackModels ?? [],
    timeoutMs: config.timeoutMs,
  }));
  let callIndex = 0;
  const loggingFetch: typeof fetch = async (input, init) => {
    callIndex += 1;
    const bodyText = typeof init?.body === "string" ? init.body : "";
    const parsed = bodyText ? JSON.parse(bodyText) as { model?: string; messages?: Array<{ content?: unknown }> } : {};
    const parts = Array.isArray(parsed.messages?.[0]?.content) ? (parsed.messages![0]!.content as unknown[]).length : 0;
    const response = await fetch(input, init);
    const text = await response.clone().text();
    console.log(JSON.stringify({
      event: "vision_call",
      call: callIndex,
      model: parsed.model,
      contentParts: parts,
      payloadBytes: Buffer.byteLength(bodyText),
      status: response.status,
      ...(response.ok ? {} : { body: text.slice(0, 300) }),
    }));
    return response;
  };
  try {
    const result = await classifyProductMediaWithVision(product, config, { fetchImpl: loggingFetch });
    console.log(JSON.stringify({
      event: "diagnose_ok",
      assignments: result.assignments.size,
      status: result.classification.status,
    }));
  } catch (error) {
    const detail = error as { code?: string; message?: string };
    console.log(JSON.stringify({
      event: "diagnose_failed",
      code: detail.code ?? (error as Error)?.constructor?.name,
      message: String(detail.message ?? error).slice(0, 200),
    }));
  }
} finally {
  database.close();
}
