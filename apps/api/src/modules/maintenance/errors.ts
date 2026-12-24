import { AppError } from "../../middleware/errors.js";

export class MaintenanceRequestError extends AppError {
  constructor(
    code: string,
    message: string,
    status = 400,
    retryable = false,
  ) {
    super({
      status,
      code,
      title: "Maintenance request failed",
      detail: message,
      retryable,
    });
    this.name = "MaintenanceRequestError";
  }
}
