import type { PollResult } from "../listing/evaluate.ts";
import { LISTING_FIELDS, normalizeListing } from "../listing/normalize.ts";

/** A 429 says nothing about the competitor, so it is not a poll result. */
export type FetchResult = PollResult | { kind: "rate_limited"; retryAfterMs: number };

/** Makes exactly one HTTP request. It never throws: every problem is a result. */
export async function fetchListing(
  baseUrl: string,
  slug: string,
  timeoutMs: number,
): Promise<FetchResult> {
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/listings/${encodeURIComponent(slug)}`;
    // The signal also covers reading the body.
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return parseListing(await response.text());

    await response.body?.cancel();
    if (response.status === 404) return { kind: "not_listed" };
    if (response.status === 429) {
      return { kind: "rate_limited", retryAfterMs: parseRetryAfter(response.headers.get("retry-after")) };
    }
    return { kind: "failed", error: `The source answered with HTTP ${response.status}` };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return { kind: "failed", error: `The source did not answer within ${timeoutMs / 1000} s` };
    }
    return { kind: "failed", error: "Could not connect to the source" };
  }
}

function parseListing(text: string): PollResult {
  const invalid: PollResult = { kind: "failed", error: "The source sent an unreadable response" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid;
  }
  if (typeof body !== "object" || body === null) return invalid;
  const listing = normalizeListing(body as Record<string, unknown>);
  return LISTING_FIELDS.every((field) => listing[field] === null)
    ? invalid
    : { kind: "listing", listing };
}

/** Retry-After is either a number of seconds or an HTTP date. */
export function parseRetryAfter(header: string | null, now = Date.now()): number {
  const seconds = Number(header);
  const ms = header && Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header ?? "") - now;
  return Number.isFinite(ms) ? Math.max(1000, ms) : 1000;
}
