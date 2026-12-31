import { AppError } from "../../middleware/errors.js";

export class MarketingRequestError extends AppError {
  constructor(code: string, message: string, status: number, retryable = false) {
    super({
      status,
      code,
      title: code,
      detail: message,
      retryable,
    });
    this.name = "MarketingRequestError";
  }
}
