import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluatePoll, type PollResult } from "../src/listing/evaluate.ts";
import { normalizeListing, normalizePrice, normalizeText } from "../src/listing/normalize.ts";
import { RateLimiter } from "../src/polling/rate-limiter.ts";
import { parseRetryAfter } from "../src/polling/source-client.ts";

const acme = {
  title: "Acme CRM",
  tagline: "Simple CRM",
  price: "$39/mo",
  description: "Track leads & deals.",
};
const received = (listing: typeof acme | Record<string, unknown>): PollResult & { kind: "listing" } => ({
  kind: "listing",
  listing: normalizeListing(listing),
});

test("text that differs only in formatting is the same", () => {
  for (const raw of [
    "Track leads & deals",
    "  Track leads & deals ",
    "Track  leads &  deals",
    "Track leads &amp; deals",
    "Track&nbsp;leads & deals\n",
    "Track leads &amp;amp; deals",
  ]) {
    assert.equal(normalizeText(raw), "Track leads & deals");
  }
});

test("all spellings of a price become one", () => {
  const cases: Record<string, string[]> = {
    "$39/mo": ["$39/mo", "$39 / month", "USD 39 per month", "$39.00/mo", " $39/mo\n"],
    "€8/seat/mo": ["€8/seat/mo", "€8 / seat / month", "EUR 8 per seat per month", "€8.00/seat/mo"],
    "£96/yr": ["£96/yr", "£96 / year", "GBP 96 per year", "£96.00/yr"],
    "CHF 1299/mo": ["CHF 1299/mo", "CHF 1,299 / month", "CHF 1299 per month", "CHF 1299.00/mo"],
    "$9.50/mo": ["$9.50/mo", "$9.5 / month", "USD 9.50 per month"],
    Free: ["Free", "$0/mo", "Free forever", "€0.00/mo"],
  };
  for (const [canonical, spellings] of Object.entries(cases)) {
    for (const raw of spellings) assert.equal(normalizePrice(raw), canonical, raw);
  }
});

test("prices that really differ stay different", () => {
  const prices = ["$39/mo", "$29/mo", "€39/mo", "$39/yr", "$39/seat/mo", "$39.50/mo", "Free"];
  assert.equal(new Set(prices.map(normalizePrice)).size, prices.length);
});

test("a price that we cannot parse is kept as text", () => {
  assert.equal(normalizePrice("Contact&nbsp;sales"), "Contact sales");
  assert.equal(normalizePrice("$39/mo billed annually"), "$39/mo billed annually");
  assert.equal(normalizePrice("Free for 14 days"), "Free for 14 days");
});

test("the first listing is a baseline, not a change", () => {
  const result = evaluatePoll({ listing: null, isListed: false }, received(acme));
  assert.equal(result.isBaseline, true);
  assert.equal(result.change, null);
});

test("unneeded fields and formatting are not a change", () => {
  const result = evaluatePoll(
    { listing: acme, isListed: true },
    received({ ...acme, price: "USD 39 per month", description: "Track leads &amp; deals.", viewerCount: 7 }),
  );
  assert.equal(result.outcome, "ok");
  assert.equal(result.change, null);
});

test("a changed field is reported with its old and new value", () => {
  const result = evaluatePoll({ listing: acme, isListed: true }, received({ ...acme, price: "$29/mo" }));
  assert.deepEqual(result.change, {
    kind: "updated",
    diff: [{ field: "price", from: "$39/mo", to: "$29/mo" }],
  });
});

test("a missing, empty or null field keeps its last value and does not hide other changes", () => {
  for (const damaged of [{ tagline: undefined }, { tagline: "" }, { tagline: null }]) {
    const result = evaluatePoll(
      { listing: acme, isListed: true },
      received({ ...acme, ...damaged, price: "$29/mo" }),
    );
    assert.equal(result.outcome, "incomplete");
    assert.deepEqual(result.missingFields, ["tagline"]);
    assert.equal(result.listing?.tagline, "Simple CRM");
    assert.deepEqual(result.change?.diff.map((d) => d.field), ["price"]);
  }
});

test("learning a field that the baseline did not have is not a change", () => {
  const result = evaluatePoll({ listing: { ...acme, price: null }, isListed: true }, received(acme));
  assert.equal(result.change, null);
  assert.equal(result.listing?.price, "$39/mo");
});

test("delisting is one change, however long it lasts; an unknown id is none", () => {
  const gone = { kind: "not_listed" } as const;
  assert.equal(evaluatePoll({ listing: acme, isListed: true }, gone).change?.kind, "delisted");
  assert.equal(evaluatePoll({ listing: acme, isListed: false }, gone).change, null);
  assert.equal(evaluatePoll({ listing: null, isListed: false }, gone).change, null);
});

test("coming back is compared with the last known listing", () => {
  const previous = { listing: acme, isListed: false };
  assert.deepEqual(evaluatePoll(previous, received(acme)).change, { kind: "relisted", diff: [] });
  const changed = evaluatePoll(previous, received({ ...acme, price: "$59/mo" })).change;
  assert.equal(changed?.kind, "relisted");
  assert.equal(changed?.diff.length, 1);
});

test("a failed poll is never a change", () => {
  const result = evaluatePoll({ listing: acme, isListed: true }, { kind: "failed", error: "x" });
  assert.equal(result.outcome, "failed");
  assert.equal(result.change, null);
});

test("Retry-After can be seconds, a date or garbage", () => {
  assert.equal(parseRetryAfter("7"), 7000);
  assert.equal(parseRetryAfter("Thu, 01 Jan 2026 00:00:10 GMT", Date.parse("2026-01-01T00:00:00Z")), 10_000);
  assert.equal(parseRetryAfter("soon"), 1000);
  assert.equal(parseRetryAfter(null), 1000);
});

test("the rate limiter keeps the configured rate, and a pause stops it", () => {
  const limiter = new RateLimiter(4);
  let now = 1_000_000;
  const start = now;
  for (let i = 0; i < 41; i += 1) {
    now += limiter.msUntilNext(now) + 20; // every start is 20 ms late
    limiter.recordStart(now);
  }
  assert.ok(Math.abs(now - start - 10_000) <= 250, `took ${now - start} ms`);

  limiter.pause(3000, now);
  assert.equal(limiter.msUntilNext(now), 3000);
});

// --- Boundary values: just below, on and just above each limit ---

test("boundary: price amounts around zero, cents and thousands", () => {
  const cases: [string, string][] = [
    ["$0/mo", "Free"],
    ["$0.00/mo", "Free"],
    ["$0.01/mo", "$0.01/mo"],
    ["$0.99/mo", "$0.99/mo"],
    ["$1/mo", "$1/mo"],
    ["$999/mo", "$999/mo"],
    ["$1,000/mo", "$1000/mo"],
    ["$1,000,000/mo", "$1000000/mo"],
    ["$1,00/mo", "$1,00/mo"], // not a valid thousands separator: kept as text
  ];
  for (const [raw, expected] of cases) assert.equal(normalizePrice(raw), expected, raw);
});

test("boundary: one present field is a listing, whitespace only is a missing field", () => {
  const listing = normalizeListing({ title: "A", tagline: " \n&nbsp;", price: 0, description: 5 });
  assert.deepEqual(listing, { title: "A", tagline: null, price: "Free", description: "5" });
});

test("boundary: Retry-After never gives less than one second", () => {
  const cases: [string, number][] = [["-5", 1000], ["0", 1000], ["1", 1000], ["2", 2000], ["", 1000]];
  for (const [header, expected] of cases) assert.equal(parseRetryAfter(header), expected, header);
});

test("boundary: the rate limiter opens exactly at the planned time", () => {
  const limiter = new RateLimiter(5);
  limiter.pause(200, 1000);
  assert.equal(limiter.msUntilNext(1199), 1);
  assert.equal(limiter.msUntilNext(1200), 0);
  assert.equal(limiter.msUntilNext(1201), 0);
});
