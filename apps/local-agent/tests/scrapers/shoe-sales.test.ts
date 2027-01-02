import { expect, test } from "vitest";
import { build1688CandidateFromSearchCard, parse1688SearchCandidateLinks } from "../../src/scrapers/alibaba-image-search.js";

test("retains the original sales period even when the legacy hint truncates it", () => {
  const cardText = "女鞋 1双起批 近30天成交100+双 回头率35%";
  const [hint] = parse1688SearchCandidateLinks([{ offerId: "123456", priceCny: 12, supplierName: "甲鞋厂", cardText }]);
  expect(build1688CandidateFromSearchCard(hint!)?.supplierName).toBe("甲鞋厂");
  expect(build1688CandidateFromSearchCard(hint!)?.salesRaw).toEqual(cardText);
});

import { parseSheinSearchItemsFromPayload } from "../../src/scrapers/shein-search-discovery.js";

test("a missing reference price only passes through for women shoes", () => {
  const cards = [{ productId: "1234567", title: "Flat shoes", image: "https://img.example.com/shoe.jpg",
    url: "https://us.shein.com/Flat-Shoes-p-1234567.html" }];
  expect(parseSheinSearchItemsFromPayload(cards, 5, { category: "women_shoes" })[0]?.priceUsd).toBe(0);
  expect(parseSheinSearchItemsFromPayload(cards, 5, { category: "women_bags" })).toHaveLength(0);
});
