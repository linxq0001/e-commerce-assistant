import { resolve } from "node:path";
import { parseServicePort, runHttpServiceProcess } from "@commerce/service-runtime";
import { settlementServiceDefinition } from "./definition.js";
import { createSettlementService } from "./service.js";

const token = process.env.SETTLEMENT_SERVICE_TOKEN;
const selectionToken = process.env.SELECTION_SERVICE_TOKEN;
if (!token) throw new Error("SETTLEMENT_SERVICE_TOKEN is required.");
if (!selectionToken) throw new Error("SELECTION_SERVICE_TOKEN is required.");

const service = createSettlementService({
  dataDir: resolve(process.env.SETTLEMENT_DATA_DIR ?? "../../data/settlement-service"),
  token,
  selectionService: {
    baseUrl: process.env.SELECTION_SERVICE_URL ?? "http://127.0.0.1:4103",
    token: selectionToken,
  },
});

await runHttpServiceProcess(settlementServiceDefinition.serviceName, service, {
  host: "127.0.0.1",
  port: parseServicePort(process.env.SETTLEMENT_SERVICE_PORT, 4_105),
});
