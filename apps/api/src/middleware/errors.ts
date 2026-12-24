import type { ProblemDetails } from "@commerce/contracts";

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly retryable: boolean;

  constructor(options: {
    status: number;
    code: string;
    title: string;
    detail: string;
    retryable?: boolean;
  }) {
    super(options.detail);
    this.name = "AppError";
    this.status = options.status;
    this.code = options.code;
    this.title = options.title;
    this.retryable = options.retryable ?? false;
  }

  toProblemDetails(): ProblemDetails {
    return {
      type: `urn:commerce-assistant:problem:${this.code}`,
      title: this.title,
      status: this.status,
      code: this.code,
      detail: this.message,
      retryable: this.retryable,
    };
  }
}
