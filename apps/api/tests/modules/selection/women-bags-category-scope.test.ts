import { describe, expect, test } from "vitest";
import { checkCompetitorCategoryScope } from "../../../src/modules/selection/auto-selection-rules.js";
import { SHEIN_US_WOMEN_BAGS_PACK } from "../../../src/modules/selection/radar/strategy-packs.js";

describe("SHEIN_US_WOMEN_BAGS_PACK categoryScope", () => {
  test("accepts items under 箱包/女士包包 subcategories and rejects shoes", () => {
    expect(
      checkCompetitorCategoryScope(
        {
          title: "Minimalist Evening Clutch",
          platformCategoryName: "箱包/女士包包/女士晚宴包",
        },
        SHEIN_US_WOMEN_BAGS_PACK.categoryScope,
      ).passed,
    ).toBe(true);

    expect(
      checkCompetitorCategoryScope(
        {
          title: "女士人字拖平底凉鞋",
          platformCategoryName: "鞋子/女士鞋子/女士凉鞋",
        },
        SHEIN_US_WOMEN_BAGS_PACK.categoryScope,
      ).passed,
    ).toBe(false);
  });
});
