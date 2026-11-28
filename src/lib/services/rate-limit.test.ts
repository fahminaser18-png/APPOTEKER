import { describe, expect, it } from "vitest";
import { createInMemoryRateLimiter, extractClientIp } from "./rate-limit";

describe("createInMemoryRateLimiter", () => {
  it("allows requests up to the configured limit per IP and blocks subsequent ones", () => {
    const nowMs = 1_700_000_000_000;
    const limiter = createInMemoryRateLimiter({
      maxRequests: 3,
      windowMs: 60_000,
      now: () => nowMs,
    });

    const r1 = limiter.check("203.0.113.10");
    const r2 = limiter.check("203.0.113.10");
    const r3 = limiter.check("203.0.113.10");
    const r4 = limiter.check("203.0.113.10");

    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(2);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(true);
    expect(r3.remaining).toBe(0);
    expect(r4.allowed).toBe(false);
    expect(r4.retryAfterSeconds).toBe(60);

    // Different IP still allowed
    expect(limiter.check("203.0.113.11").allowed).toBe(true);
  });

  it("resets the quota once the sliding window elapses", () => {
    let nowMs = 1_700_000_000_000;
    const limiter = createInMemoryRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
      now: () => nowMs,
    });

    expect(limiter.check("198.51.100.5").allowed).toBe(true);
    expect(limiter.check("198.51.100.5").allowed).toBe(true);
    expect(limiter.check("198.51.100.5").allowed).toBe(false);

    nowMs += 60_001;
    const afterWindow = limiter.check("198.51.100.5");
    expect(afterWindow.allowed).toBe(true);
    expect(afterWindow.remaining).toBe(1);
  });
});

describe("extractClientIp", () => {
  it("extracts the leftmost IP from x-forwarded-for", () => {
    const headers = new Headers({
      "x-forwarded-for": "180.244.10.20, 10.0.0.1",
    });
    expect(extractClientIp(headers)).toBe("180.244.10.20");
  });

  it("falls back to x-real-ip and unknown when headers are absent", () => {
    expect(extractClientIp(new Headers({ "x-real-ip": "114.122.1.5" }))).toBe("114.122.1.5");
    expect(extractClientIp(new Headers())).toBe("unknown");
  });
});
