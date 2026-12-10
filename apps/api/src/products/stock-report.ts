import type { AvailabilityChange } from "../availability/service.js";

export interface StockReportProduct {
  readonly id: string;
  readonly officialName: string;
}

export interface StockReportAlias {
  readonly productId: string;
  readonly textNormalized: string;
}

export interface StockReportBranch {
  readonly id: string;
  readonly shortName: string;
  readonly fullName: string;
  readonly timezone: string;
}

export type StockReportParseResult =
  | { readonly kind: "not_stock_report" }
  | { readonly kind: "unknown" }
  | { readonly kind: "ambiguous"; readonly productNames: readonly string[] }
  | { readonly kind: "report"; readonly unavailableProductIds: readonly string[] };

export type BranchResolution =
  | { readonly kind: "selected"; readonly branch: StockReportBranch }
  | { readonly kind: "clarify" };

interface ProductMatch {
  readonly productId: string;
  readonly start: number;
  readonly end: number;
}

const ABSENCE_PATTERN = /\b(?:no\s+hay(?:\s+mas)?|se\s+acab(?:o|aron)|sin)\b/;
const PARTIAL_STOP_WORDS = new Set([
  "acabo",
  "acabaron",
  "hay",
  "mas",
  "para",
  "sucursal",
  "producto",
  "productos",
  "esta",
  "estan",
]);

export function normalizeStockText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsPriceChange(normalized: string): boolean {
  return /\b(?:precio\s+\d|a\s+\d|esta\s+(?:a\s+)?\d)|\$\s*\d/.test(normalized);
}

function productMatches(
  normalizedMessage: string,
  products: readonly StockReportProduct[],
  aliases: readonly StockReportAlias[],
): ProductMatch[] {
  const paddedMessage = ` ${normalizedMessage} `;
  const matches: ProductMatch[] = [];
  for (const product of products) {
    const names = [
      product.officialName,
      ...aliases
        .filter((alias) => alias.productId === product.id)
        .map((alias) => alias.textNormalized),
    ];
    for (const name of new Set(names.map(normalizeStockText).filter(Boolean))) {
      const start = paddedMessage.indexOf(` ${name} `);
      if (start >= 0) {
        matches.push({ productId: product.id, start, end: start + name.length + 2 });
      }
    }
  }
  return matches;
}

/**
 * Parses deterministic absence reports. Exact official names and aliases win;
 * overlapping aliases for different products and partial multi-matches ask.
 */
export function parseStockReport(
  message: string,
  products: readonly StockReportProduct[],
  aliases: readonly StockReportAlias[],
): StockReportParseResult {
  const normalized = normalizeStockText(message);
  if (!ABSENCE_PATTERN.test(normalized) || containsPriceChange(normalized)) {
    return { kind: "not_stock_report" };
  }

  const allMatches = productMatches(normalized, products, aliases);
  const matches = allMatches.filter(
    (match) =>
      !allMatches.some(
        (other) =>
          other.start <= match.start &&
          other.end >= match.end &&
          (other.start < match.start || other.end > match.end),
      ),
  );

  if (matches.length > 0) {
    const spans = new Map<string, Set<string>>();
    for (const match of matches) {
      const key = `${match.start}:${match.end}`;
      const productIds = spans.get(key) ?? new Set<string>();
      productIds.add(match.productId);
      spans.set(key, productIds);
    }
    const ambiguousIds = [...spans.values()].find((productIds) => productIds.size > 1);
    if (ambiguousIds) {
      return {
        kind: "ambiguous",
        productNames: products
          .filter((product) => ambiguousIds.has(product.id))
          .map((product) => product.officialName),
      };
    }
    return {
      kind: "report",
      unavailableProductIds: [...new Set(matches.map((match) => match.productId))],
    };
  }

  const fragments = normalized
    .replace(ABSENCE_PATTERN, " ")
    .split(" ")
    .filter((word) => word.length >= 4 && !PARTIAL_STOP_WORDS.has(word) && !/^\d+$/.test(word));
  const candidates = products.filter((product) => {
    const names = [
      product.officialName,
      ...aliases
        .filter((alias) => alias.productId === product.id)
        .map((alias) => alias.textNormalized),
    ].map(normalizeStockText);
    return fragments.some((fragment) => names.some((name) => name.includes(fragment)));
  });
  if (candidates.length === 1 && candidates[0]) {
    return { kind: "report", unavailableProductIds: [candidates[0].id] };
  }
  if (candidates.length > 1) {
    return {
      kind: "ambiguous",
      productNames: candidates.map((product) => product.officialName),
    };
  }
  return { kind: "unknown" };
}

export function buildStockReportChanges(
  products: readonly StockReportProduct[],
  unavailableProductIds: readonly string[],
): AvailabilityChange[] {
  const unavailable = new Set(unavailableProductIds);
  return [...products]
    .sort((left, right) => left.officialName.localeCompare(right.officialName, "es"))
    .map((product) => ({
      productId: product.id,
      type: "availability",
      availability: unavailable.has(product.id) ? "UNAVAILABLE" : "AVAILABLE",
    }));
}

export function formatStockReportEcho(
  branch: StockReportBranch,
  businessDate: string,
  products: readonly StockReportProduct[],
  unavailableProductIds: readonly string[],
): string {
  const unavailable = new Set(unavailableProductIds);
  const lines = [...products]
    .sort((left, right) => left.officialName.localeCompare(right.officialName, "es"))
    .map(
      (product) =>
        `- ${product.officialName}: ${unavailable.has(product.id) ? "no disponible" : "disponible"}`,
    );
  return `Entendí el reporte para ${branch.fullName} (${businessDate}):\n${lines.join("\n")}\n¿Lo aplico? Respondé sí o no.`;
}

export function formatProductClarification(productNames: readonly string[]): string {
  return `El nombre coincide con varios productos: ${productNames.join(", ")}. ¿Cuál quisiste decir?`;
}

export function resolveStockBranch(
  message: string,
  branches: readonly StockReportBranch[],
): BranchResolution {
  if (branches.length === 1 && branches[0]) return { kind: "selected", branch: branches[0] };
  const normalized = ` ${normalizeStockText(message)} `;
  const named = branches.filter((branch) => {
    const names = [normalizeStockText(branch.shortName), normalizeStockText(branch.fullName)];
    return names.some((name) => name && normalized.includes(` ${name} `));
  });
  if (named.length === 1 && named[0]) return { kind: "selected", branch: named[0] };
  return { kind: "clarify" };
}

export function formatBranchClarification(branches: readonly StockReportBranch[]): string {
  return `¿Para qué sucursal? Respondé ${branches.map((branch) => branch.shortName).join(" o ")}.`;
}

export function parseOwnerStockReply(message: string): boolean | undefined {
  const normalized = normalizeStockText(message);
  if (ABSENCE_PATTERN.test(normalized)) return undefined;
  if (normalized === "si" || normalized.startsWith("si ")) return true;
  if (normalized === "no" || normalized.startsWith("no ")) return false;
  return undefined;
}

export function businessDateInTimezone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
}
