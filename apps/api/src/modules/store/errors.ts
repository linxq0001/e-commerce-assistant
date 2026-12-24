import type { ProblemDetails } from "@commerce/contracts";
import { AppError } from "../../middleware/errors.js";

export type StoreErrorStatus = 400 | 401 | 404 | 409 | 422 | 501;

export class StoreRequestError extends AppError {
  readonly details: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status: StoreErrorStatus,
    details: Record<string, unknown> = {},
  ) {
    super({
      status,
      code,
      title: "Store request failed",
      detail: message,
      retryable: status === 409 && code !== "store_identity_mismatch",
    });
    this.name = "StoreRequestError";
    this.details = details;
  }

  override toProblemDetails(): ProblemDetails {
    return {
      ...super.toProblemDetails(),
      ...this.details,
    };
  }
}
