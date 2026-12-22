import { describe, expect, it } from "vitest";
import { eligibleAiAttributeConfidence } from "../src/platform-attribute-resolution.js";

describe("SHEIN AI attribute confidence", () => {
  const options = [{ optionId: "round", label: "Round toe" }];

  it.each([
    [0.85, "round", "high"],
    [0.6, "round", "medium"],
    [0.59, "round", undefined],
    [0.99, "invalid", undefined],
    [Number.NaN, "round", undefined],
  ])("evaluates confidence %s for enum value %s", (confidence, optionId, expected) => {
    expect(eligibleAiAttributeConfidence({ fieldId: "toe", confidence, optionId }, options))
      .toBe(expected);
  });
});
