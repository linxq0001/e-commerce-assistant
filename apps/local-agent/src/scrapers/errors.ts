export class SourceLoginRequiredError extends Error {
  constructor(
    readonly platform: "shein" | "1688" | "aliexpress",
    readonly url: string,
    message = `${platform} login or anti-bot verification is required.`,
  ) {
    super(message);
  }
}

export class MarketAnalysisError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
