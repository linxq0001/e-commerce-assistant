export class SelectionRequestError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "idempotency_key_reused"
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
      | "candidate_missing_supplier",
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}
