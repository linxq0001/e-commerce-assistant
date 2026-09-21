const form = new FormData();
form.set("category", "women_shoes");
form.set("productCode", `DIAG-${Date.now()}`);
form.set("supplierProductUrl", "https://detail.1688.com/offer/889150952956.html");
form.set("supplierPriceCny", "23.5");
form.set("weightKg", "0.55");
form.set("competitorProductUrl", "https://us.shein.com/product-p-429940102.html");
form.set("competitorPriceUsd", "13.4");
form.set("selectionKey", `DIAG-${Date.now()}`);

const response = await fetch("http://127.0.0.1:3000/api/collection/product-selections", {
  method: "POST",
  body: form,
  redirect: "manual",
});
console.info(JSON.stringify({
  status: response.status,
  location: response.headers.get("location"),
}));
if (response.status !== 303) console.info((await response.text()).slice(0, 1200));
