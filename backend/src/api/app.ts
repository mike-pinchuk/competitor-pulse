import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.ts";
import { listCompetitors, listSnapshots, removeCompetitor, trackCompetitor } from "./queries.ts";

const newCompetitorSchema = z.object({
  // Safe in a URL path: no slashes, and no "." or "..".
  id: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
      "Use 1 to 100 letters, digits, dots, dashes or underscores, starting with a letter or digit",
    ),
});

const timelineQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  /** Cursor: the `pollId` of the last snapshot that you already have. */
  before: z.coerce.number().int().positive().optional(),
  changedOnly: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});

const NOT_TRACKED = { error: "Competitor is not tracked" };

export function buildApp(db: Db): FastifyInstance {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "warn" } });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: error.issues[0]?.message ?? "Invalid request" });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: (error as Error).message });
    request.log.error(error);
    return reply.code(500).send({ error: "Internal error" });
  });

  app.get("/api/health", async () => {
    await db.execute("select 1");
    return { ok: true };
  });

  app.get("/api/competitors", () => listCompetitors(db));

  // 201 for a new competitor, 200 if it is tracked already. The id is not checked against the
  // source: a 404 there can also mean "not listed at the moment".
  app.post("/api/competitors", async (request, reply) => {
    const { id } = newCompetitorSchema.parse(request.body);
    const isNew = await trackCompetitor(db, id);
    return reply.code(isNew ? 201 : 200).send({ id });
  });

  app.delete<{ Params: { id: string } }>("/api/competitors/:id", async (request, reply) => {
    const removed = await removeCompetitor(db, request.params.id);
    if (!removed) return reply.code(404).send(NOT_TRACKED);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>("/api/competitors/:id/snapshots", async (request, reply) => {
    const options = timelineQuerySchema.parse(request.query);
    const snapshots = await listSnapshots(db, request.params.id, options);
    return snapshots ?? reply.code(404).send(NOT_TRACKED);
  });

  return app;
}
