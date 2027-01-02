import { AppError } from "../../middleware/errors.js";

export type SelectionErrorCode =
  | "invalid_request"
  | "shoe_publishing"
  | "idempotency_key_reused"
  | "idempotency_key_required"
  | "conflict"
  | "not_found"
  | "collection_service_unavailable"
  | "publishing_service_unavailable"
  | "collection_failed"
  | "publishing_failed"
  | "store_service_unavailable"
  | "store_market_keywords_failed"
  | "collection_discovery_conflict"
  | "invalid_run_state"
  | "candidate_already_promoted"
  | "shoe_review_required"
  | "candidate_missing_supplier";

export class SelectionRequestError extends AppError {
  constructor(
    code: SelectionErrorCode,
    message: string,
    status: 400 | 404 | 409,
  ) {
    super({
      status,
      code,
      title: "Selection request failed",
      detail: message,
      retryable: false,
    });
    this.name = "SelectionRequestError";
  }
}
