import { describe, expect, it } from "vitest";
import {
  mapSourceParameters,
  type SourceParameterFieldRule,
} from "../../../src/modules/publishing/source-parameter-mapping.js";

const upperMaterialField: SourceParameterFieldRule = {
  id: "112",
  label: "鞋面材质",
  labelEn: "Upper Material",
  control: "select",
  required: true,
  requirement: "required",
  options: [
    "5930411",
    "5930413",
    "5930417",
    "5930418",
    "5930427",
    "5930430",
    "5930435",
    "5930443",
    "5930444",
  ],
  optionLabels: {
    "5930411": "帆布 / Canvas",
    "5930413": "棉 / Cotton",
    "5930417": "织物 / Fabric",
    "5930418": "仿皮草 / Faux Fur",
    "5930427": "网纱 / Mesh",
    "5930430": "PU皮革 / PU Leather",
    "5930435": "仿麂皮绒 / Suedette",
    "5930443": "真皮 / Genuine Leather",
    "5930444": "超纤皮革 / Microfiber Leather",
  },
};

function mapUpper(value: string, field: SourceParameterFieldRule = upperMaterialField) {
  const mapped = mapSourceParameters(
    {
      sourceProductId: "prod-1",
      attributes: [{ name: "鞋面材质", value }],
    },
    [field],
  );
  return mapped["112"]?.value;
}

describe("mapSourceParameters material synonyms", () => {
  it.each([
    ["合成革", "5930430"],
    ["人造PU", "5930430"],
    ["PU", "5930430"],
    ["仿皮", "5930430"],
    ["超纤皮（革）", "5930444"],
    ["超细纤维", "5930444"],
    ["超纤", "5930444"],
    ["网布", "5930427"],
    ["透气网布", "5930427"],
    ["布面", "5930417"],
    ["纺织品类", "5930417"],
    ["绒面", "5930435"],
    ["人造短毛绒", "5930418"],
    ["棉质", "5930413"],
    ["头层牛皮", "5930443"],
  ])("maps %s to %s", (sourceValue, expectedOptionId) => {
    expect(mapUpper(sourceValue)).toBe(expectedOptionId);
  });

  it("prefers exact option matches over alias fallback", () => {
    const fieldWithPatent: SourceParameterFieldRule = {
      ...upperMaterialField,
      options: [...(upperMaterialField.options ?? []), "5930457"],
      optionLabels: {
        ...upperMaterialField.optionLabels,
        "5930457": "漆皮 / Patent Leather",
      },
    };
    expect(mapUpper("漆皮", fieldWithPatent)).toBe("5930457");
  });

  it("does not fabricate a mapping when target option is absent", () => {
    expect(mapUpper("未知复合材料")).toBeUndefined();
    const fieldWithoutPu: SourceParameterFieldRule = {
      ...upperMaterialField,
      options: ["5930411"],
      optionLabels: { "5930411": "帆布 / Canvas" },
    };
    expect(mapUpper("合成革", fieldWithoutPu)).toBeUndefined();
  });
});
