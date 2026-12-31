import type {
  MarketingApproveProposalRequest,
  MarketingDiscountCampaignView,
  MarketingExecuteProposalRequest,
  MarketingOverviewResponse,
  MarketingPatchProposalRequest,
  MarketingPlatformCampaignView,
  MarketingProposalView,
  MarketingStoreSkcView,
} from "@commerce/contracts";
import { apiJsonFetch } from "./api-client";

export async function fetchMarketingOverview(
  storeId?: string,
  signal?: AbortSignal,
): Promise<MarketingOverviewResponse> {
  const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : "";
  return await apiJsonFetch<MarketingOverviewResponse>(`/api/marketing/overview${qs}`, {
    ...(signal ? { signal } : {}),
  });
}

export async function fetchMarketingStoreSkcs(
  storeId: string,
  filters: { q?: string; coverage?: string; risk?: string } = {},
  signal?: AbortSignal,
): Promise<{ storeId: string; total: number; items: MarketingStoreSkcView[] }> {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.coverage && filters.coverage !== "all") params.set("coverage", filters.coverage);
  if (filters.risk && filters.risk !== "all") params.set("risk", filters.risk);
  const qs = params.toString();
  return await apiJsonFetch(
    `/api/marketing/stores/${encodeURIComponent(storeId)}/skcs${qs ? `?${qs}` : ""}`,
    { ...(signal ? { signal } : {}) },
  );
}

export async function fetchMarketingStoreCampaigns(
  storeId: string,
  signal?: AbortSignal,
): Promise<{
  storeId: string;
  discountCampaigns: MarketingDiscountCampaignView[];
  platformCampaigns: MarketingPlatformCampaignView[];
}> {
  return await apiJsonFetch(
    `/api/marketing/stores/${encodeURIComponent(storeId)}/campaigns`,
    { ...(signal ? { signal } : {}) },
  );
}

export async function triggerMarketingInspection(
  storeId: string,
  includeOpenApi = true,
): Promise<{ jobId: string; status: string; reused: boolean }> {
  return await apiJsonFetch(`/api/marketing/stores/${encodeURIComponent(storeId)}/inspect`, {
    method: "POST",
    body: JSON.stringify({ includeOpenApi }),
  });
}

export async function fetchMarketingProposals(
  storeId?: string,
  status?: string,
  signal?: AbortSignal,
): Promise<{ total: number; items: MarketingProposalView[] }> {
  const params = new URLSearchParams();
  if (storeId) params.set("storeId", storeId);
  if (status && status !== "all") params.set("status", status);
  const qs = params.toString();
  return await apiJsonFetch(`/api/marketing/proposals${qs ? `?${qs}` : ""}`, {
    ...(signal ? { signal } : {}),
  });
}

export async function patchMarketingProposal(
  proposalId: string,
  patch: MarketingPatchProposalRequest,
): Promise<{ proposal: MarketingProposalView }> {
  return await apiJsonFetch(`/api/marketing/proposals/${encodeURIComponent(proposalId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function approveMarketingProposal(
  proposalId: string,
  options: Partial<MarketingApproveProposalRequest> = {},
): Promise<{
  proposal: MarketingProposalView;
  execution: { jobId: string; dryRun: boolean } | null;
}> {
  return await apiJsonFetch(
    `/api/marketing/proposals/${encodeURIComponent(proposalId)}/approve`,
    {
      method: "POST",
      body: JSON.stringify({
        dryRun: options.dryRun ?? false,
        ...(options.approvedBy ? { approvedBy: options.approvedBy } : {}),
        enqueueExecution: options.enqueueExecution ?? true,
      }),
    },
  );
}

export async function executeMarketingProposal(
  proposalId: string,
  options: Partial<MarketingExecuteProposalRequest> = {},
): Promise<{
  proposal: MarketingProposalView;
  execution: { jobId: string; dryRun: boolean };
}> {
  return await apiJsonFetch(
    `/api/marketing/proposals/${encodeURIComponent(proposalId)}/execute`,
    {
      method: "POST",
      body: JSON.stringify({ dryRun: options.dryRun ?? false }),
    },
  );
}

export async function rejectMarketingProposal(
  proposalId: string,
  reason?: string,
): Promise<{ proposal: MarketingProposalView }> {
  return await apiJsonFetch(
    `/api/marketing/proposals/${encodeURIComponent(proposalId)}/reject`,
    {
      method: "POST",
      body: JSON.stringify({ ...(reason ? { reason } : {}) }),
    },
  );
}
