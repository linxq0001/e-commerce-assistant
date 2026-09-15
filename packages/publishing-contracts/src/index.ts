export const publicationSteps = [
  "editor_binding",
  "basic_information",
  "attributes",
  "variants",
  "sales_package_data",
  "media_upload",
  "sku_verification",
  "manual_review",
  "automatic_submission",
  "status_sync",
] as const;

export type PublicationStep = typeof publicationSteps[number];

export interface BrowserExecutionIdentity {
  storeId: string;
  attemptId: string;
  step: PublicationStep;
  externalStoreId: string;
  platformStoreId: string;
  targetId?: string;
  revisionId: string;
  productCode: string;
}

export function isPublicationStep(value: unknown): value is PublicationStep {
  return typeof value === "string" && publicationSteps.includes(value as PublicationStep);
}
