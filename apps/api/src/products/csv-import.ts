import { eq } from "drizzle-orm";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";

export interface CsvImportResult {
  readonly imported: number;
  readonly skipped: number;
  readonly errors: readonly string[];
  readonly total: number;
}

export interface ParsedProduct {
  readonly officialName: string;
  readonly plu: string | null;
  readonly unit: "KG" | "UNIT" | "BUNCH";
  readonly referencePrice: number | null;
}

/**
 * Parses a CSV string and returns an array of rows, each row being an array
 * of field values. Handles quoted fields, escaped quotes ("") and both \n
 * and \r\n line endings. Blank lines are skipped.
 */
export function parseCsv(text: string): string[][] {
  // Strip a leading BOM (UTF-8/UTF-16) so header detection works on POS exports.
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  const rows: string[][] = [];
  let current: string[] = [];
  let field = "";
  let inQuotes = false;
  let atFieldStart = true;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (char === '"') {
        if (next === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
      atFieldStart = false;
    } else if (char === ",") {
      current.push(field);
      field = "";
      atFieldStart = true;
    } else if (char === "\n") {
      current.push(field);
      if (current.some((value) => value.trim() !== "")) {
        rows.push(current);
      }
      current = [];
      field = "";
      atFieldStart = true;
    } else if (char === "\r") {
      // Skip \r; \n handles the line break.
    } else {
      field += char;
      atFieldStart = false;
    }
  }

  // Flush the last field and row.
  if (field !== "" || !atFieldStart || current.length > 0) {
    current.push(field);
  }
  if (current.length > 0 && current.some((value) => value.trim() !== "")) {
    rows.push(current);
  }

  return rows;
}

const UNIT_MAP: Record<string, "KG" | "UNIT" | "BUNCH"> = {
  peso: "KG",
  unidad: "UNIT",
  atado: "BUNCH",
};

function normalize(value: string): string {
  return value
    .replace(/^\ufeff/, "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeProductName(value: string): string {
  return normalize(value).replace(/\s+/g, " ");
}

/**
 * Extracts products from a headed POS export or the headerless 43-column
 * products-laverdu layout. Returns parsed products and row-level errors.
 */
export function extractProducts(rows: string[][]): {
  products: ParsedProduct[];
  errors: string[];
} {
  const products: ParsedProduct[] = [];
  const errors: string[] = [];

  if (rows.length === 0) {
    return { products, errors: ["El archivo CSV está vacío."] };
  }

  const headerRow = rows[0];
  if (!headerRow) {
    return { products, errors: ["El archivo CSV está vacío."] };
  }
  const header = headerRow.map(normalize);
  const headed = header.some(
    (h) => h === "descripcion" || h.includes("descripcion") || h.includes("description"),
  );
  const headerless = !headed && headerRow.length >= 7 && UNIT_MAP[normalize(headerRow[6] ?? "")];
  let nameIndex = 2;
  let pluIndex: number = 3;
  let unitIndex = 6;
  let priceIndex: number = 4;
  let firstDataRow = 0;

  if (!headerless) {
    nameIndex = header.findIndex(
      (h) => h === "descripcion" || h.includes("descripcion") || h.includes("description"),
    );
    pluIndex = header.findIndex((h) => h.includes("numero") && h.includes("plu"));
    if (pluIndex === -1) {
      pluIndex = header.findIndex((h) => h.includes("codigo") && h.includes("plu"));
    }
    unitIndex = header.findIndex(
      (h) => h === "tipo de venta" || (h.includes("tipo") && h.includes("venta")),
    );
    priceIndex = header.indexOf("precio lista 1");
    if (priceIndex === -1) {
      priceIndex = header.findIndex((h) => h.includes("precio lista 1"));
    }
    if (priceIndex === -1) {
      priceIndex = header.findIndex((h) => h.includes("precio lista") && !h.includes("2"));
    }
    if (priceIndex === -1) {
      priceIndex = header.findIndex(
        (h) => h.includes("precio") && !h.includes("lista") && !h.includes("promocion"),
      );
    }
    firstDataRow = 1;
  }

  if (nameIndex === -1) {
    return {
      products,
      errors: ['No se encontró la columna "Descripción" en el encabezado.'],
    };
  }
  if (unitIndex === -1) {
    return {
      products,
      errors: ['No se encontró la columna "Tipo de Venta" en el encabezado.'],
    };
  }

  for (let i = firstDataRow; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) {
      continue;
    }
    const name = (row[nameIndex] ?? "").trim();
    const plu = (row[pluIndex] ?? "").trim() || null;
    const unitRaw = (row[unitIndex] ?? "").trim().toLowerCase();

    if (name === "") {
      // Skip blank rows silently.
      continue;
    }

    const unit = UNIT_MAP[unitRaw];
    if (!unit) {
      errors.push(`Fila ${i + 1}: "${name}" tiene tipo de venta desconocido "${unitRaw}".`);
      continue;
    }

    let referencePrice: number | null = null;
    if (priceIndex !== -1) {
      const rawPrice = (row[priceIndex] ?? "").trim();
      if (rawPrice !== "") {
        const parsed = Number(rawPrice.replace(",", "."));
        if (Number.isFinite(parsed) && parsed >= 0) {
          referencePrice = parsed;
        }
      }
    }

    products.push({ officialName: name, plu, unit, referencePrice });
  }

  return { products, errors };
}

/**
 * Imports products through the existing catalog schema. Normalized names and
 * PLUs upsert the same product; ambiguous name/PLU pairs are rejected intact.
 */
export async function importProductsFromCsv(
  db: Database,
  csvText: string,
): Promise<CsvImportResult> {
  const rows = parseCsv(csvText);
  const { products, errors } = extractProducts(rows);

  let imported = 0;
  let skipped = 0;
  const allErrors = [...errors];
  const existingProducts = await db.select().from(schema.product);
  const byName = new Map(
    existingProducts.map((product) => [normalizeProductName(product.officialName), product]),
  );
  const byPlu = new Map(
    existingProducts
      .filter((product) => product.plu !== null)
      .map((product) => [product.plu as string, product]),
  );

  for (const product of products) {
    const nameMatch = byName.get(normalizeProductName(product.officialName));
    const pluMatch = product.plu === null ? undefined : byPlu.get(product.plu);

    if (nameMatch && pluMatch && nameMatch.id !== pluMatch.id) {
      skipped += 1;
      allErrors.push(
        `Producto "${product.officialName}": el nombre y el PLU ${product.plu} identifican productos diferentes ("${nameMatch.officialName}" y "${pluMatch.officialName}"); no se modificó ninguno.`,
      );
      continue;
    }

    const existing = nameMatch ?? pluMatch;
    if (existing) {
      const updatedRows = await db
        .update(schema.product)
        .set({
          officialName: nameMatch ? existing.officialName : product.officialName,
          plu: product.plu ?? existing.plu,
          unit: product.unit,
          referencePrice:
            product.referencePrice !== null
              ? String(product.referencePrice)
              : existing.referencePrice,
          updatedAt: new Date(),
        })
        .where(eq(schema.product.id, existing.id))
        .returning();
      const updated = updatedRows[0];
      if (!updated) {
        throw new Error(`No se pudo actualizar el producto "${product.officialName}".`);
      }
      byName.delete(normalizeProductName(existing.officialName));
      if (existing.plu !== null) byPlu.delete(existing.plu);
      byName.set(normalizeProductName(updated.officialName), updated);
      if (updated.plu !== null) byPlu.set(updated.plu, updated);
      skipped += 1;
      continue;
    }

    const insertedRows = await db
      .insert(schema.product)
      .values({
        officialName: product.officialName,
        plu: product.plu,
        unit: product.unit,
        referencePrice: product.referencePrice !== null ? String(product.referencePrice) : null,
      })
      .returning();
    const inserted = insertedRows[0];
    if (!inserted) {
      throw new Error(`No se pudo importar el producto "${product.officialName}".`);
    }
    byName.set(normalizeProductName(inserted.officialName), inserted);
    if (inserted.plu !== null) byPlu.set(inserted.plu, inserted);
    imported += 1;
  }

  return {
    imported,
    skipped,
    errors: allErrors,
    total: products.length + errors.length,
  };
}
