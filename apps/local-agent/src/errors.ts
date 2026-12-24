import type { CheckpointPayload } from "@commerce/contracts";

export interface PausedAuthOptions {
  reason: string;
  code?: string;
  challenge?: string;
  recoveryUrl?: string;
  screenshotBytes?: Uint8Array;
  screenshotMimeType?: string;
  screenshotFilename?: string;
  metadata?: Record<string, unknown>;
}

export class PausedAuthError extends Error {
  readonly code: string;
  readonly reason: string;
  readonly challenge?: string;
  readonly recoveryUrl?: string;
  readonly screenshotBytes?: Uint8Array;
  readonly screenshotMimeType: string;
  readonly screenshotFilename: string;
  readonly metadata?: Record<string, unknown>;

  constructor(options: PausedAuthOptions) {
    super(options.reason);
    this.name = "PausedAuthError";
    this.code = options.code ?? "auth_challenge_required";
    this.reason = options.reason;
    if (options.challenge !== undefined) this.challenge = options.challenge;
    if (options.recoveryUrl !== undefined) this.recoveryUrl = options.recoveryUrl;
    if (options.screenshotBytes !== undefined) this.screenshotBytes = options.screenshotBytes;
    this.screenshotMimeType = options.screenshotMimeType ?? "image/png";
    this.screenshotFilename = options.screenshotFilename ?? "auth-checkpoint.png";
    if (options.metadata !== undefined) this.metadata = options.metadata;
  }

  toCheckpoint(screenshotMediaId?: string): CheckpointPayload {
    const metadata: Record<string, unknown> = {
      ...(this.metadata ?? {}),
      ...(this.recoveryUrl ? { recoveryUrl: this.recoveryUrl } : {}),
    };
    return {
      reason: this.reason,
      code: this.code,
      ...(this.challenge ? { challenge: this.challenge } : {}),
      ...(screenshotMediaId ? { screenshotMediaId } : {}),
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    };
  }
}

export class RetryableJobError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RetryableJobError";
    this.code = code;
  }
}

export class FatalJobError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FatalJobError";
    this.code = code;
  }
}
