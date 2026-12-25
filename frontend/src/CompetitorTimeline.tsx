import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { listSnapshots, PAGE_SIZE, type Snapshot } from "./api.ts";

export function CompetitorTimeline({ id }: { id: string }) {
  const [changedOnly, setChangedOnly] = useState(false);
  const timeline = useInfiniteQuery({
    queryKey: ["snapshots", id, changedOnly],
    queryFn: ({ pageParam }) => listSnapshots(id, changedOnly, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (page) =>
      page.length === PAGE_SIZE ? (page.at(-1)?.pollId ?? null) : null,
  });
  const snapshots = timeline.data?.pages.flat() ?? [];

  return (
    <>
      <a className="button" href="#/">
        ← Back to competitors
      </a>
      <h2>{id}</h2>
      <label>
        <input
          type="checkbox"
          checked={changedOnly}
          onChange={(event) => setChangedOnly(event.target.checked)}
        />{" "}
        Show changes only
      </label>
      {timeline.error && <p role="alert">{timeline.error.message}</p>}
      {timeline.isPending && <p>Loading…</p>}
      {timeline.isSuccess && snapshots.length === 0 && (
        <p>{changedOnly ? "No changes yet." : "No checks yet. The first one is on its way."}</p>
      )}
      {snapshots.map((snapshot) => (
        <SnapshotCard key={snapshot.pollId} snapshot={snapshot} />
      ))}
      {timeline.hasNextPage && (
        <button disabled={timeline.isFetchingNextPage} onClick={() => timeline.fetchNextPage()}>
          Load older
        </button>
      )}
    </>
  );
}

function SnapshotCard({ snapshot }: { snapshot: Snapshot }) {
  const hasListing = snapshot.outcome === "ok" || snapshot.outcome === "incomplete";
  return (
    <article>
      <time dateTime={snapshot.fetchedAt}>{new Date(snapshot.fetchedAt).toLocaleString()}</time>
      {hasListing && (
        <>
          <div>
            <strong>{snapshot.title ?? "(no title)"}</strong> — {snapshot.tagline ?? "(no tagline)"}
          </div>
          <div>{snapshot.price ?? "(no price)"}</div>
          <div>{snapshot.description ?? "(no description)"}</div>
        </>
      )}
      {snapshot.missingFields.length > 0 && (
        <p className="note">
          Incomplete response: {snapshot.missingFields.join(", ")} missing. Showing the last known
          value.
        </p>
      )}
      {snapshot.summary && <p className="summary">{snapshot.summary}</p>}
      {snapshot.summaryNote && <p className="note">{snapshot.summaryNote}</p>}
      {snapshot.changes.length > 0 && (
        <ul className="diff">
          {snapshot.changes.map(({ field, from, to }) => (
            <li key={field}>
              {field}: <del>{from}</del> → <ins>{to}</ins>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
