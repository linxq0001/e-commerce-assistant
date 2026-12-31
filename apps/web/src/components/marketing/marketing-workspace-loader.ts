import type {
  MarketingDiscountCampaignView,
  MarketingOverviewResponse,
  MarketingPlatformCampaignView,
  MarketingProposalView,
  MarketingStoreSkcView,
} from "@commerce/contracts";

export interface MarketingWorkspaceFetchers {
  fetchOverview: (storeId?: string, signal?: AbortSignal) => Promise<MarketingOverviewResponse>;
  fetchProposals: (
    storeId: string,
    status?: string,
    signal?: AbortSignal,
  ) => Promise<{ total: number; items: MarketingProposalView[] }>;
  fetchCampaigns: (
    storeId: string,
    signal?: AbortSignal,
  ) => Promise<{
    storeId: string;
    discountCampaigns: MarketingDiscountCampaignView[];
    platformCampaigns: MarketingPlatformCampaignView[];
  }>;
  fetchSkcs: (
    storeId: string,
    filters?: { q?: string; coverage?: string; risk?: string },
    signal?: AbortSignal,
  ) => Promise<{ storeId: string; total: number; items: MarketingStoreSkcView[] }>;
}

export interface MarketingWorkspaceSetters {
  setOverview: (ov: MarketingOverviewResponse) => void;
  setProposals: (items: MarketingProposalView[]) => void;
  setDiscountCampaigns: (items: MarketingDiscountCampaignView[]) => void;
  setPlatformCampaigns: (items: MarketingPlatformCampaignView[]) => void;
  setSkcs: (items: MarketingStoreSkcView[]) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  onResolveInitialStoreId: (storeId: string) => void;
}

export async function executeMarketingWorkspaceLoad(input: {
  requestedStoreId?: string | undefined;
  currentSelectedStoreId: string;
  signal: AbortSignal;
  seq: number;
  getCurrentSeq: () => number;
  silent: boolean;
  fetchers: MarketingWorkspaceFetchers;
  setters: MarketingWorkspaceSetters;
}): Promise<void> {
  const {
    requestedStoreId,
    currentSelectedStoreId,
    signal,
    seq,
    getCurrentSeq,
    silent,
    fetchers,
    setters,
  } = input;

  try {
    const ov = await fetchers.fetchOverview(requestedStoreId || undefined, signal);
    if (signal.aborted || seq !== getCurrentSeq()) return;

    const effectiveStoreId = requestedStoreId || ov.selectedStoreId || "";
    if (!effectiveStoreId) {
      setters.setOverview(ov);
      setters.setProposals([]);
      setters.setDiscountCampaigns([]);
      setters.setPlatformCampaigns([]);
      setters.setSkcs([]);
      setters.setError(null);
      if (!silent) setters.setLoading(false);
      return;
    }

    const [propRes, campRes, skcRes] = await Promise.all([
      fetchers.fetchProposals(effectiveStoreId, undefined, signal),
      fetchers.fetchCampaigns(effectiveStoreId, signal),
      fetchers.fetchSkcs(effectiveStoreId, {}, signal),
    ]);
    if (signal.aborted || seq !== getCurrentSeq()) return;

    setters.setOverview(ov);
    setters.setProposals(propRes.items);
    setters.setDiscountCampaigns(campRes.discountCampaigns);
    setters.setPlatformCampaigns(campRes.platformCampaigns);
    setters.setSkcs(skcRes.items);
    setters.setError(null);
    if (!silent) setters.setLoading(false);

    // Resolve default storeId strictly AFTER all initial data commits and loading clears,
    // so React flushing setSelectedStoreId cannot abort in-flight requests and strand loading=true.
    if (effectiveStoreId !== currentSelectedStoreId) {
      setters.onResolveInitialStoreId(effectiveStoreId);
    }
  } catch (err) {
    if (signal.aborted || seq !== getCurrentSeq()) return;
    setters.setError(err instanceof Error ? err.message : "加载营销活动数据失败");
    if (!silent) setters.setLoading(false);
  }
}
