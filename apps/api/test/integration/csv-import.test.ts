import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import type { AppConfig } from "../../src/config.js";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import { createLogger } from "../../src/logging.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const config: AppConfig = {
  nodeEnv: "test",
  port: 0,
  databaseUrl: testDatabaseUrl ?? "postgres://unused",
  timezone: "America/Argentina/Buenos_Aires",
  logLevel: "silent",
  whatsappAppSecret: "",
  whatsappVerifyToken: "",
  whatsappAccessToken: "",
  whatsappPhoneNumberId: "",
  whatsappApiVersion: "v22.0",
  llmBaseUrl: "http://localhost:8082",
  llmApiKey: "",
  llmModel: "llm-stub",
  llmThinkingLevel: "high",
  sttBaseUrl: "http://localhost:8083",
  sttApiKey: "",
  sttModel: "stt-stub",
  printerAddress: "tcp://127.0.0.1:9100",
  printerPort: 9100,
};

describe.skipIf(!testDatabaseUrl)("CSV product import (integration)", () => {
  if (!testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for integration tests");
  }
  const url = testDatabaseUrl;
  let app: FastifyInstance;
  let handle: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);
    app = await buildApp({
      config: { ...config, databaseUrl: url },
      logger: createLogger({ level: "silent" }),
      readiness: { check: () => handle.check() },
      database: handle.db,
    });
  });

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it("imports products from a CSV body", async () => {
    const csv = [
      "Nombre de la sección,Código de PLU,Descripción,Tipo de Venta",
      "VERDURAS,3,Lechuga Manteca,Peso",
      "FRUTAS,84,Banana Brasil,Peso",
      "HUEVOS,107,Maple Huevo Color,Unidad",
    ].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      imported: 3,
      skipped: 0,
      errors: [],
      total: 3,
    });

    const rows = await handle.db.select().from((await import("../../src/db/schema.js")).product);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.officialName === "Lechuga Manteca")?.unit).toBe("KG");
    expect(rows.find((r) => r.officialName === "Lechuga Manteca")?.plu).toBe("3");
    expect(rows.find((r) => r.officialName === "Maple Huevo Color")?.unit).toBe("UNIT");
    expect(rows.find((r) => r.officialName === "Maple Huevo Color")?.plu).toBe("107");
  });

  it("skips duplicates and reports them", async () => {
    const csv = ["Descripción,Tipo de Venta", "Lechuga Manteca,Peso", "Nueva Fruta,Peso"].join(
      "\n",
    );

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.imported).toBe(1);
    expect(body.skipped).toBe(1);
  });

  it("reimports idempotently and updates existing products without duplicates", async () => {
    const csv = [
      "Descripción,Número de PLU,Precio Lista 1,Tipo de Venta",
      "Fruta Idempotente,1176,6000,Peso",
      "Fruta Idempotente Unidad,1177,7500,Unidad",
    ].join("\n");
    const request = {
      method: "POST" as const,
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    };

    const first = await app.inject(request);
    const second = await app.inject(request);

    expect(first.json()).toEqual({ imported: 2, skipped: 0, errors: [], total: 2 });
    expect(second.json()).toEqual({ imported: 0, skipped: 2, errors: [], total: 2 });
    const rows = await handle.db.select().from((await import("../../src/db/schema.js")).product);
    expect(rows.filter((row) => row.officialName.startsWith("Fruta Idempotente"))).toHaveLength(2);
    expect(rows.find((row) => row.officialName === "Fruta Idempotente")).toMatchObject({
      plu: "1176",
      referencePrice: "6000.00",
      unit: "KG",
    });
  });

  it("updates PLU and list-1 price through a normalized name match", async () => {
    const schema = await import("../../src/db/schema.js");
    await handle.db.insert(schema.product).values({
      officialName: "  PINA ",
      unit: "UNIT",
    });
    const csv = [
      "Descripción,Número de PLU,Precio Lista 1,Tipo de Venta",
      "Piña,176,6000,Peso",
    ].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.json()).toEqual({ imported: 0, skipped: 1, errors: [], total: 1 });
    const rows = await handle.db.select().from(schema.product);
    expect(rows.filter((row) => row.plu === "176")).toHaveLength(1);
    expect(rows.find((row) => row.plu === "176")).toMatchObject({
      officialName: "  PINA ",
      plu: "176",
      referencePrice: "6000.00",
      unit: "KG",
    });
  });

  it("preserves an existing price when the imported CSV has no price column", async () => {
    const schema = await import("../../src/db/schema.js");
    await handle.db.insert(schema.product).values({
      officialName: "Producto Con Precio Previo",
      plu: "3010",
      unit: "KG",
      referencePrice: "1234",
    });
    const csv = ["Descripción,Tipo de Venta", "Producto Con Precio Previo,Unidad"].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.json()).toEqual({ imported: 0, skipped: 1, errors: [], total: 1 });
    expect(
      (await handle.db.select().from(schema.product)).find((row) => row.plu === "3010"),
    ).toMatchObject({ referencePrice: "1234.00", unit: "UNIT" });
  });

  it("persists a zero list-1 price", async () => {
    const schema = await import("../../src/db/schema.js");
    const csv = [
      "Descripción,Número de PLU,Precio Lista 1,Precio promoción 1,Tipo de Venta",
      "Cajon,903,0,999,Unidad",
    ].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.json()).toEqual({ imported: 1, skipped: 0, errors: [], total: 1 });
    expect(
      (await handle.db.select().from(schema.product)).find((row) => row.plu === "903"),
    ).toMatchObject({ officialName: "Cajon", referencePrice: "0.00" });
  });

  it("updates the product identified only by PLU", async () => {
    const schema = await import("../../src/db/schema.js");
    await handle.db.insert(schema.product).values({
      officialName: "Bolsa anterior",
      plu: "915",
      unit: "KG",
    });
    const csv = [
      "Descripción,Número de PLU,Precio Lista 1,Tipo de Venta",
      "Bolsa Leña,915,4800,Unidad",
    ].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.json()).toEqual({ imported: 0, skipped: 1, errors: [], total: 1 });
    const rows = await handle.db.select().from(schema.product);
    expect(rows.filter((row) => row.plu === "915")).toHaveLength(1);
    expect(rows.find((row) => row.plu === "915")).toMatchObject({
      officialName: "Bolsa Leña",
      referencePrice: "4800.00",
      unit: "UNIT",
    });
  });

  it.each([
    { officialName: "Conflicto Nombre", plu: "2002", direction: "name with another PLU" },
    { officialName: "Conflicto PLU", plu: "2001", direction: "PLU with another name" },
  ])("rejects a $direction conflict without changing stored products", async (incoming) => {
    const schema = await import("../../src/db/schema.js");
    const existing = await handle.db.select().from(schema.product);
    if (!existing.some((row) => row.officialName === "Conflicto Nombre")) {
      await handle.db.insert(schema.product).values([
        { officialName: "Conflicto Nombre", plu: "2001", unit: "KG", referencePrice: "10" },
        { officialName: "Conflicto PLU", plu: "2002", unit: "UNIT", referencePrice: "20" },
      ]);
    }
    const before = await handle.db.select().from(schema.product);
    const csv = [
      "Descripción,Número de PLU,Precio Lista 1,Tipo de Venta",
      `${incoming.officialName},${incoming.plu},999,Peso`,
    ].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().imported).toBe(0);
    expect(response.json().skipped).toBe(1);
    expect(response.json().errors).toHaveLength(1);
    expect(response.json().errors[0]).toContain("productos diferentes");
    expect(await handle.db.select().from(schema.product)).toEqual(before);
  });

  it("preserves punctuation and near-name distinctions", async () => {
    const csv = [
      "Descripción,Número de PLU,Tipo de Venta",
      "Bolsa Zap. Anco,3001,Unidad",
      "Bolsa Zap Anco,3002,Unidad",
    ].join("\n");
    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.json()).toEqual({ imported: 2, skipped: 0, errors: [], total: 2 });
  });

  it("rejects an empty body", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: "",
    });

    expect(response.statusCode).toBe(400);
  });

  it("reports row-level errors for unknown sale types without changing products", async () => {
    const schema = await import("../../src/db/schema.js");
    const before = await handle.db.select().from(schema.product);
    const csv = ["Descripción,Tipo de Venta", "Producto X,Kilo"].join("\n");

    const response = await app.inject({
      method: "POST",
      url: "/admin/products/import-csv",
      headers: { "content-type": "text/plain" },
      payload: csv,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.imported).toBe(0);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toContain("Producto X");
    expect(await handle.db.select().from(schema.product)).toEqual(before);
  });
});
