import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { CompetitorList } from "./CompetitorList.tsx";
import { CompetitorTimeline } from "./CompetitorTimeline.tsx";
import "./style.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchInterval: 5000, retry: 1 } },
});

function subscribeToHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/** Two views do not need a router: "#/acme-crm" is a timeline, everything else is the list. */
function App() {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash);
  const id = hash.replace(/^#\/?/, "");
  return (
    <main>
      <h1>CompetitorPulse</h1>
      {id ? <CompetitorTimeline key={id} id={id} /> : <CompetitorList />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
