export class SettlementRequestError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "unsupported_file"
      | "not_found"
      | "sync_unavailable"
      | "selection_service_unavailable",
    message: string,
    readonly status: 400 | 404 | 409 | 502,
  ) {
    super(message);
  }
}
