import { AppError } from "../../middleware/errors.js";

export type SettlementErrorCode =
  | "invalid_request"
  | "unsupported_file"
  | "not_found"
  | "sync_unavailable"
  | "selection_service_unavailable";

export class SettlementRequestError extends AppError {
  constructor(
    code: SettlementErrorCode,
    message: string,
    status: 400 | 404 | 409 | 502,
  ) {
    super({
      status,
      code,
      title: code
        .split("_")
        .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : ""))
        .join(" "),
      detail: message,
      retryable: code === "selection_service_unavailable",
    });
    this.name = "SettlementRequestError";
  }
}
