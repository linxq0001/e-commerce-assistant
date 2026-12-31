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

export type FirstListingAction = "accept_quote" | "reject_quote" | "recolor" | "price" | "hold_listing" | "stock" | "list";

export interface FirstListingPad {
  resourceId: string;
  platformImageId: string;
  color: string;
}

export interface FirstListingTarget {
  scanId?: string;
  verifyRecolor?: boolean;
  verifyStock?: boolean;
  stockMode?: "initialize" | "confirm";
  openApiTarget?: string;
  spu?: string;
  productCode: string;
  submittedAt: string;
  warehouse: string;
  skus: Array<{ storeSku: string; priceCents: number; inventory: number; size?: number; color?: string }>;
  pads: FirstListingPad[];
  galleries: Array<{ color: string; platformImageIds: string[]; restoreUrls?: string[]; restoreFiles?: string[] }>;
  quoteTicketId?: string;
  requiresQuote?: boolean;
}

export interface FirstListingObservation {
  conflict?: string;
  spu: string;
  quoteCents?: number;
  quoteStatus?: "actionable" | "accepted" | "rejected";
  quoteBlockedReason?: string;
  quoteTickets?: Array<{ id: string; status: "actionable" | "accepted" | "rejected" }>;
  pendingListing: boolean;
  canRecolor: boolean;
  recolorBlockedReason?: string;
  recolorVerified: boolean;
  pricesVerified: boolean;
  inventoryVerified: boolean;
  automaticShelf?: boolean;
  manualShelf?: boolean;
  canHoldListing?: boolean;
  canList: boolean;
  listed: boolean;
  skcNames?: string[];
}

export interface MediaUploadProgress {
  total: number;
  completed: number;
  current: string;
  resourceId?: string;
  receipts: Record<string, string>;
}

export function validPadGroups(pads: FirstListingPad[], galleries: FirstListingTarget["galleries"]) {
  if (!pads.length || new Set(pads.map(p => p.resourceId)).size !== pads.length) return false;
  if (!pads.some(p => p.resourceId.startsWith("library:"))) {
    return pads.length === 3 && new Set(pads.map(p => p.platformImageId)).size === 3;
  }
  return pads.length === galleries.length * 3 && new Set(galleries.map(g => g.color)).size === galleries.length
    && galleries.every(g => {
      const group = pads.filter(p => p.color === g.color);
      return group.length === 3 && g.platformImageIds.length > 3 && group.every((p, i) =>
        p.resourceId.startsWith("library:") && p.platformImageId && p.platformImageId === g.platformImageIds[i]
        && !g.platformImageIds.slice(3).includes(p.platformImageId));
    });
}
