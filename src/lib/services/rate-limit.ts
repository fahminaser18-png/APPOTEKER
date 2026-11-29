export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  now?: () => number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check: (key: string) => RateLimitDecision;
  reset: (key?: string) => void;
}

export function createInMemoryRateLimiter(config: RateLimitConfig): RateLimiter {
  const buckets = new Map<string, number[]>();
  const getNow = config.now ?? (() => Date.now());

  function pruneAndRead(key: string, currentMs: number): number[] {
    const windowStart = currentMs - config.windowMs;
    const existing = buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > windowStart);
    if (active.length === 0) {
      buckets.delete(key);
    } else {
      buckets.set(key, active);
    }
    return active;
  }

  return {
    check(key: string): RateLimitDecision {
      const currentMs = getNow();
      const active = pruneAndRead(key, currentMs);

      if (active.length >= config.maxRequests) {
        const oldestMs = active[0] ?? currentMs;
        const resetAtMs = oldestMs + config.windowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - currentMs) / 1000));
        return {
          allowed: false,
          limit: config.maxRequests,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds,
        };
      }

      active.push(currentMs);
      buckets.set(key, active);

      const oldestMs = active[0] ?? currentMs;
      const resetAtMs = oldestMs + config.windowMs;

      return {
        allowed: true,
        limit: config.maxRequests,
        remaining: Math.max(0, config.maxRequests - active.length),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    },

    reset(key?: string): void {
      if (key === undefined) {
        buckets.clear();
      } else {
        buckets.delete(key);
      }
    },
  };
}

export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const cfConnectingIp = headers.get("cf-connecting-ip")?.trim();
  if (cfConnectingIp) return cfConnectingIp;

  return "unknown";
}

// Global singleton limiters (preserved across HMR reloads in Next.js dev mode)
const globalForRateLimit = globalThis as unknown as {
  __appotekerDiscoverLimiter?: RateLimiter;
  __appotekerBrandRequestLimiter?: RateLimiter;
  __appotekerByokVerifyLimiter?: RateLimiter;
};

/**
 * AGENTS.md §6.3: Max 10 discovery calls per IP per minute to protect
 * openFDA/NCBI quotas and server-side Gemini tokens.
 */
export const drugDiscoveryRateLimiter: RateLimiter =
  globalForRateLimit.__appotekerDiscoverLimiter ??
  (globalForRateLimit.__appotekerDiscoverLimiter = createInMemoryRateLimiter({
    maxRequests: 10,
    windowMs: 60_000,
  }));

/**
 * AGENTS.md §6.1: Rate limit public submissions to drug_brand_requests.
 */
export const brandRequestRateLimiter: RateLimiter =
  globalForRateLimit.__appotekerBrandRequestLimiter ??
  (globalForRateLimit.__appotekerBrandRequestLimiter = createInMemoryRateLimiter({
    maxRequests: 5,
    windowMs: 60_000,
  }));

/**
 * Langkah 8: Rate limit live BYOK Gemini API key verification per IP.
 */
export const byokVerifyRateLimiter: RateLimiter =
  globalForRateLimit.__appotekerByokVerifyLimiter ??
  (globalForRateLimit.__appotekerByokVerifyLimiter = createInMemoryRateLimiter({
    maxRequests: 10,
    windowMs: 60_000,
  }));
