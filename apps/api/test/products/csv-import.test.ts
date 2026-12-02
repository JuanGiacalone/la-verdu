import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractProducts, parseCsv } from "../../src/products/csv-import.js";

describe("parseCsv", () => {
  it("parses a simple CSV with a header", () => {
    const text = "a,b,c\n1,2,3\n4,5,6";
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
      ["4", "5", "6"],
    ]);
  });

  it("handles quoted fields with commas", () => {
    const text = 'name,desc\n"Smith, John","hello, world"';
    expect(parseCsv(text)).toEqual([
      ["name", "desc"],
      ["Smith, John", "hello, world"],
    ]);
  });

  it("handles escaped quotes", () => {
    const text = 'name,desc\n"He said ""hi""",ok';
    expect(parseCsv(text)).toEqual([
      ["name", "desc"],
      ['He said "hi"', "ok"],
    ]);
  });

  it("handles \\r\\n line endings", () => {
    const text = "a,b\r\n1,2\r\n";
    expect(parseCsv(text)).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("skips blank lines", () => {
    const text = "a,b\n\n1,2\n";
    expect(parseCsv(text)).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("extractProducts", () => {
  it("extracts products from a POS export CSV", () => {
    const rows = [
      ["Nombre de la sección", "Código de PLU", "Descripción", "Tipo de Venta"],
      ["VERDURAS", "3", "Lechuga Manteca", "Peso"],
      ["VERDURAS", "6", "Lechuga Crespa", "Peso"],
      ["FRUTAS", "84", "Banana Brasil", "Peso"],
      ["HUEVOS", "107", "Maple Huevo Color", "Unidad"],
    ];
    const { products, errors } = extractProducts(rows);
    expect(errors).toEqual([]);
    expect(products).toEqual([
      { officialName: "Lechuga Manteca", plu: "3", unit: "KG", referencePrice: null },
      { officialName: "Lechuga Crespa", plu: "6", unit: "KG", referencePrice: null },
      { officialName: "Banana Brasil", plu: "84", unit: "KG", referencePrice: null },
      { officialName: "Maple Huevo Color", plu: "107", unit: "UNIT", referencePrice: null },
    ]);
  });

  it("trims whitespace from names and units", () => {
    const rows = [
      ["Descripción", "Tipo de Venta"],
      ["  Verdeo  ", "Peso     "],
    ];
    const { products, errors } = extractProducts(rows);
    expect(errors).toEqual([]);
    expect(products).toEqual([
      { officialName: "Verdeo", plu: null, unit: "KG", referencePrice: null },
    ]);
  });

  it("extracts the reference price from 'Precio Lista 1'", () => {
    const rows = [
      ["Descripción", "Tipo de Venta", "Precio Lista 1"],
      ["Tomate", "Peso", "1200"],
      ["Banana", "Peso", "850,50"],
      ["Lechuga", "Unidad", ""],
    ];
    const { products, errors } = extractProducts(rows);
    expect(errors).toEqual([]);
    expect(products).toEqual([
      { officialName: "Tomate", plu: null, unit: "KG", referencePrice: 1200 },
      { officialName: "Banana", plu: null, unit: "KG", referencePrice: 850.5 },
      { officialName: "Lechuga", plu: null, unit: "UNIT", referencePrice: null },
    ]);
  });

  it("reports an error for unknown sale types", () => {
    const rows = [
      ["Descripción", "Tipo de Venta"],
      ["Producto X", "Kilo"],
    ];
    const { products, errors } = extractProducts(rows);
    expect(products).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Producto X");
  });

  it("returns an error when the header is missing", () => {
    const rows = [["foo", "bar"]];
    const { products, errors } = extractProducts(rows);
    expect(products).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it("skips blank rows", () => {
    const rows = [
      ["Descripción", "Tipo de Venta"],
      ["", ""],
      ["Banana", "Peso"],
    ];
    const { products } = extractProducts(rows);
    expect(products).toEqual([
      { officialName: "Banana", plu: null, unit: "KG", referencePrice: null },
    ]);
  });

  it("uses list 1 instead of list 2 or promotion prices, including zero", () => {
    const rows = [
      [
        "Descripción",
        "Número de PLU",
        "Precio Lista 2",
        "Precio promoción 1",
        "Precio Lista 1",
        "Tipo de Venta",
      ],
      ["Cajon", "903", "999", "1", "0", "Unidad"],
    ];
    expect(extractProducts(rows)).toEqual({
      products: [{ officialName: "Cajon", plu: "903", unit: "UNIT", referencePrice: 0 }],
      errors: [],
    });
  });

  it("parses headerless rows and quoted commas in product names", () => {
    const rows = parseCsv('OTROS,999,"Bolsa, grande",999,0,999,Unidad');
    expect(extractProducts(rows)).toEqual({
      products: [{ officialName: "Bolsa, grande", plu: "999", unit: "UNIT", referencePrice: 0 }],
      errors: [],
    });
  });

  it("imports all 207 products from the real headerless UTF-8 export", () => {
    const csv = readFileSync(new URL("../../../../products-laverdu.csv", import.meta.url), "utf8");
    const rows = parseCsv(csv);
    const { products, errors } = extractProducts(rows);

    expect(rows).toHaveLength(207);
    expect(rows.find((row) => row[2] === "Durazno")).toHaveLength(43);
    expect(errors).toEqual([]);
    expect(products).toHaveLength(207);
    expect(new Set(products.map((product) => product.plu)).size).toBe(207);
    expect(products.find((product) => product.officialName === "Piña")).toEqual({
      officialName: "Piña",
      plu: "176",
      unit: "KG",
      referencePrice: 6000,
    });
    expect(products.find((product) => product.officialName === "Piña Unidad")).toMatchObject({
      plu: "177",
      unit: "UNIT",
    });
    expect(products.find((product) => product.officialName === "Bolsa Leña")).toEqual({
      officialName: "Bolsa Leña",
      plu: "915",
      unit: "UNIT",
      referencePrice: 4800,
    });
    expect(products.find((product) => product.officialName === "Cajon")).toMatchObject({
      plu: "903",
      referencePrice: 0,
    });
    expect(products.filter((product) => product.officialName.startsWith("EJEMPLO"))).toHaveLength(
      2,
    );
  });

  it("keeps the legacy headed Latin-1 export working", () => {
    const buffer = readFileSync(new URL("../../../../articulos de prueba.csv", import.meta.url));
    const { products, errors } = extractProducts(
      parseCsv(new TextDecoder("iso-8859-1").decode(buffer)),
    );

    expect(errors).toEqual([]);
    expect(products.slice(0, 3)).toEqual([
      {
        officialName: "EJEMPLO POR PESO",
        plu: "1",
        unit: "KG",
        referencePrice: 100,
      },
      {
        officialName: "EJEMPLO UNITARIO",
        plu: "2",
        unit: "UNIT",
        referencePrice: 200,
      },
      {
        officialName: "Lechuga Manteca",
        plu: "3",
        unit: "KG",
        referencePrice: null,
      },
    ]);
  });
});
