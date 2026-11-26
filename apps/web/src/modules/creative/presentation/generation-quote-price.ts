export function generationQuotePriceLabel(price: Record<string, unknown>) {
  if (price.kind === "included") {
    if (Object.keys(price).length !== 3 || price.units !== "1") return "";
    if (price.action === "creative.static") return "Included · 1 static output";
    if (price.action === "creative.video") return "Included · 1 video output";
    return "";
  }
  if (typeof price.credits === "number" && Number.isFinite(price.credits))
    return `${price.credits} credits`;
  if (typeof price.amount === "number" && typeof price.currency === "string")
    return `${price.currency} ${price.amount}`;
  return "";
}
