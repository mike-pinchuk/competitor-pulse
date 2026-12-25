import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { buildApp } from "../src/api/app.ts";
import { loadConfig } from "../src/config.ts";
import { connect } from "../src/db/client.ts";
import { competitors } from "../src/db/schema.ts";
import { claimNext } from "../src/polling/poll-store.ts";
import { pollCompetitor, runPoller } from "../src/polling/poller.ts";
import { RateLimiter } from "../src/polling/rate-limiter.ts";
import { deleteOldPolls } from "../src/polling/retention.ts";
import { reserveLlmCall } from "../src/summaries/daily-cap.ts";
import { summarizeNext } from "../src/summaries/summarizer.ts";

// A real Postgres, in a database of its own that is recreated for each run.
const adminUrl = loadConfig().DATABASE_URL;
const testUrl = new URL(adminUrl);
testUrl.pathname = "/pulse_test";
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
await admin.query("drop database if exists pulse_test with (force)");
await admin.query("create database pulse_test");
await admin.end();

const { db, pool } = connect(testUrl.href);
const app = buildApp(db);

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const json = (status: number, body: unknown, headers = {}): Handler => (_req, res) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const completion = (content: string, finish_reason = "stop") =>
  json(200, { choices: [{ message: { content }, finish_reason }] });

let source: Handler;
let llm: Handler;
let llmCalls = 0;
const sourceServer = createServer((req, res) => source(req, res));
const llmServer = createServer((req, res) => {
  llmCalls += 1;
  llm(req, res);
});

let config = loadConfig({});

before(async () => {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
  for (const server of [sourceServer, llmServer]) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  }
});

after(async () => {
  sourceServer.closeAllConnections();
  llmServer.closeAllConnections();
  sourceServer.close();
  llmServer.close();
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`truncate changes, polls, listing_versions, competitors, llm_usage restart identity`,
  );
  llmCalls = 0;
  llm = completion("Price dropped from $39/mo to $29/mo.");
  const url = (server: typeof sourceServer) =>
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config = loadConfig({
    LISTING_SOURCE_URL: url(sourceServer),
    LLM_BASE_URL: `${url(llmServer)}/v1`,
    SOURCE_TIMEOUT_MS: "300",
    LLM_TIMEOUT_MS: "300",
    LLM_RETRY_DELAY_MS: "0",
  });
});

const listing = (price: string) =>
  json(200, { title: "Acme CRM", tagline: "Simple", price, description: "Track leads." });

const add = (id: string) => app.inject({ method: "POST", url: "/api/competitors", payload: { id } });
const list = async () => (await app.inject("/api/competitors")).json();
const snapshots = async (query = "") =>
  (await app.inject(`/api/competitors/acme/snapshots${query}`)).json();

async function poll(handler: Handler, limiter = new RateLimiter(5)): Promise<void> {
  source = handler;
  await db.update(competitors).set({ nextPollAt: new Date(0) });
  const claimed = await claimNext(db, config);
  assert.ok(claimed);
  await pollCompetitor(db, config, limiter, claimed);
}

test("API: add, list, add twice, reject a bad id, remove", async () => {
  assert.equal((await add("acme")).statusCode, 201);
  assert.equal((await add(" acme ")).statusCode, 200);
  for (const bad of ["", "..", "a/b", "a b"]) assert.equal((await add(bad)).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/competitors" })).statusCode, 400);

  const [competitor] = await list();
  assert.equal(competitor.id, "acme");
  assert.equal(competitor.status, "pending");

  const remove = () => app.inject({ method: "DELETE", url: "/api/competitors/acme" });
  assert.equal((await remove()).statusCode, 204);
  assert.equal((await remove()).statusCode, 404);
  assert.deepEqual(await list(), []);
  assert.equal((await app.inject("/api/competitors/acme/snapshots")).statusCode, 404);
});

test("history is newest first and continues after remove and add", async () => {
  await add("acme");
  await poll(listing("$39/mo"));
  await app.inject({ method: "DELETE", url: "/api/competitors/acme" });
  assert.equal((await add("acme")).statusCode, 201);
  await poll(listing("USD 39 per month"));
  await poll(listing("$29/mo"));

  const [newest, middle, oldest] = await snapshots();
  assert.equal(newest.price, "$29/mo");
  assert.equal(newest.changed, true);
  assert.equal(newest.summary, null);
  assert.equal(newest.summaryStatus, "pending");
  assert.equal(middle.changed, false);
  assert.match(oldest.summaryNote, /First snapshot/);

  assert.equal((await snapshots("?limit=1")).length, 1);
  assert.equal((await snapshots(`?before=${newest.pollId}`)).length, 2);
  assert.equal((await snapshots("?changedOnly=true")).length, 1);

  const [competitor] = await list();
  assert.equal(competitor.changesLast24h, 1);
  assert.equal(competitor.lastChangeAt, newest.fetchedAt);
});

test("failed and slow polls are stored and do not disturb the comparison", async () => {
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(json(503, { error: "x" }));
  await poll((_req, res) => void res.writeHead(200).end("<html>oops</html>"));
  await poll(() => {}); // never answers
  await poll(listing("$29/mo"));

  const all = await snapshots();
  assert.deepEqual(
    all.map((s: { outcome: string }) => s.outcome),
    ["ok", "failed", "failed", "failed", "ok"],
  );
  assert.match(all[1].summaryNote, /did not answer/);
  assert.match(all[3].summaryNote, /HTTP 503/);
  assert.deepEqual(all[0].changes, [{ field: "price", from: "$39/mo", to: "$29/mo" }]);
});

test("a 429 pauses polling, is not stored, and puts the competitor first in the queue", async () => {
  await add("acme");
  const limiter = new RateLimiter(5);
  await poll(json(429, {}, { "retry-after": "3" }), limiter);
  assert.ok(limiter.msUntilNext() > 2500);
  assert.deepEqual(await snapshots(), []);
  assert.equal((await claimNext(db, config))?.slug, "acme");
});

test("an unknown id is accepted and explained; delisting and relisting need no LLM", async () => {
  await add("acme");
  await poll(json(404, {}));
  assert.equal((await list())[0].status, "not_found");
  await poll(listing("$39/mo"));
  await poll(json(404, {}));
  await poll(json(404, {}));
  await poll(listing("$39/mo"));
  assert.equal(await summarizeNext(db, config), false);

  const summaries = (await snapshots("?changedOnly=true")).map((s: { summary: string }) => s.summary);
  assert.equal(summaries.length, 2);
  assert.match(summaries[0], /Listed again/);
  assert.match(summaries[1], /No longer listed/);
});

test("the queue is most overdue first, and a claimed competitor is hidden", async () => {
  await add("first");
  await add("second");
  await db.execute(sql`update competitors set next_poll_at = now() - interval '1 minute'`);
  await db.execute(sql`update competitors set next_poll_at = now() - interval '2 minutes' where slug = 'second'`);
  assert.equal((await claimNext(db, config))?.slug, "second");
  assert.equal((await claimNext(db, config))?.slug, "first");
  assert.equal(await claimNext(db, config), null);
});

test("a summary is stored, and the same change later reuses it", async () => {
  await add("acme");
  for (const price of ["$39/mo", "$29/mo", "$39/mo", "$29/mo", "$39/mo"]) {
    await poll(listing(price));
    await summarizeNext(db, config);
  }
  assert.equal(llmCalls, 2);
  const changed = await snapshots("?changedOnly=true");
  assert.equal(changed.length, 4);
  for (const snapshot of changed) {
    assert.equal(snapshot.summaryStatus, "ready");
    assert.equal(snapshot.summaryNote, null);
  }
});

test("LLM failures are retried, then explained, and never touch the poll", async () => {
  const failures: [Handler, RegExp][] = [
    [json(500, {}), /HTTP 500/],
    [completion("  "), /unusable/],
    [completion("Price dro", "length"), /unusable/],
    [completion("x".repeat(501)), /unusable/],
    [(_req, res) => void res.writeHead(200).end("not json"), /unusable/],
    [() => {}, /too slow/],
  ];
  await add("acme");
  await poll(listing("$1000/mo"));
  for (const [index, [handler, reason]] of failures.entries()) {
    llm = handler;
    await poll(listing(`$${index + 1}/mo`));
    await summarizeNext(db, config);
    assert.equal((await snapshots())[0].summaryStatus, "pending");
    assert.match((await snapshots())[0].summaryNote, reason);
    await summarizeNext(db, config);
    await summarizeNext(db, config);
    const [snapshot] = await snapshots();
    assert.equal(snapshot.summaryStatus, "failed");
    assert.match(snapshot.summaryNote, reason);
    assert.equal(snapshot.price, `$${index + 1}/mo`);
    assert.equal(snapshot.changes.length, 1);
  }
  assert.equal(llmCalls, failures.length * config.LLM_MAX_ATTEMPTS);
});

test("the daily cap is hard, also under concurrency, and resets the next day", async () => {
  const today = new Date("2026-01-01T23:59:00Z");
  const results = await Promise.all(
    Array.from({ length: 30 }, () => reserveLlmCall(db, 10, today)),
  );
  assert.equal(results.filter(Boolean).length, 10);
  assert.equal(await reserveLlmCall(db, 10, new Date("2026-01-02T00:00:00Z")), true);
});

test("at the cap no LLM call is made and the user still sees what changed", async () => {
  config = { ...config, LLM_DAILY_CAP: 0 };
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(listing("$29/mo"));
  await summarizeNext(db, config);
  const [snapshot] = await snapshots();
  assert.equal(llmCalls, 0);
  assert.equal(snapshot.summaryStatus, "cap_reached");
  assert.match(snapshot.summaryNote, /daily limit/);
  assert.equal(snapshot.changes.length, 1);
});

test("retention deletes only polls older than the limit", async () => {
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(listing("$29/mo"));
  await db.execute(sql`update polls set fetched_at = now() - interval '91 days' where id = 1`);
  await db.execute(sql`update polls set fetched_at = now() - interval '89 days' where id = 2`);
  assert.equal(await deleteOldPolls(db, config), 1);
  assert.equal((await snapshots()).length, 1);
});

// --- Boundary values: just below, on and just above each limit ---

test("boundary: competitor id length", async () => {
  assert.equal((await add("a")).statusCode, 201);
  assert.equal((await add("a".repeat(100))).statusCode, 201);
  assert.equal((await add("a".repeat(101))).statusCode, 400);
});

test("boundary: timeline limit and cursor", async () => {
  await add("acme");
  const status = async (query: string) =>
    (await app.inject(`/api/competitors/acme/snapshots${query}`)).statusCode;
  for (const ok of ["?limit=1", "?limit=500", "?before=1"]) assert.equal(await status(ok), 200, ok);
  for (const bad of ["?limit=0", "?limit=501", "?limit=1.5", "?limit=x", "?before=0"]) {
    assert.equal(await status(bad), 400, bad);
  }
});

test("boundary: a change counts for exactly the last 24 hours", async () => {
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(listing("$29/mo"));
  const changesWhenAged = async (age: string) => {
    await db.execute(sql`update changes set detected_at = now() - ${age}::interval`);
    return (await list())[0].changesLast24h;
  };
  assert.equal(await changesWhenAged("23 hours 59 minutes 55 seconds"), 1);
  assert.equal(await changesWhenAged("24 hours"), 0);
});

test("boundary: a competitor is due exactly at its poll time", async () => {
  await add("acme");
  const due = new Date("2026-01-01T00:00:00.000Z");
  await db.update(competitors).set({ nextPollAt: due });
  assert.equal(await claimNext(db, config, new Date(due.getTime() - 1)), null);
  assert.equal((await claimNext(db, config, due))?.slug, "acme");
});

test("boundary: the next poll is one interval later, or four for an unknown id", async () => {
  await add("acme");
  const secondsUntilNext = async () => {
    const [row] = await db.select().from(competitors);
    return Math.round((row!.nextPollAt.getTime() - Date.now()) / 1000);
  };
  await poll(json(404, {}));
  assert.equal(await secondsUntilNext(), 4 * config.POLL_INTERVAL_SECONDS);
  await poll(listing("$39/mo"));
  assert.equal(await secondsUntilNext(), config.POLL_INTERVAL_SECONDS);
  await poll(json(404, {})); // known, but delisted: normal interval
  assert.equal(await secondsUntilNext(), config.POLL_INTERVAL_SECONDS);
});

test("boundary: a poll is deleted only when it is older than the retention period", async () => {
  await add("acme");
  await poll(listing("$39/mo"));
  const now = new Date("2026-06-01T00:00:00.000Z");
  const cutoff = now.getTime() - config.RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const setAge = (time: number) =>
    db.execute(sql`update polls set fetched_at = ${new Date(time).toISOString()}`);
  await setAge(cutoff);
  assert.equal(await deleteOldPolls(db, config, now), 0);
  await setAge(cutoff - 1);
  assert.equal(await deleteOldPolls(db, config, now), 1);
});

test("boundary: a summary of 500 characters is accepted, 501 is not", async () => {
  await add("acme");
  await poll(listing("$39/mo"));
  llm = completion("x".repeat(500));
  await poll(listing("$29/mo"));
  await summarizeNext(db, config);
  assert.equal((await snapshots())[0].summaryStatus, "ready");
  llm = completion("x".repeat(501));
  await poll(listing("$19/mo"));
  await summarizeNext(db, config);
  assert.equal((await snapshots())[0].summaryStatus, "pending");
});

test("boundary: retries count towards the cap, and the call at the cap is the last one", async () => {
  config = { ...config, LLM_DAILY_CAP: 2 };
  llm = json(500, {});
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(listing("$29/mo"));
  await summarizeNext(db, config);
  await summarizeNext(db, config);
  assert.equal((await snapshots())[0].summaryStatus, "pending");
  await summarizeNext(db, config);
  assert.equal((await snapshots())[0].summaryStatus, "cap_reached");
  assert.equal(llmCalls, 2);
});

test("boundary: a retry waits for its delay", async () => {
  config = { ...config, LLM_RETRY_DELAY_MS: 60_000 };
  llm = json(500, {});
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(listing("$29/mo"));
  assert.equal(await summarizeNext(db, config), true);
  assert.equal(await summarizeNext(db, config), false);
  assert.equal(llmCalls, 1);
});

// --- Cases that the tests above do not reach ---

test("a competitor removed during its poll gets no history row", async () => {
  await add("acme");
  await poll(async (req, res) => {
    await app.inject({ method: "DELETE", url: "/api/competitors/acme" });
    listing("$39/mo")(req, res);
  });
  await add("acme");
  assert.deepEqual(await snapshots(), []);
});

test("an unreachable source or LLM is explained", async () => {
  const nowhere = "http://127.0.0.1:1";
  await add("acme");
  await poll(listing("$39/mo"));
  await poll(listing("$29/mo"));
  await summarizeNext(db, { ...config, LLM_BASE_URL: nowhere });
  assert.match((await snapshots())[0].summaryNote, /unreachable/);
  config = { ...config, LISTING_SOURCE_URL: nowhere };
  await poll(listing("$29/mo"));
  assert.match((await snapshots())[0].summaryNote, /Could not connect/);
});

test("a database error gives a 500 without internal details", async () => {
  const broken = connect("postgres://nobody:secret@127.0.0.1:1/none");
  const brokenApp = buildApp(broken.db);
  const response = await brokenApp.inject("/api/competitors");
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: "Internal error" });
  await brokenApp.close();
  await broken.pool.end();
  assert.deepEqual((await app.inject("/api/health")).json(), { ok: true });
});

test("the polling loop polls everybody and never exceeds the in-flight limit", async () => {
  config = { ...config, SOURCE_MAX_IN_FLIGHT: 2, SOURCE_REQUESTS_PER_SECOND: 1000 };
  for (let i = 0; i < 6; i += 1) await add(`c${i}`);
  let open = 0;
  let maxOpen = 0;
  source = (req, res) => {
    open += 1;
    maxOpen = Math.max(maxOpen, open);
    setTimeout(() => {
      open -= 1;
      listing("$39/mo")(req, res);
    }, 60);
  };
  const stop = new AbortController();
  const running = runPoller(db, config, stop.signal);
  const deadline = Date.now() + 5000;
  const allPolled = async () =>
    (await list()).every((c: { status: string }) => c.status === "ok");
  while (!(await allPolled()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  stop.abort();
  await running;
  assert.ok(await allPolled());
  assert.equal(maxOpen, 2);
});
