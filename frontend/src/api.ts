export type Competitor = {
  id: string;
  status: "pending" | "not_found" | "ok" | "incomplete" | "not_listed" | "failed";
  lastCheckedAt: string | null;
  changesLast24h: number;
  lastChangeAt: string | null;
};

export type Snapshot = {
  pollId: number;
  fetchedAt: string;
  outcome: "ok" | "incomplete" | "not_listed" | "failed";
  title: string | null;
  tagline: string | null;
  price: string | null;
  description: string | null;
  missingFields: string[];
  changed: boolean;
  changes: { field: string; from: string; to: string }[];
  summary: string | null;
  summaryNote: string | null;
};

export const PAGE_SIZE = 50;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body: { error?: string } = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `The server answered with HTTP ${response.status}`);
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

export const listCompetitors = () => request<Competitor[]>("/competitors");

export const addCompetitor = (id: string) =>
  request<{ id: string }>("/competitors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }),
  });

export const removeCompetitor = (id: string) =>
  request<void>(`/competitors/${encodeURIComponent(id)}`, { method: "DELETE" });

export function listSnapshots(id: string, changedOnly: boolean, before: number | null) {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), changedOnly: String(changedOnly) });
  if (before !== null) query.set("before", String(before));
  return request<Snapshot[]>(`/competitors/${encodeURIComponent(id)}/snapshots?${query}`);
}
