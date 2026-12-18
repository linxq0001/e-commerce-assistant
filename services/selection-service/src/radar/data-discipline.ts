export type ObservedValue<T> =
  | {
      status: "observed";
      value: T;
      source: string;
      observedAt: string;
    }
  | {
      status: "missing";
      reason: string;
    };

export interface DataCompletenessReport {
  completenessRatio: number;
  observedCount: number;
  totalCount: number;
  missingCriticalFields: string[];
  missingOptionalFields: string[];
  allowsGoVerdict: boolean;
}

export function observed<T>(value: T, source: string, observedAt: string): ObservedValue<T> {
  return {
    status: "observed",
    value,
    source,
    observedAt,
  };
}

export function missing<T = never>(reason: string): ObservedValue<T> {
  return {
    status: "missing",
    reason,
  };
}

export function isObserved<T>(field: ObservedValue<T> | undefined): field is Extract<ObservedValue<T>, { status: "observed" }> {
  return Boolean(field && field.status === "observed");
}

export function readObservedNumber(field: ObservedValue<number> | undefined): number | null {
  if (!isObserved(field)) return null;
  return Number.isFinite(field.value) ? field.value : null;
}

export interface CompletenessInput {
  critical: Record<string, ObservedValue<unknown> | undefined>;
  optional?: Record<string, ObservedValue<unknown> | undefined>;
  minRatioForGo?: number;
}

/**
 * Enforces strict no-hallucination data discipline:
 * any missing critical field explicitly blocks a `go` verdict and surfaces
 * exact missing field names instead of silently substituting fabricated values.
 */
export function evaluateDataCompleteness(input: CompletenessInput): DataCompletenessReport {
  const missingCriticalFields: string[] = [];
  const missingOptionalFields: string[] = [];
  let observedCount = 0;
  let totalCount = 0;

  for (const [key, field] of Object.entries(input.critical)) {
    totalCount += 1;
    if (isObserved(field)) {
      observedCount += 1;
    } else {
      missingCriticalFields.push(key);
    }
  }

  for (const [key, field] of Object.entries(input.optional ?? {})) {
    totalCount += 1;
    if (isObserved(field)) {
      observedCount += 1;
    } else {
      missingOptionalFields.push(key);
    }
  }

  const completenessRatio = totalCount === 0 ? 0 : Number((observedCount / totalCount).toFixed(4));
  const minRatio = input.minRatioForGo ?? 0.75;
  const allowsGoVerdict = missingCriticalFields.length === 0 && completenessRatio >= minRatio;

  return {
    completenessRatio,
    observedCount,
    totalCount,
    missingCriticalFields,
    missingOptionalFields,
    allowsGoVerdict,
  };
}
