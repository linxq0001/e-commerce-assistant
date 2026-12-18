import { createHash } from "node:crypto";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import type { CategoryStrategyPack } from "../strategy-packs.js";

export interface VisualDnaExtraction {
  axes: Record<string, string | string[]>;
  ipRiskLevel: "none" | "medium" | "high";
  ipRiskEvidence: string | null;
  source: "vlm" | "title_fallback";
  modelName: string | null;
}

export interface VisionModelConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  fallbackModels: string[];
  timeoutMs: number;
}

export interface VisualDnaExtractor {
  extract(input: {
    strategyPack: CategoryStrategyPack;
    imageUrl: string | null;
    title: string;
    database?: AsyncDatabaseQueryable;
  }): Promise<VisualDnaExtraction>;
}

export function readVisionConfigFromEnv(env: NodeJS.ProcessEnv = process.env): VisionModelConfig | null {
  const apiKey = (env.VISION_API_KEY ?? "").trim();
  const baseUrl = (env.VISION_BASE_URL ?? "").trim();
  const model = (env.VISION_MODEL ?? "").trim();
  if (!apiKey || !baseUrl || !model) return null;
  const fallbackModels = (env.VISION_FALLBACK_MODELS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  return {
    apiKey,
    baseUrl: baseUrl.replace(/\/$/, ""),
    model,
    fallbackModels,
    timeoutMs: Number(env.CATEGORY_AI_TIMEOUT_MS ?? 45_000) || 45_000,
  };
}

const TITLE_PATTERNS: Record<string, ReadonlyArray<[RegExp, string]>> = {
  silhouette: [
    [/\bmary\s*jane\b/i, "mary_jane"],
    [/\bslingback\b/i, "slingback"],
    [/\bloafer\b/i, "loafer"],
    [/\bmule\b/i, "mule"],
    [/\b(cowgirl|cowboy|western)\b/i, "western_boot"],
    [/\bknee[\s-]?high\b/i, "knee_high_boot"],
    [/\bankle\s*boot\b/i, "ankle_boot"],
    [/\b(fur|snow|fuzzy|shearling)\s*boot\b/i, "fur_boot"],
    [/\bsandal\b/i, "sandal"],
    [/\bslipper\b/i, "slipper"],
    [/\bpump\b/i, "pump"],
    [/\bsneaker\b/i, "sneaker"],
    [/\bflat\b/i, "flat"],
    [/\bclog\b/i, "clog"],
  ],
  heelHeight: [
    [/\bkitten\s*heel\b/i, "kitten_heel"],
    [/\bchunky\s*heel|block\s*heel\b/i, "chunky_heel"],
    [/\bstiletto|high\s*heel\b/i, "stiletto_high"],
    [/\bplatform|wedge\b/i, "platform_wedge"],
    [/\blow\s*heel\b/i, "low_heel"],
    [/\bflat\b/i, "flat"],
  ],
  toeShape: [
    [/\bpointed\s*toe\b/i, "pointed_toe"],
    [/\bsquare\s*toe\b/i, "square_toe"],
    [/\balmond\s*toe\b/i, "almond_toe"],
    [/\bround\s*toe\b/i, "round_toe"],
    [/\bopen\s*toe|peep\s*toe\b/i, "open_toe"],
  ],
  shaftHeight: [
    [/\bwide\s*calf\b/i, "wide_calf"],
    [/\bover[\s-]?the[\s-]?knee|thigh\s*high\b/i, "over_knee"],
    [/\bknee[\s-]?high\b/i, "knee_high"],
    [/\bmid[\s-]?calf\b/i, "mid_calf"],
    [/\bankle\b/i, "ankle"],
  ],
  closure: [
    [/\bside\s*zip|zipper\b/i, "side_zip"],
    [/\blace[\s-]?up|tie\b/i, "lace_up"],
    [/\bslip[\s-]?on\b/i, "slip_on"],
    [/\bbuckle|strap\b/i, "buckle_strap"],
  ],
  upperMaterial: [
    [/\bsuede\b/i, "suede"],
    [/\bpatent\b/i, "patent_leather"],
    [/\bmesh|lace\b/i, "mesh"],
    [/\bvelvet\b/i, "velvet"],
    [/\b(fur|fuzzy|plush|shearling)\b/i, "faux_fur"],
    [/\bdenim\b/i, "denim"],
    [/\bleather|pu\b/i, "faux_leather"],
  ],
  decorElements: [
    [/\bbow\b/i, "bow"],
    [/\brhinestone|crystal|glitter|sparkl/i, "rhinestone"],
    [/\bstud|rivet|metal|chain\b/i, "metal_hardware"],
    [/\bpearl\b/i, "pearl"],
    [/\bembroider/i, "embroidery"],
    [/\bfringe|tassel\b/i, "fringe"],
  ],
  colorFamily: [
    [/\bburgundy|wine|maroon\b/i, "burgundy"],
    [/\bred\b/i, "red"],
    [/\bsilver|metallic\b/i, "silver"],
    [/\bgold\b/i, "gold"],
    [/\bpink|blush\b/i, "pink"],
    [/\bblue|navy|denim\b/i, "blue"],
    [/\bblack\b/i, "black"],
    [/\bwhite|ivory|cream\b/i, "white"],
    [/\bbrown|tan|camel|coffee|chocolate\b/i, "brown"],
    [/\bleopard|animal\b/i, "leopard"],
  ],
};

export function extractHeuristicDnaFromTitle(title: string, strategyPack: CategoryStrategyPack): VisualDnaExtraction {
  const axes: Record<string, string | string[]> = {};
  for (const axis of strategyPack.visualDnaAxes) {
    const patterns = TITLE_PATTERNS[axis];
    if (!patterns) continue;
    if (axis === "decorElements") {
      const found = patterns.filter(([regex]) => regex.test(title)).map(([, tag]) => tag);
      if (found.length > 0) axes[axis] = found;
    } else {
      const hit = patterns.find(([regex]) => regex.test(title));
      if (hit) axes[axis] = hit[1];
    }
  }
  const hasRedBottom = /\bred\s*bottom\b|\blouboutin\b/i.test(title);
  return {
    axes,
    ipRiskLevel: hasRedBottom ? "high" : "none",
    ipRiskEvidence: hasRedBottom ? "标题含红底鞋/高侵权特征词" : null,
    source: "title_fallback",
    modelName: null,
  };
}

export function createVisualDnaExtractor(config: VisionModelConfig | null = readVisionConfigFromEnv()): VisualDnaExtractor {
  return {
    async extract({ strategyPack, imageUrl, title, database }) {
      const cacheKey = imageUrl
        ? createHash("sha256").update(`${strategyPack.id}:${imageUrl}`).digest("hex")
        : null;

      if (cacheKey && database) {
        const cached = await database.queryOne<{
          visualDnaJson: Record<string, string | string[]>;
          ipRiskLevel: "none" | "medium" | "high";
          ipRiskEvidence: string | null;
          modelName: string | null;
        }>(
          `
            SELECT visual_dna_json AS "visualDnaJson", ip_risk_level AS "ipRiskLevel",
              ip_risk_evidence AS "ipRiskEvidence", model_name AS "modelName"
            FROM radar_visual_dna_cache
            WHERE image_key = $1
          `,
          [cacheKey],
        );
        if (cached) {
          return {
            axes: cached.visualDnaJson,
            ipRiskLevel: cached.ipRiskLevel,
            ipRiskEvidence: cached.ipRiskEvidence,
            source: "vlm",
            modelName: cached.modelName,
          };
        }
      }

      if (!config || !imageUrl) {
        return extractHeuristicDnaFromTitle(title, strategyPack);
      }

      const models = [config.model, ...config.fallbackModels];
      for (const modelName of models) {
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
                    "You are a cross-border fashion product merchandiser and IP risk analyst. Extract ONLY visually observed attributes. Never guess unseen facts; omit axes that cannot be observed. Return strict JSON with keys: axes (object), ipRiskLevel ('none'|'medium'|'high'), ipRiskEvidence (string or null).",
                },
                {
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text: `Category: ${strategyPack.displayName}. Requested axes: ${strategyPack.visualDnaAxes.join(", ")}. Title hint: ${title}. Identify visible design elements and check for visible luxury brand logos, monograms, or iconic trademarked silhouettes (e.g. red sole Louboutin, Dior Oblique, Chanel CC, UGG tag).`,
                    },
                    { type: "image_url", image_url: { url: imageUrl } },
                  ],
                },
              ],
            }),
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (!response.ok) continue;
          const payload = (await response.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const rawContent = payload.choices?.[0]?.message?.content;
          if (!rawContent) continue;
          const parsed = JSON.parse(rawContent) as {
            axes?: Record<string, string | string[]>;
            ipRiskLevel?: "none" | "medium" | "high";
            ipRiskEvidence?: string | null;
          };
          const result: VisualDnaExtraction = {
            axes: parsed.axes && typeof parsed.axes === "object" ? parsed.axes : {},
            ipRiskLevel: parsed.ipRiskLevel === "high" || parsed.ipRiskLevel === "medium" ? parsed.ipRiskLevel : "none",
            ipRiskEvidence: typeof parsed.ipRiskEvidence === "string" ? parsed.ipRiskEvidence : null,
            source: "vlm",
            modelName,
          };

          if (cacheKey && database) {
            await database.execute(
              `
                INSERT INTO radar_visual_dna_cache (
                  image_key, strategy_pack_id, image_url, visual_dna_json, ip_risk_level, ip_risk_evidence, model_name
                ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
                ON CONFLICT (image_key) DO NOTHING
              `,
              [
                cacheKey,
                strategyPack.id,
                imageUrl,
                JSON.stringify(result.axes),
                result.ipRiskLevel,
                result.ipRiskEvidence,
                modelName,
              ],
            );
          }
          return result;
        } catch {
          clearTimeout(timer);
        }
      }

      return extractHeuristicDnaFromTitle(title, strategyPack);
    },
  };
}
