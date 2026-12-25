import { LISTING_FIELDS, type Listing, type ListingField } from "./normalize.ts";

/** What one poll learned about a competitor. */
export type PollResult =
  | { kind: "listing"; listing: Listing }
  | { kind: "not_listed" }
  | { kind: "failed"; error: string };

export type FieldChange = { field: ListingField; from: string; to: string };

export type PreviousState = {
  /** Last known listing, also while delisted. `null` if we have never seen one. */
  listing: Listing | null;
  isListed: boolean;
};

export type Evaluation = {
  outcome: "ok" | "incomplete" | "not_listed" | "failed";
  listing: Listing | null;
  missingFields: ListingField[];
  isBaseline: boolean;
  error: string | null;
  change: { kind: "updated" | "delisted" | "relisted"; diff: FieldChange[] } | null;
};

/** Decides what one poll means compared with the previous state. Pure: no I/O and no clock. */
export function evaluatePoll(
  previous: PreviousState,
  result: PollResult,
): Evaluation {
  const nothing = { listing: null, missingFields: [], isBaseline: false, error: null, change: null };

  if (result.kind === "failed") {
    // A failure tells us nothing about the competitor, so it is never a change.
    return { ...nothing, outcome: "failed", error: result.error };
  }
  if (result.kind === "not_listed") {
    const change = previous.isListed ? { kind: "delisted" as const, diff: [] } : null;
    return { ...nothing, outcome: "not_listed", change };
  }

  const received = result.listing;
  const known = previous.listing;
  const missingFields = LISTING_FIELDS.filter((field) => received[field] === null);
  const outcome = missingFields.length > 0 ? "incomplete" : "ok";

  // A missing field means "unknown", not "removed": keep the last known value.
  const listing: Listing = {
    title: received.title ?? known?.title ?? null,
    tagline: received.tagline ?? known?.tagline ?? null,
    price: received.price ?? known?.price ?? null,
    description: received.description ?? known?.description ?? null,
  };
  if (known === null) {
    return { ...nothing, outcome, listing, missingFields, isBaseline: true };
  }

  const diff = LISTING_FIELDS.flatMap((field): FieldChange[] => {
    const from = known[field];
    const to = listing[field];
    // Learning a value that was unknown until now is not a change by the competitor.
    return from !== null && to !== null && from !== to ? [{ field, from, to }] : [];
  });
  const kind = previous.isListed ? "updated" : "relisted";
  const change = kind === "relisted" || diff.length > 0 ? { kind, diff } as const : null;
  return { ...nothing, outcome, listing, missingFields, change };
}
