import { describe, expect, it, vi } from "vitest";
import { inspectDraftCopyForAutoConfirmation } from "../src/draft-copy-job.js";

const copy = {
  title: "Women's Relaxed Cotton Shirt",
  description: "A relaxed shirt with a button front.",
  searchKeywords: ["cotton shirt", "button front top"],
};

describe("SHEIN AI copy quality", () => {
  it("passes compliant English copy and enforces the title limit", () => {
    expect(inspectDraftCopyForAutoConfirmation(copy)).toEqual([]);
    expect(inspectDraftCopyForAutoConfirmation({ ...copy, title: "A".repeat(150) })).toEqual([]);
    expect(inspectDraftCopyForAutoConfirmation({ ...copy, title: "A".repeat(151) }))
      .toContain("商品标题超过 150 字符");
  });

  it("reports invalid keywords, Chinese text, restricted terms and conflicting claims", () => {
    expect(inspectDraftCopyForAutoConfirmation({
      title: "Crocs Plush Slippers",
      description: "Waterproof slippers 商品描述",
      searchKeywords: ["plush, slippers"],
    })).toEqual(expect.arrayContaining([
      "搜索关键词必须是独立的英文短语",
      "英文文案含有中文字符",
      expect.stringContaining("Crocs"),
      expect.stringContaining("冲突词"),
    ]));
  });

  it("matches configured restricted terms as complete phrases", () => {
    vi.stubEnv("SHEIN_COPY_RESTRICTED_TERMS", "Example.Brand, clearance");
    try {
      expect(inspectDraftCopyForAutoConfirmation({ ...copy, description: "Example.Brand cotton shirt" }))
        .toContain("文案包含受限词：Example.Brand");
      expect(inspectDraftCopyForAutoConfirmation({ ...copy, description: "Example.Branding cotton shirt" }))
        .toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports missing copy and keywords", () => {
    expect(inspectDraftCopyForAutoConfirmation({ title: "", description: "", searchKeywords: [] }))
      .toEqual(expect.arrayContaining([
        "商品标题必须包含英文文字",
        "商品描述必须包含英文文字",
        "搜索关键词必须是独立的英文短语",
      ]));
  });
});
