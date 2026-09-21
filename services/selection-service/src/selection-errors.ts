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
      | "publishing_failed",
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}
