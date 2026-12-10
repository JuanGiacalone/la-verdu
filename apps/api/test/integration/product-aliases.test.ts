import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/db/client.js";
import { resetDatabase, runMigrations } from "../../src/db/migrate.js";
import * as schema from "../../src/db/schema.js";
import { registerProductCrudRoutes } from "../../src/routes/products-crud.js";
import { expectRow } from "./helpers.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("Product alias DELETE (integration)", () => {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required for integration tests");
  const url = testDatabaseUrl;
  let handle: ReturnType<typeof createDatabase>;
  let app: FastifyInstance;
  let productAId: string;
  let productBId: string;

  beforeAll(async () => {
    await resetDatabase(url);
    await runMigrations(url);
    handle = createDatabase(url, 2);

    const products = await handle.db
      .insert(schema.product)
      .values([
        { officialName: "Tomate perita", unit: "KG" },
        { officialName: "Lechuga crespa", unit: "UNIT" },
      ])
      .returning();
    productAId = expectRow(
      products.filter((product) => product.officialName === "Tomate perita"),
      "product A",
    ).id;
    productBId = expectRow(
      products.filter((product) => product.officialName === "Lechuga crespa"),
      "product B",
    ).id;

    await handle.db.insert(schema.productAlias).values([
      { productId: productAId, textNormalized: "tomate" },
      { productId: productAId, textNormalized: "tomates" },
      { productId: productBId, textNormalized: "lechuga" },
    ]);

    app = Fastify();
    registerProductCrudRoutes(app, handle.db);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it("deletes only the selected alias and keeps the other aliases", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: `/admin/products/${productAId}/aliases/tomates`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });

    const aliases = await handle.db.select().from(schema.productAlias);
    expect(aliases.map((alias) => alias.textNormalized).sort()).toEqual(["lechuga", "tomate"]);
    expect(aliases.find((alias) => alias.textNormalized === "tomate")?.productId).toBe(productAId);
    expect(aliases.find((alias) => alias.textNormalized === "lechuga")?.productId).toBe(productBId);
  });

  it("does not fail when the alias does not exist", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: `/admin/products/${productAId}/aliases/inexistente`,
    });
    expect(response.statusCode).toBe(200);
    expect(await handle.db.select().from(schema.productAlias)).toHaveLength(2);
  });
});
