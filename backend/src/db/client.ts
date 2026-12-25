import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.ts";

export function connect(databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (error) => console.error("[db] idle connection error:", error.message));
  return { db: drizzle(pool, { schema }), pool };
}

export type Db = ReturnType<typeof connect>["db"];
