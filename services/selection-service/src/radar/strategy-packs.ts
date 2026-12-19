export type RadarPlatform = "shein" | "amazon" | "temu" | "tiktok_shop" | "noon";
export type RadarCategoryCode = string;

export interface DimensionWeights {
  demand: number;
  momentum: number;
  competition: number;
  economics: number;
  supply: number;
  fitRisk: number;
}

export interface HardGateThresholds {
  minNetMarginPct: number;
  maxVolumetricRatio: number;
  maxCompetitorSaturation: number;
  maxBrandConcentrationCr5: number;
  minCompetitorRating: number;
  minRatingSampleSize: number;
  maxSupplierMoq: number;
  minUsSizeCoverageRatio: number;
}

export interface VerdictThresholds {
  goMinOpportunityScore: number;
  watchMinOpportunityScore: number;
  minCompletenessForGo: number;
}

export interface SeasonPeakWindow {
  seasonTag: "spring" | "summer" | "autumn" | "winter" | "holiday" | "all_season";
  peakMonths: readonly number[]; // 1..12
  keywords: readonly string[];
}

export interface CategoryScopeConfig {
  platformCategoryUrl?: string;
  platformPromoSlug?: string;
  platformCategoryIds?: readonly string[];
  searchAnchorTerm?: string;
  includeTerms?: readonly string[];
  excludeTerms?: readonly string[];
}

export interface RadarAutomationConfig {
  autoRefreshEnabled?: boolean;
  refreshMode?: "local_csv" | "live_store" | "external_google_trends";
  refreshStoreId?: string;
  refreshIntervalHours?: number;
  lastAutoRefreshAt?: string | null;
  autoDispatchEnabled?: boolean;
  autoDispatchMinScore?: number;
  autoDispatchCooldownDays?: number;
  autoDispatchMaxNichesPerCycle?: number;
  watchlistAutoCheckEnabled?: boolean;
  watchlistCheckIntervalHours?: number;
  lastWatchlistCheckAt?: string | null;
}

export interface CategoryStrategyPack {
  id: string;
  displayName: string;
  platform: RadarPlatform;
  market: string;
  categoryCode: RadarCategoryCode;
  visualDnaAxes: readonly string[];
  requiredUsSizes: readonly string[];
  dimensionWeights: DimensionWeights;
  verdictThresholds: VerdictThresholds;
  hardGates: HardGateThresholds;
  returnBufferRate: number;
  platformCommissionRate: number;
  defaultMarketingDiscountRate: number;
  seasonLeadDays: number;
  seasonalCalendar: readonly SeasonPeakWindow[];
  defaultIpBlocklist: readonly string[];
  categoryScope?: CategoryScopeConfig;
  automation?: RadarAutomationConfig;
  complianceSchema?: {
    requireHsCode?: boolean;
    requiredCerts?: readonly string[];
  };
}

export const SHEIN_US_WOMEN_SHOES_PACK: CategoryStrategyPack = {
  id: "shein-us-women-shoes",
  displayName: "SHEIN US 女鞋",
  platform: "shein",
  market: "US",
  categoryCode: "women_shoes",
  visualDnaAxes: [
    "silhouette",
    "heelHeight",
    "toeShape",
    "shaftHeight",
    "closure",
    "upperMaterial",
    "decorElements",
    "colorFamily",
    "seasonality",
  ],
  requiredUsSizes: ["US6", "US7", "US8", "US9", "US10", "US11"],
  dimensionWeights: {
    demand: 0.2,
    momentum: 0.2,
    competition: 0.2,
    economics: 0.2,
    supply: 0.1,
    fitRisk: 0.1,
  },
  verdictThresholds: {
    goMinOpportunityScore: 72,
    watchMinOpportunityScore: 48,
    minCompletenessForGo: 0.75,
  },
  hardGates: {
    minNetMarginPct: 22,
    maxVolumetricRatio: 2.2,
    maxCompetitorSaturation: 45,
    maxBrandConcentrationCr5: 65,
    minCompetitorRating: 4.1,
    minRatingSampleSize: 20,
    maxSupplierMoq: 20,
    minUsSizeCoverageRatio: 0.65,
  },
  returnBufferRate: 0.15,
  platformCommissionRate: 0.1,
  defaultMarketingDiscountRate: 0.15,
  seasonLeadDays: 45,
  seasonalCalendar: [
    { seasonTag: "spring", peakMonths: [3, 4, 5], keywords: ["loafer", "mary jane", "ballet", "flat", "slingback", "mule"] },
    { seasonTag: "summer", peakMonths: [6, 7, 8], keywords: ["sandal", "wedge", "flip flop", "slide", "espadrille", "jelly", "beach"] },
    { seasonTag: "autumn", peakMonths: [9, 10, 11], keywords: ["ankle boot", "cowgirl", "western", "chelsea", "combat", "knee high", "clog"] },
    { seasonTag: "winter", peakMonths: [11, 12, 1, 2], keywords: ["fur boot", "snow boot", "fuzzy", "plush", "shearling", "winter", "ugg"] },
    { seasonTag: "holiday", peakMonths: [11, 12], keywords: ["christmas", "xmas", "new year", "glitter", "rhinestone"] },
  ],
  defaultIpBlocklist: [
    "red bottom",
    "louboutin",
    "cuccoo",
    "ugg",
    "birkenstock",
    "crocs",
    "nike",
    "jordan",
    "adidas",
    "yeezy",
    "new balance",
    "dior",
    "chanel",
    "gucci",
    "valentino",
    "hermes",
    "prada",
    "balenciaga",
    "jimmy choo",
    "steve madden",
    "dr martens",
    "doc martens",
    "converse",
    "vans",
    "skechers",
  ],
  categoryScope: {
    platformCategoryUrl: "https://us.shein.com/Shoes-c-1745.html",
    platformPromoSlug: "women-shoes-sale",
    platformCategoryIds: ["1745"],
    searchAnchorTerm: "women shoes",
    includeTerms: [
      "shoe",
      "shoes",
      "heel",
      "heels",
      "boot",
      "boots",
      "bootie",
      "booties",
      "sandal",
      "sandals",
      "flat",
      "flats",
      "ballet",
      "ballerina",
      "loafer",
      "loafers",
      "mary jane",
      "pump",
      "pumps",
      "stiletto",
      "wedge",
      "wedges",
      "mule",
      "mules",
      "clog",
      "clogs",
      "slipper",
      "slippers",
      "slide",
      "slides",
      "flip flop",
      "flip-flop",
      "sneaker",
      "sneakers",
      "trainer",
      "trainers",
      "espadrille",
      "slingback",
      "oxford",
      "moccasin",
      "footwear",
      "鞋",
      "靴",
      "凉鞋",
      "拖鞋",
      "单鞋",
      "高跟",
    ],
    excludeTerms: [
      "insole",
      "insoles",
      "shoelace",
      "shoelaces",
      "shoe lace",
      "shoe charm",
      "shoe charms",
      "shoe clip",
      "shoe horn",
      "shoe rack",
      "shoe bag",
      "shoe box",
      "shoe tree",
      "heel pad",
      "heel grip",
      "foot pad",
      "socks",
      "sock",
      "stockings",
      "tights",
      "dress",
      "dresses",
      "blouse",
      "shirt",
      "t-shirt",
      "tee",
      "pants",
      "jeans",
      "trousers",
      "skirt",
      "skirts",
      "shorts",
      "jacket",
      "coat",
      "hoodie",
      "sweater",
      "cardigan",
      "jumpsuit",
      "romper",
      "bikini",
      "swimsuit",
      "lingerie",
      "bra",
      "pajama",
      "handbag",
      "tote bag",
      "crossbody bag",
      "backpack",
      "wallet",
      "necklace",
      "earring",
      "earrings",
      "bracelet",
      "sunglasses",
      "hat",
      "cap",
      "wig",
      "phone case",
      "men's",
      "mens",
      "boys",
      "toddler",
      "kids",
      "baby",
      "鞋垫",
      "鞋带",
      "鞋花",
      "鞋扣",
      "鞋盒",
      "鞋架",
      "袜子",
      "男鞋",
      "童鞋",
    ],
  },
};

export const SHEIN_US_WOMEN_APPAREL_PACK: CategoryStrategyPack = {
  id: "shein-us-women-apparel",
  displayName: "SHEIN US 女装",
  platform: "shein",
  market: "US",
  categoryCode: "women_apparel",
  visualDnaAxes: [
    "garmentType",
    "neckline",
    "sleeveStyle",
    "length",
    "fabric",
    "pattern",
    "fitStyle",
    "decorElements",
    "colorFamily",
    "seasonality",
  ],
  requiredUsSizes: ["S", "M", "L", "XL"],
  dimensionWeights: {
    demand: 0.2,
    momentum: 0.2,
    competition: 0.2,
    economics: 0.2,
    supply: 0.1,
    fitRisk: 0.1,
  },
  verdictThresholds: {
    goMinOpportunityScore: 72,
    watchMinOpportunityScore: 48,
    minCompletenessForGo: 0.75,
  },
  hardGates: {
    minNetMarginPct: 25,
    maxVolumetricRatio: 2.0,
    maxCompetitorSaturation: 50,
    maxBrandConcentrationCr5: 65,
    minCompetitorRating: 4.1,
    minRatingSampleSize: 20,
    maxSupplierMoq: 20,
    minUsSizeCoverageRatio: 0.75,
  },
  returnBufferRate: 0.18,
  platformCommissionRate: 0.1,
  defaultMarketingDiscountRate: 0.15,
  seasonLeadDays: 35,
  seasonalCalendar: [
    { seasonTag: "spring", peakMonths: [3, 4, 5], keywords: ["floral dress", "cardigan", "trench", "blouse", "midi skirt"] },
    { seasonTag: "summer", peakMonths: [6, 7, 8], keywords: ["bikini", "swimsuit", "sundress", "linen", "tank top", "shorts", "romper"] },
    { seasonTag: "autumn", peakMonths: [9, 10, 11], keywords: ["sweater", "hoodie", "blazer", "jacket", "knitted", "turtleneck"] },
    { seasonTag: "winter", peakMonths: [11, 12, 1, 2], keywords: ["puffer", "coat", "fleece", "thermal", "velvet", "fur coat"] },
    { seasonTag: "holiday", peakMonths: [11, 12], keywords: ["christmas", "sequin", "party dress", "velvet dress"] },
  ],
  defaultIpBlocklist: [
    "dazy",
    "motf",
    "romwe",
    "emery rose",
    "lululemon",
    "alo yoga",
    "skims",
    "zara",
    "nike",
    "adidas",
    "north face",
    "chanel",
    "dior",
    "gucci",
    "prada",
    "burberry",
    "disney",
    "hello kitty",
    "sanrio",
    "barbie",
  ],
  categoryScope: {
    platformCategoryUrl: "https://us.shein.com/Women-Clothing-c-2030.html",
    platformPromoSlug: "women-clothing-sale",
    platformCategoryIds: ["2030"],
    searchAnchorTerm: "women clothing",
    includeTerms: [
      "dress",
      "dresses",
      "top",
      "tops",
      "blouse",
      "shirt",
      "tee",
      "t-shirt",
      "sweater",
      "cardigan",
      "hoodie",
      "sweatshirt",
      "jacket",
      "coat",
      "blazer",
      "trench",
      "pants",
      "jeans",
      "trousers",
      "leggings",
      "skirt",
      "skirts",
      "shorts",
      "jumpsuit",
      "romper",
      "bodysuit",
      "bikini",
      "swimsuit",
      "vest",
      "tank",
      "camisole",
      "set",
      "outfit",
      "连衣裙",
      "上衣",
      "外套",
      "裤",
      "半身裙",
      "卫衣",
      "毛衣",
    ],
    excludeTerms: [
      "men's",
      "mens",
      "boys",
      "toddler",
      "kids",
      "baby",
      "phone case",
      "earrings",
      "necklace",
      "bracelet",
      "sunglasses",
      "shoes",
      "boots",
      "sandals",
      "heels",
      "sneakers",
      "slippers",
      "handbag",
      "backpack",
      "wig",
      "男装",
      "童装",
    ],
  },
};

export const BUILTIN_STRATEGY_PACKS: readonly CategoryStrategyPack[] = [
  SHEIN_US_WOMEN_SHOES_PACK,
  SHEIN_US_WOMEN_APPAREL_PACK,
];

export function getBuiltinStrategyPack(id: string): CategoryStrategyPack | undefined {
  return BUILTIN_STRATEGY_PACKS.find((pack) => pack.id === id);
}

export function buildCustomStrategyPack(input: {
  id: string;
  displayName: string;
  categoryCode: string;
  platform?: RadarPlatform;
  market?: string;
  minNetMarginPct?: number;
  returnBufferRate?: number;
  categoryScope?: CategoryScopeConfig;
  automation?: RadarAutomationConfig;
}): CategoryStrategyPack {
  const minNetMarginPct = typeof input.minNetMarginPct === "number" && Number.isFinite(input.minNetMarginPct)
    ? Math.max(5, Math.min(80, input.minNetMarginPct))
    : 22;
  const returnBufferRate = typeof input.returnBufferRate === "number" && Number.isFinite(input.returnBufferRate)
    ? Math.max(0, Math.min(0.6, input.returnBufferRate))
    : 0.12;
  return {
    id: input.id,
    displayName: input.displayName,
    platform: input.platform ?? "shein",
    market: input.market ?? "US",
    categoryCode: input.categoryCode,
    visualDnaAxes: ["silhouette", "material", "colorFamily", "decorElements", "seasonality"],
    requiredUsSizes: [],
    dimensionWeights: {
      demand: 0.2,
      momentum: 0.2,
      competition: 0.2,
      economics: 0.2,
      supply: 0.1,
      fitRisk: 0.1,
    },
    verdictThresholds: {
      goMinOpportunityScore: 72,
      watchMinOpportunityScore: 48,
      minCompletenessForGo: 0.7,
    },
    hardGates: {
      minNetMarginPct,
      maxVolumetricRatio: 2.2,
      maxCompetitorSaturation: 45,
      maxBrandConcentrationCr5: 65,
      minCompetitorRating: 4.1,
      minRatingSampleSize: 20,
      maxSupplierMoq: 20,
      minUsSizeCoverageRatio: 0,
    },
    returnBufferRate,
    platformCommissionRate: 0.1,
    defaultMarketingDiscountRate: 0.15,
    seasonLeadDays: 30,
    seasonalCalendar: [],
    defaultIpBlocklist: ["nike", "adidas", "disney", "chanel", "dior", "gucci", "prada", "louis vuitton"],
    ...(input.categoryScope ? { categoryScope: input.categoryScope } : {}),
    ...(input.automation ? { automation: input.automation } : {}),
  };
}

export function normalizeDimensionWeights(weights: DimensionWeights): DimensionWeights {
  const entries = Object.entries(weights) as Array<[keyof DimensionWeights, number]>;
  const clamped = entries.map(([key, value]) => [key, Math.max(0.05, Number.isFinite(value) ? value : 0.1)] as const);
  const sum = clamped.reduce((acc, [, value]) => acc + value, 0);
  const normalized = Object.fromEntries(
    clamped.map(([key, value]) => [key, Number((value / sum).toFixed(4))]),
  ) as unknown as DimensionWeights;
  const totalAfterRounding = Object.values(normalized).reduce((acc, value) => acc + value, 0);
  const diff = Number((1 - totalAfterRounding).toFixed(4));
  normalized.demand = Number((normalized.demand + diff).toFixed(4));
  return normalized;
}
