import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { addCompetitor, listCompetitors, removeCompetitor, type Competitor } from "./api.ts";

const STATUS_TEXT: Record<Competitor["status"], string> = {
  pending: "Waiting for the first check",
  not_found: "Not found at the source. Check the id. We will keep looking for it.",
  ok: "Listed",
  incomplete: "Listed (last response was incomplete)",
  not_listed: "Not listed at the moment",
  failed: "Last check failed",
};

export function CompetitorList() {
  const [newId, setNewId] = useState("");
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["competitors"] });

  const competitors = useQuery({ queryKey: ["competitors"], queryFn: listCompetitors });
  const add = useMutation({
    mutationFn: addCompetitor,
    onSuccess: () => {
      setNewId("");
      return refresh();
    },
  });
  const remove = useMutation({ mutationFn: removeCompetitor, onSuccess: refresh });
  const error = add.error ?? remove.error ?? competitors.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    add.mutate(newId.trim());
  }

  return (
    <>
      <form onSubmit={submit}>
        <input
          aria-label="Competitor id"
          placeholder="competitor id, e.g. acme-crm"
          value={newId}
          onChange={(event) => setNewId(event.target.value)}
          required
        />
        <button disabled={add.isPending}>Track</button>
      </form>
      {error && <p role="alert">{error.message}</p>}
      {competitors.isPending && <p>Loading…</p>}
      {competitors.data?.length === 0 && <p>No competitors yet.</p>}
      <ul>
        {competitors.data?.map((competitor) => (
          <li key={competitor.id}>
            <div>
              <a href={`#/${competitor.id}`}>{competitor.id}</a>
              {competitor.changesLast24h > 0 && (
                <strong className="badge">
                  {competitor.changesLast24h} {competitor.changesLast24h === 1 ? "change" : "changes"}{" "}
                  in the last 24 hours
                </strong>
              )}
              <small>
                {STATUS_TEXT[competitor.status]}
                {competitor.lastCheckedAt &&
                  ` · checked ${new Date(competitor.lastCheckedAt).toLocaleString()}`}
              </small>
            </div>
            <button
              aria-label={`Remove ${competitor.id}`}
              disabled={remove.isPending && remove.variables === competitor.id}
              onClick={() => remove.mutate(competitor.id)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
