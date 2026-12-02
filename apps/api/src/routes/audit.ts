import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";

export function registerAuditRoutes(app: FastifyInstance, database: Database): void {
  const list = async (request: FastifyRequest, reply: FastifyReply) => {
    const query = request.query as { entity?: string; action?: string; limit?: string };
    const limit = Math.min(Number(query.limit) || 50, 200);
    const conditions = [
      query.entity ? eq(schema.auditLog.entity, query.entity) : undefined,
      query.action ? eq(schema.auditLog.action, query.action) : undefined,
    ].filter((condition) => condition !== undefined);

    const rows = await database
      .select()
      .from(schema.auditLog)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(schema.auditLog.createdAt))
      .limit(limit);
    return reply.code(200).send(rows);
  };

  app.get("/admin/audit-log", list);
  app.get("/admin/diagnostics", list);
}
