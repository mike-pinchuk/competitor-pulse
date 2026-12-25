import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().default("postgres://pulse:pulse@localhost:5433/pulse"),
  PORT: z.coerce.number().int().default(3001),

  LISTING_SOURCE_URL: z.url().default("http://localhost:4002"),
  POLL_INTERVAL_SECONDS: z.coerce.number().positive().default(900),
  // Slightly below the source's limit of 5/s, so that network jitter does not push us over it.
  SOURCE_REQUESTS_PER_SECOND: z.coerce.number().positive().default(4.5),
  // The source is known to answer after 8 s. That is slow, not failed.
  SOURCE_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  SOURCE_MAX_IN_FLIGHT: z.coerce.number().int().positive().default(50),

  LLM_BASE_URL: z.url().default("http://localhost:4001/v1"),
  LLM_API_KEY: z.string().default("not-needed-for-mock"),
  LLM_MODEL: z.string().default("mock-llm"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  LLM_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  LLM_RETRY_DELAY_MS: z.coerce.number().int().nonnegative().default(30_000),
  LLM_DAILY_CAP: z.coerce.number().int().nonnegative().default(2000),

  RETENTION_DAYS: z.coerce.number().int().positive().default(90),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return envSchema.parse(env);
}
