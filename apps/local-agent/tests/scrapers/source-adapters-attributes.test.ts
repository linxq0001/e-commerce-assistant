import { describe, expect, it } from "vitest";
import { parse1688AttributeTable } from "../../src/scrapers/source-adapters.js";

describe("parse1688AttributeTable", () => {
  it("extracts unescaped productFeatureList attributes including top highlight card materials", () => {
    const html = `
      <script>
        window.__INIT_DATA = {
          "productFeatureList": [
            {"name": "鞋面材质", "value": "合成革"},
            {"name": "内里材质", "value": "PU"},
            {"name": "鞋底材质", "values": ["PVC"]},
            {"name": "鞋头形状", "value": "方头"},
            {"name": "品牌", "value": "，"}
          ]
        };
      </script>
      <div id="productAttributes">
        <table>
          <tr><th>品牌</th><td>无品牌</td><th>风格</th><td>可爱风</td></tr>
        </table>
      </div>
    `;

    const attrs = parse1688AttributeTable(html);
    expect(attrs).toEqual([
      { name: "鞋面材质", value: "合成革" },
      { name: "内里材质", value: "PU" },
      { name: "鞋底材质", value: "PVC" },
      { name: "鞋头形状", value: "方头" },
      { name: "品牌", value: "无品牌" },
      { name: "风格", value: "可爱风" },
    ]);
  });

  it("extracts escaped featureAttributes JSON strings without losing table rows", () => {
    const html = `
      <script>
        window.__STATE = "{\\"featureAttributes\\":[{\\"name\\":\\"鞋面材质\\",\\"value\\":\\"超纤皮（革）\\"},{\\"name\\":\\"鞋垫材质\\",\\"value\\":\\"PU\\"}]}";
      </script>
      <div id="productAttributes">
        <table>
          <tr><th>鞋面材质</th><td>超纤皮（革）</td><th>货号</th><td>26114165</td></tr>
        </table>
      </div>
    `;

    const attrs = parse1688AttributeTable(html);
    expect(attrs).toEqual([
      { name: "鞋面材质", value: "超纤皮（革）" },
      { name: "鞋垫材质", value: "PU" },
      { name: "货号", value: "26114165" },
    ]);
  });
});
