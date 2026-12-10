import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  createWhatsAppChannel,
  enableWhatsAppOutboundPersistence,
  type WhatsAppChannel,
} from "../channels/whatsapp.js";
import { loadConfig } from "../config.js";
import { createDatabase, type Database } from "../db/client.js";
import * as schema from "../db/schema.js";
import { recordDiagnostic } from "../diagnostics.js";

export const OWNER_STOCK_CHECK_ACTION = "OWNER_STOCK_CHECK_SENT";
export const OWNER_STOCK_CHECK_ERROR_ACTION = "OWNER_STOCK_CHECK_ERROR";
const OWNER_STOCK_CHECK_ENTITY = "owner_stock_check";
const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface OwnerStockBranch {
  readonly id: string;
  readonly fullName: string;
  readonly timezone: string;
}

export interface OwnerStockOwner {
  readonly id: string;
  readonly phoneE164: string;
}

export interface OwnerStockCheckAudit {
  readonly dedupeKey: string;
  readonly businessDate: string;
  readonly branchId: string;
  readonly ownerStaffId: string;
  readonly productCount: number;
  readonly delivery: "text" | "template";
}

export interface OwnerStockCheckFailureAudit {
  readonly dedupeKey: string;
  readonly businessDate: string;
  readonly branchId: string;
  readonly ownerStaffId: string;
  readonly productCount: number;
  readonly errorName: string;
}

/** Persistence seam kept separate so scheduling behavior has deterministic unit tests. */
export interface OwnerStockCheckStore {
  listBranches(): Promise<readonly OwnerStockBranch[]>;
  listMissingProducts(branchId: string, businessDate: string): Promise<readonly string[]>;
  listOwners(branchId: string): Promise<readonly OwnerStockOwner[]>;
  getLastInboundAt(ownerPhone: string): Promise<Date | null>;
  wasSent(dedupeKey: string): Promise<boolean>;
  recordSent(input: OwnerStockCheckAudit): Promise<void>;
  recordFailure(input: OwnerStockCheckFailureAudit): Promise<void>;
}

export interface OwnerStockCheckDeps {
  readonly store: OwnerStockCheckStore;
  readonly channel: Pick<WhatsAppChannel, "sendText" | "sendTemplate">;
  readonly templateName: string;
  readonly language?: string;
  readonly defaultTimezone?: string;
  readonly now?: Date;
}

export interface OwnerStockCheckResult {
  readonly branchesChecked: number;
  readonly sent: number;
  readonly duplicatesSkipped: number;
  readonly failed: number;
}

interface ZonedCalendarParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
}

function getZonedCalendarParts(now: Date, timezone: string): ZonedCalendarParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.get("year")),
    month: Number(values.get("month")),
    day: Number(values.get("day")),
    hour: Number(values.get("hour")),
  };
}

/** Returns yesterday's calendar date in the branch timezone, including across DST changes. */
export function previousBusinessDate(now: Date, timezone: string): string {
  const local = getZonedCalendarParts(now, timezone);
  const yesterday = new Date(Date.UTC(local.year, local.month - 1, local.day - 1));
  return yesterday.toISOString().slice(0, 10);
}

/** The hourly cron calls this; each branch is eligible throughout its local 09:00 hour. */
export function isOwnerStockCheckDue(now: Date, timezone: string): boolean {
  return getZonedCalendarParts(now, timezone).hour === 9;
}

/** A stable, non-PII audit identifier for (business_date, branch_id, owner_phone). */
export function ownerStockCheckDedupeKey(
  businessDate: string,
  branchId: string,
  ownerPhone: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([businessDate, branchId, ownerPhone]))
    .digest("hex");
}

export function buildOwnerStockCheckText(branchName: string, products: readonly string[]): string {
  const productList = products.map((product) => `- ${product}`).join("\n");
  return `Ayer faltaron estos productos en ${branchName}:\n${productList}\n\n¿Ya volvieron a estar disponibles? Respondé sí o no.`;
}

/** Parameters for the approved owner_stock_check template: {{1}} branch, {{2}} product list. */
export function buildOwnerStockCheckTemplateComponents(
  branchName: string,
  products: readonly string[],
): unknown[] {
  return [
    {
      type: "body",
      parameters: [
        { type: "text", text: branchName },
        { type: "text", text: products.join(", ") },
      ],
    },
  ];
}

export async function runOwnerStockCheck(
  deps: OwnerStockCheckDeps,
): Promise<OwnerStockCheckResult> {
  const now = deps.now ?? new Date();
  const defaultTimezone = deps.defaultTimezone ?? "America/Argentina/Buenos_Aires";
  const result = { branchesChecked: 0, sent: 0, duplicatesSkipped: 0, failed: 0 };

  for (const branch of await deps.store.listBranches()) {
    const timezone = branch.timezone || defaultTimezone;
    if (!isOwnerStockCheckDue(now, timezone)) continue;
    result.branchesChecked += 1;
    const businessDate = previousBusinessDate(now, timezone);
    const products = [
      ...new Set(await deps.store.listMissingProducts(branch.id, businessDate)),
    ].sort((left, right) => left.localeCompare(right, "es"));
    if (products.length === 0) continue;

    for (const owner of await deps.store.listOwners(branch.id)) {
      const dedupeKey = ownerStockCheckDedupeKey(businessDate, branch.id, owner.phoneE164);
      try {
        if (await deps.store.wasSent(dedupeKey)) {
          result.duplicatesSkipped += 1;
          continue;
        }

        const lastInboundAt = await deps.store.getLastInboundAt(owner.phoneE164);
        const insideWindow =
          lastInboundAt !== null && now.getTime() - lastInboundAt.getTime() < WHATSAPP_WINDOW_MS;
        const delivery = insideWindow ? "text" : "template";
        if (insideWindow) {
          await deps.channel.sendText(
            owner.phoneE164,
            buildOwnerStockCheckText(branch.fullName, products),
          );
        } else {
          await deps.channel.sendTemplate(
            owner.phoneE164,
            deps.templateName,
            deps.language ?? "es_AR",
            buildOwnerStockCheckTemplateComponents(branch.fullName, products),
          );
        }
        await deps.store.recordSent({
          dedupeKey,
          businessDate,
          branchId: branch.id,
          ownerStaffId: owner.id,
          productCount: products.length,
          delivery,
        });
        result.sent += 1;
      } catch (error) {
        result.failed += 1;
        try {
          await deps.store.recordFailure({
            dedupeKey,
            businessDate,
            branchId: branch.id,
            ownerStaffId: owner.id,
            productCount: products.length,
            errorName: error instanceof Error ? error.name : "UnknownError",
          });
        } catch {
          // A diagnostic outage must not prevent the remaining owners from being processed.
        }
      }
    }
  }

  return result;
}

/** DB adapter. Send records reuse audit diagnostics and contain no phone or product values. */
export function createOwnerStockCheckStore(database: Database): OwnerStockCheckStore {
  return {
    async listBranches() {
      return database
        .select({
          id: schema.branch.id,
          fullName: schema.branch.fullName,
          timezone: schema.branch.timezone,
        })
        .from(schema.branch)
        .where(eq(schema.branch.active, true))
        .orderBy(asc(schema.branch.id));
    },

    async listMissingProducts(branchId, businessDate) {
      const rows = await database
        .select({ officialName: schema.product.officialName })
        .from(schema.branchProductDay)
        .innerJoin(schema.product, eq(schema.product.id, schema.branchProductDay.productId))
        .where(
          and(
            eq(schema.branchProductDay.branchId, branchId),
            eq(schema.branchProductDay.businessDate, businessDate),
            inArray(schema.branchProductDay.availability, ["UNAVAILABLE", "PENDING_CHECK"]),
            eq(schema.product.active, true),
          ),
        )
        .orderBy(asc(schema.product.officialName));
      return rows.map((row) => row.officialName);
    },

    async listOwners(branchId) {
      return database
        .select({ id: schema.staff.id, phoneE164: schema.staff.phoneE164 })
        .from(schema.staffBranch)
        .innerJoin(schema.staff, eq(schema.staff.id, schema.staffBranch.staffId))
        .where(
          and(
            eq(schema.staffBranch.branchId, branchId),
            eq(schema.staff.role, "OWNER"),
            eq(schema.staff.active, true),
          ),
        )
        .orderBy(asc(schema.staff.id));
    },

    async getLastInboundAt(ownerPhone) {
      const rows = await database
        .select({ lastInboundAt: schema.conversation.lastInboundAt })
        .from(schema.conversation)
        .where(eq(schema.conversation.phoneE164, ownerPhone))
        .limit(1);
      return rows[0]?.lastInboundAt ?? null;
    },

    async wasSent(dedupeKey) {
      const rows = await database
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, OWNER_STOCK_CHECK_ACTION),
            eq(schema.auditLog.entity, OWNER_STOCK_CHECK_ENTITY),
            eq(schema.auditLog.entityId, dedupeKey),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async recordSent(input) {
      await recordDiagnostic(database, {
        action: OWNER_STOCK_CHECK_ACTION,
        entity: OWNER_STOCK_CHECK_ENTITY,
        entityId: input.dedupeKey,
        details: {
          businessDate: input.businessDate,
          branchId: input.branchId,
          ownerStaffId: input.ownerStaffId,
          productCount: input.productCount,
          delivery: input.delivery,
        },
      });
    },

    async recordFailure(input) {
      await recordDiagnostic(database, {
        action: OWNER_STOCK_CHECK_ERROR_ACTION,
        entity: OWNER_STOCK_CHECK_ENTITY,
        entityId: input.dedupeKey,
        details: {
          businessDate: input.businessDate,
          branchId: input.branchId,
          ownerStaffId: input.ownerStaffId,
          productCount: input.productCount,
          errorName: input.errorName,
        },
      });
    },
  };
}

async function runCli(): Promise<void> {
  const config = loadConfig(process.env);
  if (!config.whatsappAccessToken || !config.whatsappPhoneNumberId) {
    throw new Error("WhatsApp outbound credentials are required");
  }
  const database = createDatabase(config.databaseUrl);
  try {
    const channel = createWhatsAppChannel({
      accessToken: config.whatsappAccessToken,
      phoneNumberId: config.whatsappPhoneNumberId,
      apiVersion: config.whatsappApiVersion,
      appSecret: config.whatsappAppSecret,
    });
    enableWhatsAppOutboundPersistence(channel, database.db);
    const result = await runOwnerStockCheck({
      store: createOwnerStockCheckStore(database.db),
      channel,
      now: new Date(),
      defaultTimezone: config.timezone,
      templateName: process.env.WHATSAPP_OWNER_STOCK_TEMPLATE ?? "owner_stock_check",
      language: process.env.WHATSAPP_TEMPLATE_LANGUAGE ?? "es_AR",
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.failed > 0) process.exitCode = 1;
  } finally {
    await database.close();
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(resolve(entrypoint)).href) {
  runCli().catch((error: unknown) => {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    process.stderr.write(`Owner stock check failed (${errorName})\n`);
    process.exitCode = 1;
  });
}
