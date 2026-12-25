import { buildApp } from "./api/app.ts";
import { loadConfig } from "./config.ts";
import { connect } from "./db/client.ts";

const config = loadConfig();
const { db, pool } = connect(config.DATABASE_URL);
const app = buildApp(db);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
  });
}

await app.listen({ port: config.PORT, host: "0.0.0.0" });
console.log(`[api] listening on http://localhost:${config.PORT}`);
