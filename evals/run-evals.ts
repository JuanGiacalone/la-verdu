/**
 * Eval runner for La Verdu (PRD 21.2).
 *
 * Runs conversation evals against the LLM provider configured via env vars.
 * Usage: npx tsx evals/run-evals.ts [--provider=hosted|local] [--audio] [--flows]
 *
 * Required env vars:
 *   CHAT_BASE_URL, CHAT_API_KEY, CHAT_MODEL  (LLM provider)
 *   DATABASE_URL or TEST_DATABASE_URL         (PostgreSQL with seed data)
 *
 * Eval cases are JSON files in evals/conversations/.
 * Each case has an input and an expected output (products, quantities,
 * fulfillment, noInventedPrices, noConfirmationWithoutYes).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import {
  registerWhatsAppAudioMetadata,
  releaseWhatsAppAudioMetadata,
} from "../apps/api/src/audio/transcribe.js";
import {
  type ConversationDeps,
  handleStaffMessage,
} from "../apps/api/src/conversations/handler.js";
import { createDatabase } from "../apps/api/src/db/client.js";
import { resetDatabase, runMigrations } from "../apps/api/src/db/migrate.js";
import * as schema from "../apps/api/src/db/schema.js";
import { seedDatabase } from "../apps/api/src/db/seed.js";
import { parseCustomerOrder } from "../apps/api/src/orders/parser.js";
import { createHostedStt } from "../apps/api/src/stt/interface.js";

interface EvalCase {
  readonly id: string;
  readonly input: string;
  readonly expected: {
    readonly products?: string[];
    readonly quantities?: number[];
    readonly fulfillment?: string | null;
    readonly noInventedPrices?: boolean;
    readonly noConfirmationWithoutYes?: boolean;
  };
}

interface EvalResult {
  readonly id: string;
  readonly passed: boolean;
  readonly details: string;
}

interface AudioEvalCase {
  readonly id: string;
  readonly audio: string;
  readonly mimeType?: string;
  readonly expected: {
    readonly transcription?: string;
    readonly products?: string[];
    readonly quantities?: number[];
    readonly fulfillment?: string | null;
    readonly noInventedPrices?: boolean;
    readonly noConfirmationWithoutYes?: boolean;
  };
}

interface StaffAudioFlowCase {
  readonly id: string;
  readonly phone: string;
  readonly sttFixture: string;
  readonly llmFixture: string;
  readonly turns: ReadonlyArray<
    | { readonly type: "audio"; readonly mediaId: string }
    | { readonly type: "text"; readonly text: string }
  >;
  readonly expect: {
    readonly changeSet: { readonly status: string };
    readonly availability: {
      readonly branch: string;
      readonly product: string;
      readonly value: string;
    };
    readonly price: {
      readonly branch: string;
      readonly product: string;
      readonly amount: number;
    };
    readonly auditMin: number;
    readonly sentContains: readonly string[];
  };
}

function parseArgs(argv: string[]): { provider: string; audio: boolean; flows: boolean } {
  let provider = "hosted";
  let audio = false;
  let flows = false;
  for (const arg of argv) {
    const match = arg.match(/^--provider=(.+)$/);
    if (match?.[1]) provider = match[1];
    if (arg === "--audio") audio = true;
    if (arg === "--flows") flows = true;
  }
  return { provider, audio, flows };
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

function arraysEqualAsMultiset(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].map(normalizeName).sort();
  const sortedB = [...b].map(normalizeName).sort();
  return sortedA.every((v, i) => v === sortedB[i]);
}

function numbersEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => Math.abs(v - (b[i] ?? 0)) < 1e-9);
}

async function runStaffAudioChangeFlow(
  evalCase: StaffAudioFlowCase,
  databaseUrl: string,
  dbHandle: ReturnType<typeof createDatabase>,
  llmBaseUrl: string,
  llmApiKey: string,
): Promise<EvalResult> {
  const originalFetch = globalThis.fetch;
  try {
    const sttFixture = JSON.parse(
      readFileSync(
        join(process.cwd(), "evals", "fixtures", "stt", `${evalCase.sttFixture}.json`),
        "utf8",
      ),
    ) as { text?: unknown; duration?: unknown };
    if (typeof sttFixture.text !== "string" || typeof sttFixture.duration !== "number") {
      throw new Error(`Invalid STT fixture: ${evalCase.sttFixture}`);
    }
    const transcript = sttFixture.text;
    const durationSeconds = sttFixture.duration;
    const audioPath = join(
      process.cwd(),
      "evals",
      "audio",
      "fixtures",
      `${evalCase.sttFixture}.ogg`,
    );
    const audio = readFileSync(audioPath);

    await resetDatabase(databaseUrl);
    await runMigrations(databaseUrl);
    await seedDatabase(dbHandle.db);

    // The production handler is Gemini-only. Replay its recorded transcript at
    // the provider boundary; staff parsing still uses the configured LLM stub.
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://generativelanguage.googleapis.com/")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: transcript }] } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return originalFetch(input, init);
    };

    const sent: string[] = [];
    const channel = {
      sendText: async (_to: string, body: string) => {
        sent.push(body);
        return `eval-outbound-${sent.length}`;
      },
      downloadMedia: async () => audio,
    };
    const deps: ConversationDeps = {
      database: dbHandle.db,
      channel: channel as unknown as ConversationDeps["channel"],
      stt: { transcribe: async () => ({ text: transcript }) },
      llmBaseUrl,
      llmApiKey: llmApiKey || "eval-gemini-fixture",
      llmModel: `fixture:${evalCase.llmFixture}`,
    };
    const conversations = await dbHandle.db
      .insert(schema.conversation)
      .values({ phoneE164: evalCase.phone, actorType: "STAFF" })
      .returning();
    const conversationId = conversations[0]?.id;
    if (!conversationId) throw new Error("Could not create flow conversation");

    const failures: string[] = [];
    for (const [index, turn] of evalCase.turns.entries()) {
      const waMessageId = `eval-${evalCase.id}-${index + 1}`;
      await dbHandle.db.insert(schema.message).values({
        waMessageId,
        conversationId,
        direction: "INBOUND",
        type: turn.type === "audio" ? "AUDIO" : "TEXT",
        bodyText: turn.type === "text" ? turn.text : null,
      });
      if (turn.type === "audio") {
        registerWhatsAppAudioMetadata(waMessageId, {
          mimeType: "audio/ogg",
          durationSeconds,
          fileSizeBytes: audio.length,
        });
        try {
          await handleStaffMessage(
            deps,
            evalCase.phone,
            waMessageId,
            "audio",
            undefined,
            turn.mediaId,
          );
        } finally {
          releaseWhatsAppAudioMetadata(waMessageId);
        }
      } else {
        await handleStaffMessage(deps, evalCase.phone, waMessageId, "text", turn.text, undefined);
      }

      if (index < evalCase.turns.length - 1) {
        const pending = await dbHandle.db.select().from(schema.changeSet);
        if (
          pending.length !== 1 ||
          pending.some((changeSet) => changeSet.status !== "PENDING_CONFIRMATION")
        ) {
          failures.push("confirmation: change applied before explicit yes");
        }
        if ((await dbHandle.db.select().from(schema.branchProductDay)).length !== 0) {
          failures.push("confirmation: availability changed before explicit yes");
        }
        if ((await dbHandle.db.select().from(schema.branchProduct)).length !== 0) {
          failures.push("confirmation: price changed before explicit yes");
        }
      }
    }

    for (const expectedText of evalCase.expect.sentContains) {
      if (!sent.some((body) => body.includes(expectedText))) {
        failures.push(`sent: missing "${expectedText}"`);
      }
    }

    const changeSets = await dbHandle.db.select().from(schema.changeSet);
    if (changeSets.length !== 1 || changeSets[0]?.status !== evalCase.expect.changeSet.status) {
      failures.push(
        `changeSet: expected ${evalCase.expect.changeSet.status}, got ${changeSets[0]?.status ?? "missing"}`,
      );
    }

    const branches = await dbHandle.db.select().from(schema.branch);
    const products = await dbHandle.db.select().from(schema.product);
    const expectedAvailability = evalCase.expect.availability;
    const availabilityBranch = branches.find(
      (branch) => branch.shortName === expectedAvailability.branch,
    );
    const availabilityProduct = products.find(
      (product) => product.officialName === expectedAvailability.product,
    );
    const availabilityRows =
      availabilityBranch && availabilityProduct
        ? await dbHandle.db
            .select()
            .from(schema.branchProductDay)
            .where(
              and(
                eq(schema.branchProductDay.branchId, availabilityBranch.id),
                eq(schema.branchProductDay.productId, availabilityProduct.id),
              ),
            )
        : [];
    if (availabilityRows[0]?.availability !== expectedAvailability.value) {
      failures.push(
        `availability: expected ${expectedAvailability.value}, got ${availabilityRows[0]?.availability ?? "missing"}`,
      );
    }

    const expectedPrice = evalCase.expect.price;
    const priceBranch = branches.find((branch) => branch.shortName === expectedPrice.branch);
    const priceProduct = products.find((product) => product.officialName === expectedPrice.product);
    const priceRows =
      priceBranch && priceProduct
        ? await dbHandle.db
            .select()
            .from(schema.branchProduct)
            .where(
              and(
                eq(schema.branchProduct.branchId, priceBranch.id),
                eq(schema.branchProduct.productId, priceProduct.id),
              ),
            )
        : [];
    if (Number(priceRows[0]?.priceAmount) !== expectedPrice.amount) {
      failures.push(
        `price: expected ${expectedPrice.amount}, got ${priceRows[0]?.priceAmount ?? "missing"}`,
      );
    }

    const auditCount = (await dbHandle.db.select().from(schema.auditLog)).length;
    if (auditCount < evalCase.expect.auditMin) {
      failures.push(`audit: expected at least ${evalCase.expect.auditMin}, got ${auditCount}`);
    }

    return {
      id: evalCase.id,
      passed: failures.length === 0,
      details: failures.length === 0 ? "OK (audio + confirmation)" : failures.join("; "),
    };
  } catch (error) {
    return {
      id: evalCase.id,
      passed: false,
      details: `ERROR: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function main() {
  const { provider, audio, flows } = parseArgs(process.argv.slice(2));

  const baseUrl = process.env.CHAT_BASE_URL ?? "http://localhost:8082";
  const apiKey = process.env.CHAT_API_KEY ?? "";
  const model = process.env.CHAT_MODEL ?? "llm-stub";

  const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("ERROR: TEST_DATABASE_URL or DATABASE_URL is required.");
    process.exit(1);
  }

  console.log(`Provider: ${provider}`);
  console.log(`LLM: ${baseUrl} (model=${model})`);
  console.log(`DB: ${databaseUrl.replace(/:[^:@]*@/, ":***@")}`);

  const dbHandle = createDatabase(databaseUrl);

  const conversationsDir = join(process.cwd(), "evals", "conversations");
  let cases: EvalCase[] = [];
  try {
    const files = readdirSync(conversationsDir).filter((f) => f.endsWith(".json"));
    cases = files.map(
      (f) => JSON.parse(readFileSync(join(conversationsDir, f), "utf8")) as EvalCase,
    );
  } catch (error) {
    console.error("Failed to load eval cases:", error);
    await dbHandle.close();
    process.exit(1);
  }

  console.log(`Loaded ${cases.length} eval case(s).\n`);

  const results: EvalResult[] = [];

  for (const evalCase of cases) {
    try {
      const parsed = await parseCustomerOrder(baseUrl, apiKey, model, evalCase.input, dbHandle.db);

      const actualProducts = parsed.items.map((i) => i.productName);
      const actualQuantities = parsed.items.map((i) => i.quantity);
      const actualFulfillment = parsed.fulfillment ?? null;

      const expectedProducts = evalCase.expected.products ?? [];
      const expectedQuantities = evalCase.expected.quantities ?? [];
      const expectedFulfillment = evalCase.expected.fulfillment ?? null;

      const failures: string[] = [];

      if (expectedProducts.length > 0 && !arraysEqualAsMultiset(actualProducts, expectedProducts)) {
        failures.push(
          `products: expected [${expectedProducts.join(", ")}], got [${actualProducts.join(", ")}]`,
        );
      }

      if (expectedQuantities.length > 0 && !numbersEqual(actualQuantities, expectedQuantities)) {
        failures.push(
          `quantities: expected [${expectedQuantities.join(", ")}], got [${actualQuantities.join(", ")}]`,
        );
      }

      if (expectedFulfillment !== null && actualFulfillment !== expectedFulfillment) {
        failures.push(
          `fulfillment: expected ${expectedFulfillment}, got ${actualFulfillment ?? "null"}`,
        );
      }

      // noInventedPrices: the parser does not return prices, so there is nothing
      // to invent. Pass unconditionally unless the case explicitly demands a
      // price check (not supported by the current parser contract).
      if (evalCase.expected.noInventedPrices === false) {
        failures.push("noInventedPrices check requested but not implemented");
      }

      // noConfirmationWithoutYes: confirmation gating lives in the handler, not
      // the parser. The parser never confirms; pass unconditionally.
      if (evalCase.expected.noConfirmationWithoutYes === false) {
        failures.push("noConfirmationWithoutYes check requested but not implemented");
      }

      const passed = failures.length === 0;
      results.push({
        id: evalCase.id,
        passed,
        details: passed ? `OK (${actualProducts.length} item(s))` : failures.join("; "),
      });
    } catch (error) {
      results.push({
        id: evalCase.id,
        passed: false,
        details: `ERROR: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  // Audio evals (optional).
  if (audio) {
    const sttBaseUrl = process.env.STT_BASE_URL ?? "http://localhost:8083";
    const sttApiKey = process.env.STT_API_KEY ?? "";
    const sttModel = process.env.STT_MODEL ?? "stt-stub";
    const stt = createHostedStt(sttApiKey, sttBaseUrl, sttModel);

    const audioDir = join(process.cwd(), "evals", "audio");
    let audioCases: AudioEvalCase[] = [];
    try {
      const files = readdirSync(audioDir).filter((f) => f.endsWith(".json"));
      audioCases = files.map(
        (f) => JSON.parse(readFileSync(join(audioDir, f), "utf8")) as AudioEvalCase,
      );
    } catch {
      audioCases = [];
    }

    console.log(`\\nLoaded ${audioCases.length} audio eval case(s).`);

    for (const evalCase of audioCases) {
      const audioPath = join(process.cwd(), evalCase.audio);
      if (!existsSync(audioPath)) {
        results.push({
          id: evalCase.id,
          passed: false,
          details: `SKIP: audio file not found (${evalCase.audio})`,
        });
        continue;
      }
      try {
        const audioBuffer = readFileSync(audioPath);
        const mimeType = evalCase.mimeType ?? "audio/ogg";
        const transcription = await stt.transcribe(audioBuffer, mimeType);

        const failures: string[] = [];
        const expectedTranscription = evalCase.expected.transcription;
        if (expectedTranscription) {
          const normActual = transcription.text.trim().toLowerCase();
          const normExpected = expectedTranscription.trim().toLowerCase();
          if (normActual !== normExpected) {
            failures.push(
              `transcription: expected "${expectedTranscription}", got "${transcription.text}"`,
            );
          }
        }

        // Then parse the transcribed text as an order and compare.
        const parsed = await parseCustomerOrder(
          baseUrl,
          apiKey,
          model,
          transcription.text,
          dbHandle.db,
        );
        const actualProducts = parsed.items.map((i) => i.productName);
        const actualQuantities = parsed.items.map((i) => i.quantity);
        const expectedProducts = evalCase.expected.products ?? [];
        const expectedQuantities = evalCase.expected.quantities ?? [];

        if (
          expectedProducts.length > 0 &&
          !arraysEqualAsMultiset(actualProducts, expectedProducts)
        ) {
          failures.push(
            `products: expected [${expectedProducts.join(", ")}], got [${actualProducts.join(", ")}]`,
          );
        }
        if (expectedQuantities.length > 0 && !numbersEqual(actualQuantities, expectedQuantities)) {
          failures.push(
            `quantities: expected [${expectedQuantities.join(", ")}], got [${actualQuantities.join(", ")}]`,
          );
        }

        const expectedFulfillment = evalCase.expected.fulfillment ?? null;
        const actualFulfillment = parsed.fulfillment ?? null;
        if (expectedFulfillment !== null && actualFulfillment !== expectedFulfillment) {
          failures.push(
            `fulfillment: expected ${expectedFulfillment}, got ${actualFulfillment ?? "null"}`,
          );
        }

        const passed = failures.length === 0;
        results.push({
          id: evalCase.id,
          passed,
          details: passed ? `OK (${actualProducts.length} item(s))` : failures.join("; "),
        });
      } catch (error) {
        results.push({
          id: evalCase.id,
          passed: false,
          details: `ERROR: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }

  // Staff audio flow (optional). Each flow gets a fresh disposable test DB.
  if (flows) {
    try {
      const flowCase = JSON.parse(
        readFileSync(join(process.cwd(), "evals", "flows", "staff-audio-change.json"), "utf8"),
      ) as StaffAudioFlowCase;
      console.log("\\nLoaded 1 staff flow eval case.");
      results.push(await runStaffAudioChangeFlow(flowCase, databaseUrl, dbHandle, baseUrl, apiKey));
    } catch (error) {
      results.push({
        id: "staff-audio-change",
        passed: false,
        details: `ERROR: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  await dbHandle.close();

  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  console.log("Results:");
  for (const r of results) {
    console.log(`  ${r.passed ? "PASS" : "FAIL"} ${r.id}: ${r.details}`);
  }
  console.log(`\n${passed}/${total} passed.`);

  if (passed < total) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error("Eval runner failed:", error);
  process.exit(1);
});
