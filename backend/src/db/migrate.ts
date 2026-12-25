import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadConfig } from "../config.ts";
import { connect } from "./client.ts";

const { db, pool } = connect(loadConfig().DATABASE_URL);
await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../migrations", import.meta.url)) });
await pool.end();
console.log("[migrate] database is up to date");
