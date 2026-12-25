/** Spaces out request starts evenly, and stops all of them after a 429. */
export class RateLimiter {
  private nextStartAt = 0;
  private readonly spacingMs: number;

  constructor(requestsPerSecond: number) {
    this.spacingMs = 1000 / requestsPerSecond;
  }

  msUntilNext(now = Date.now()): number {
    return Math.max(0, this.nextStartAt - now);
  }

  recordStart(now = Date.now()): void {
    // Counted from the planned start, so that small delays do not add up and lower the rate.
    this.nextStartAt = Math.max(now, this.nextStartAt + this.spacingMs);
  }

  pause(ms: number, now = Date.now()): void {
    this.nextStartAt = Math.max(this.nextStartAt, now + ms);
  }
}
