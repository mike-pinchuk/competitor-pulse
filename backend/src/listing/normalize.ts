import { createHash } from "node:crypto";
import { decodeHTMLStrict } from "entities";

export const LISTING_FIELDS = ["title", "tagline", "price", "description"] as const;
export type ListingField = (typeof LISTING_FIELDS)[number];

/** A normalised listing. `null` means that we have never seen a value for the field. */
export type Listing = Record<ListingField, string | null>;

/** Removes differences that only come from formatting: HTML entities, whitespace, Unicode form. */
export function normalizeText(raw: string): string {
  let text = raw;
  // Decode until stable, so "&amp;lt;", "&lt;" and "<" all end up the same.
  for (let pass = 0; pass < 5; pass += 1) {
    const decoded = decodeHTMLStrict(text);
    if (decoded === text) break;
    text = decoded;
  }
  // \s also matches the non-breaking space.
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

const SYMBOL_TO_CODE: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };
const CODE_TO_SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };
const PERIOD_UNITS: Record<string, string> = {
  mo: "mo",
  month: "mo",
  yr: "yr",
  year: "yr",
  week: "week",
  day: "day",
  seat: "seat",
  user: "user",
};
const PRICE_PATTERN = /^(?:([$€£])|([a-z]{3}) ?)? ?(\d+|\d{1,3}(?:,\d{3})+)(\.\d+)?(?: ?(?:\/|per ).*)?$/i;

/**
 * Turns every spelling of the same price into one canonical string, for example
 * "USD 39 per month", "$39 / month" and "$39.00/mo" into "$39/mo".
 * A price that we cannot parse stays as text: a false change is better than a missed one.
 */
export function normalizePrice(raw: string): string {
  const text = normalizeText(raw);
  if (/^free(?: forever)?$/i.test(text)) return "Free";

  const match = PRICE_PATTERN.exec(text);
  if (!match) return text;
  const [, symbol, code, whole = "", fraction = ""] = match;

  const amount = Number(whole.replaceAll(",", "") + fraction);
  const suffix = text.slice(text.indexOf(whole + fraction) + whole.length + fraction.length);
  const units = suffix
    .toLowerCase()
    .replace(/\bper\b/g, "/")
    .split("/")
    .map((unit) => unit.trim())
    .filter((unit) => unit !== "")
    .map((unit) => PERIOD_UNITS[unit]);
  if (units.includes(undefined)) return text;

  // The source sends "$0/mo" for a free plan in any currency, so the currency means nothing here.
  if (amount === 0) return "Free";

  const currency = symbol ? SYMBOL_TO_CODE[symbol] : code?.toUpperCase();
  const prefix = currency ? (CODE_TO_SYMBOL[currency] ?? `${currency} `) : "";
  const value = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return prefix + [value, ...units].join("/");
}

/** Picks and normalises the four fields. Missing, empty and `null` all mean "not received". */
export function normalizeListing(body: Record<string, unknown>): Listing {
  const read = (field: ListingField): string | null => {
    const raw = body[field];
    if (typeof raw !== "string" && typeof raw !== "number") return null;
    const value = field === "price" ? normalizePrice(String(raw)) : normalizeText(String(raw));
    return value === "" ? null : value;
  };
  return {
    title: read("title"),
    tagline: read("tagline"),
    price: read("price"),
    description: read("description"),
  };
}

export function hashListing(listing: Listing): string {
  const values = LISTING_FIELDS.map((field) => listing[field]);
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}
