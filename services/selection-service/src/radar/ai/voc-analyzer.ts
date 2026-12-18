import type { VisionModelConfig } from "./visual-dna-extractor.js";

export interface CompetitorReviewSample {
  competitorId: string;
  rating: number; // 1..5
  text: string;
}

export interface VocComplaintEntry {
  topic: string;
  freqPct: number;
  severity1To5: number;
  solvableBySourcing: boolean;
  competitorCount: number;
  evidenceQuote: string;
}

export interface VocUniqueWeaknessEntry {
  topic: string;
  freqPct: number;
  severity1To5: number;
  competitorId: string;
  evidenceQuote: string;
}

export interface VocMustHavePoint {
  point: string;
  mentionPct: number;
  evidenceQuote: string;
}

export interface VocDualTableInsight {
  sampledCompetitorCount: number;
  sampledReviewCount: number;
  negativeReviewCount: number;
  categoryCommonComplaints: VocComplaintEntry[];
  competitorUniqueWeaknesses: VocUniqueWeaknessEntry[];
  mustHaveSellingPoints: VocMustHavePoint[];
  returnDrivers: string[];
  microInnovationTips: string[];
  listingCopyHints: string[];
}

export interface VocAnalyzer {
  analyze(input: {
    categoryCode: "women_shoes" | "women_apparel";
    reviews: readonly CompetitorReviewSample[];
  }): Promise<VocDualTableInsight>;
}

const NEGATIVE_THEMES: ReadonlyArray<{
  topic: string;
  pattern: RegExp;
  severity: number;
  solvableBySourcing: boolean;
  tip: string;
  copyHint: string;
}> = [
  {
    topic: "尺码偏小/偏窄 (Runs small / narrow)",
    pattern: /\b(runs?\s+small|too\s+small|too\s+tight|narrow|size\s+up|pinch)/i,
    severity: 4.5,
    solvableBySourcing: true,
    tip: "优先筛选标准美码宽楦鞋型/大码齐全工厂，避免欧码偏小模具",
    copyHint: "详情页明确标注尺码对照表与宽脚拍大半码提示，降低尺码退货",
  },
  {
    topic: "脚感偏硬/磨脚 (Uncomfortable / blisters)",
    pattern: /\b(uncomfortable|blister|rubs?|hard\s+sole|hurts?|stiff|painful)/i,
    severity: 4.2,
    solvableBySourcing: true,
    tip: "选款优先带乳胶软垫/防磨后跟贴或柔软内里的 1688 供应商",
    copyHint: "突出加厚软垫内底与防磨后跟设计卖点",
  },
  {
    topic: "做工瑕疵/开胶/拉链卡顿 (Glue / zipper / quality)",
    pattern: /\b(glue|broke|fell\s+apart|zipper|cheap|stitching|peel|smell|odor)/i,
    severity: 4.7,
    solvableBySourcing: true,
    tip: "淘汰低价作坊货，选择回头率高且支持质检的实力工厂并核验拉链/胶水工艺",
    copyHint: "强调精细车线与牢固鞋底工艺",
  },
  {
    topic: "鞋底打滑/不防滑 (Slippery sole)",
    pattern: /\b(slippery|no\s+grip|slips?|smooth\s+sole)/i,
    severity: 4.0,
    solvableBySourcing: true,
    tip: "优先选带橡胶防滑纹路大底的同款货源",
    copyHint: "标题与卖点强化 Non-Slip Rubber Sole 防滑大底属性",
  },
  {
    topic: "色差/与图片不符 (Color mismatch / not as pictured)",
    pattern: /\b(color|not\s+as\s+pictured|different\s+shade|darker|brighter)/i,
    severity: 3.6,
    solvableBySourcing: false,
    tip: "拿样核对自然光色差后再批量铺货",
    copyHint: "补充实拍细节图减少色差预期落差",
  },
];

const POSITIVE_THEMES: ReadonlyArray<{ point: string; pattern: RegExp }> = [
  { point: "版型显瘦/上脚惊艳 (Flattering / true to photo)", pattern: /\b(gorgeous|stunning|cute|beautiful|flattering|love\s+the\s+look|compliments)\b/i },
  { point: "久走舒适/轻便不累脚 (Comfortable / lightweight)", pattern: /\b(comfortable|comfy|soft|lightweight|all\s+day|cushion)\b/i },
  { point: "尺码精准 (True to size)", pattern: /\b(true\s+to\s+size|fits?\s+perfect|perfect\s+fit)\b/i },
  { point: "高性价比/质感超预期 (Great quality for price)", pattern: /\b(great\s+quality|worth\s+it|expensive\s+look|sturdy|well\s+made)\b/i },
];

export function analyzeReviewsHeuristically(reviews: readonly CompetitorReviewSample[]): VocDualTableInsight {
  const competitors = new Set(reviews.map((r) => r.competitorId));
  const negativeReviews = reviews.filter((r) => r.rating <= 3);
  const fiveStarReviews = reviews.filter((r) => r.rating >= 5);

  const categoryCommonComplaints: VocComplaintEntry[] = [];
  const competitorUniqueWeaknesses: VocUniqueWeaknessEntry[] = [];
  const microInnovationTips: string[] = [];
  const listingCopyHints: string[] = [];

  for (const theme of NEGATIVE_THEMES) {
    const matched = negativeReviews.filter((r) => theme.pattern.test(r.text));
    if (matched.length === 0) continue;
    const hitCompetitors = Array.from(new Set(matched.map((r) => r.competitorId)));
    const freqPct = Number(((matched.length / Math.max(negativeReviews.length, 1)) * 100).toFixed(1));
    const quote = matched[0]!.text.slice(0, 140);

    if (hitCompetitors.length >= 2 || competitors.size <= 1) {
      categoryCommonComplaints.push({
        topic: theme.topic,
        freqPct,
        severity1To5: theme.severity,
        solvableBySourcing: theme.solvableBySourcing,
        competitorCount: hitCompetitors.length,
        evidenceQuote: quote,
      });
    } else {
      competitorUniqueWeaknesses.push({
        topic: theme.topic,
        freqPct,
        severity1To5: theme.severity,
        competitorId: hitCompetitors[0]!,
        evidenceQuote: quote,
      });
    }
    microInnovationTips.push(theme.tip);
    listingCopyHints.push(theme.copyHint);
  }

  const mustHaveSellingPoints: VocMustHavePoint[] = [];
  for (const theme of POSITIVE_THEMES) {
    const matched = fiveStarReviews.filter((r) => theme.pattern.test(r.text));
    if (matched.length === 0) continue;
    mustHaveSellingPoints.push({
      point: theme.point,
      mentionPct: Number(((matched.length / Math.max(fiveStarReviews.length, 1)) * 100).toFixed(1)),
      evidenceQuote: matched[0]!.text.slice(0, 140),
    });
  }

  const returnDrivers = categoryCommonComplaints
    .filter((c) => c.severity1To5 >= 4.0)
    .map((c) => c.topic);

  return {
    sampledCompetitorCount: competitors.size,
    sampledReviewCount: reviews.length,
    negativeReviewCount: negativeReviews.length,
    categoryCommonComplaints: categoryCommonComplaints.sort((a, b) => b.freqPct - a.freqPct),
    competitorUniqueWeaknesses: competitorUniqueWeaknesses.sort((a, b) => b.freqPct - a.freqPct),
    mustHaveSellingPoints: mustHaveSellingPoints.sort((a, b) => b.mentionPct - a.mentionPct),
    returnDrivers,
    microInnovationTips: Array.from(new Set(microInnovationTips)),
    listingCopyHints: Array.from(new Set(listingCopyHints)),
  };
}

function readTextAiConfig(env: NodeJS.ProcessEnv = process.env): VisionModelConfig | null {
  const apiKey = (env.CATEGORY_AI_API_KEY ?? env.VISION_API_KEY ?? "").trim();
  const baseUrl = (env.CATEGORY_AI_BASE_URL ?? env.VISION_BASE_URL ?? "").trim();
  const model = (env.CATEGORY_AI_MODEL ?? env.VISION_MODEL ?? "").trim();
  if (!apiKey || !baseUrl || !model) return null;
  const fallback = (env.CATEGORY_AI_FALLBACK_MODELS ?? env.VISION_FALLBACK_MODELS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  return {
    apiKey,
    baseUrl: baseUrl.replace(/\/$/, ""),
    model,
    fallbackModels: fallback,
    timeoutMs: Number(env.CATEGORY_AI_TIMEOUT_MS ?? 45_000) || 45_000,
  };
}

export function createVocAnalyzer(config: VisionModelConfig | null = readTextAiConfig()): VocAnalyzer {
  return {
    async analyze({ categoryCode, reviews }) {
      const baseline = analyzeReviewsHeuristically(reviews);
      if (!config || reviews.length === 0) return baseline;

      const samplePayload = reviews.slice(0, 80).map((r) => ({
        c: r.competitorId,
        r: r.rating,
        t: r.text.slice(0, 220),
      }));

      for (const modelName of [config.model, ...config.fallbackModels]) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), config.timeoutMs);
        try {
          const response = await fetch(`${config.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: modelName,
              temperature: 0.1,
              response_format: { type: "json_object" },
              messages: [
                {
                  role: "system",
                  content:
                    "You are an e-commerce VOC analyst. Analyze ONLY the supplied reviews without inventing complaints. Return strict JSON with keys: categoryCommonComplaints ([{topic,freqPct,severity1To5,solvableBySourcing,competitorCount,evidenceQuote}]), competitorUniqueWeaknesses ([{topic,freqPct,severity1To5,competitorId,evidenceQuote}]), mustHaveSellingPoints ([{point,mentionPct,evidenceQuote}]), returnDrivers (string[]), microInnovationTips (string[]), listingCopyHints (string[]).",
                },
                {
                  role: "user",
                  content: `Category: ${categoryCode}. Reviews JSON: ${JSON.stringify(samplePayload)}`,
                },
              ],
            }),
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (!response.ok) continue;
          const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const content = payload.choices?.[0]?.message?.content;
          if (!content) continue;
          const parsed = JSON.parse(content) as Partial<VocDualTableInsight>;
          return {
            sampledCompetitorCount: baseline.sampledCompetitorCount,
            sampledReviewCount: baseline.sampledReviewCount,
            negativeReviewCount: baseline.negativeReviewCount,
            categoryCommonComplaints: Array.isArray(parsed.categoryCommonComplaints) ? parsed.categoryCommonComplaints : baseline.categoryCommonComplaints,
            competitorUniqueWeaknesses: Array.isArray(parsed.competitorUniqueWeaknesses) ? parsed.competitorUniqueWeaknesses : baseline.competitorUniqueWeaknesses,
            mustHaveSellingPoints: Array.isArray(parsed.mustHaveSellingPoints) ? parsed.mustHaveSellingPoints : baseline.mustHaveSellingPoints,
            returnDrivers: Array.isArray(parsed.returnDrivers) ? parsed.returnDrivers : baseline.returnDrivers,
            microInnovationTips: Array.isArray(parsed.microInnovationTips) ? parsed.microInnovationTips : baseline.microInnovationTips,
            listingCopyHints: Array.isArray(parsed.listingCopyHints) ? parsed.listingCopyHints : baseline.listingCopyHints,
          };
        } catch {
          clearTimeout(timer);
        }
      }

      return baseline;
    },
  };
}
