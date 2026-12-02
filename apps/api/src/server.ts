import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/client.js";
import { createLogger } from "./logging.js";
import { createSessionStore } from "./routes/auth.js";

// registerSessionPlugin is called inside buildApp

/** WhatsApp credentials the API needs to talk to Meta at all. */
const WHATSAPP_CREDENTIALS = [
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
] as const;

function missingWhatsAppCredentials(config: Record<string, boolean>): string[] {
  return Object.entries(config)
    .filter(([, configured]) => !configured)
    .map(([name]) => name);
}

/**
 * Process entrypoint. Config is validated before anything else starts, and the
 * process closes the database pool on shutdown.
 */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const logger = createLogger({ level: config.logLevel });

  // A missing WhatsApp credential does not stop the API, but it does make the
  // webhook handshake answer 403 forever with nothing in the logs to explain
  // it. Say so loudly at startup instead.
  const missing = missingWhatsAppCredentials({
    WHATSAPP_APP_SECRET: config.whatsappAppSecret.length > 0,
    WHATSAPP_VERIFY_TOKEN: config.whatsappVerifyToken.length > 0,
    WHATSAPP_ACCESS_TOKEN: config.whatsappAccessToken.length > 0,
    WHATSAPP_PHONE_NUMBER_ID: config.whatsappPhoneNumberId.length > 0,
  });
  if (missing.length > 0) {
    logger.error(
      { missing, of: WHATSAPP_CREDENTIALS.length },
      "whatsapp credentials missing: the webhook handshake will reject every request and outbound messages will fail until these are set",
    );
  }

  const database = createDatabase(config.databaseUrl);
  const sessionStore = createSessionStore();

  const app = await buildApp({
    config,
    logger,
    readiness: { check: () => database.check() },
    database: database.db,
    sessionStore,
    isProduction: config.nodeEnv === "production",
  });

  // Session plugin is registered inside buildApp.

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    await app.close();
    await database.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ port: config.port, host: "0.0.0.0" });
  logger.info({ port: config.port, env: config.nodeEnv }, "api listening");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown startup error";
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
