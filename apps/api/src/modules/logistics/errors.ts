import type { ProblemDetails } from "@commerce/contracts";
import { AppError } from "../../middleware/errors.js";

export class LogisticsRequestError extends AppError {
  readonly details: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status = 400,
    retryable = false,
    details: Record<string, unknown> = {},
  ) {
    super({
      status,
      code,
      title: "Logistics request failed",
      detail: message,
      retryable,
    });
    this.name = "LogisticsRequestError";
    this.details = details;
  }

  override toProblemDetails(): ProblemDetails {
    return {
      ...super.toProblemDetails(),
      ...this.details,
    };
  }
}
