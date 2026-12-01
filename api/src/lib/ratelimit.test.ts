import { describe, expect, it } from "vitest";

import { ApiError } from "./errors";
import { rateLimitKey, ipPrefix, shortUserAgent } from "./ip";
import {
  IP_LIMITS,
  IpRateLimiter,
  THROTTLE_FREE_FAILURES,
  THROTTLE_MAX_DELAY_SECONDS,
  throttleDelaySeconds,
  throttleSubject,
} from "./ratelimit";

describe("per-IP limiter (in memory)", () => {
  const limits = { tiny: { windowMs: 10_000, max: 3 } };

  it("lets the first N through and refuses the next with the seconds left", () => {
    const limiter = new IpRateLimiter(limits);
    const start = 1_000_000;
    expect(limiter.hit("tiny", "203.0.113.7", start)).toEqual({ allowed: true, remaining: 2 });
    expect(limiter.hit("tiny", "203.0.113.7", start + 1000)).toEqual({ allowed: true, remaining: 1 });
    expect(limiter.hit("tiny", "203.0.113.7", start + 2000)).toEqual({ allowed: true, remaining: 0 });
    expect(limiter.hit("tiny", "203.0.113.7", start + 2500)).toEqual({ allowed: false, retryAfter: 8 });
    expect(limiter.hit("tiny", "203.0.113.7", start + 9999)).toEqual({ allowed: false, retryAfter: 1 });
  });

  it("opens again when the window ends: never a lockout", () => {
    const limiter = new IpRateLimiter(limits);
    for (let index = 0; index < 50; index += 1) limiter.hit("tiny", "a", 0);
    expect(limiter.hit("tiny", "a", 9_999).allowed).toBe(false);
    expect(limiter.hit("tiny", "a", 10_000)).toEqual({ allowed: true, remaining: 2 });
  });

  it("counts each address and each bucket on its own", () => {
    const limiter = new IpRateLimiter({ ...limits, other: { windowMs: 10_000, max: 1 } });
    for (let index = 0; index < 3; index += 1) limiter.hit("tiny", "a", 0);
    expect(limiter.hit("tiny", "a", 1).allowed).toBe(false);
    expect(limiter.hit("tiny", "b", 1).allowed).toBe(true);
    expect(limiter.hit("other", "a", 1).allowed).toBe(true);
  });

  it("check() throws 429 rate_limited with retryAfter", () => {
    const limiter = new IpRateLimiter(limits);
    for (let index = 0; index < 3; index += 1) limiter.check("tiny", "a", 0);
    try {
      limiter.check("tiny", "a", 4000);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("rate_limited");
      expect((error as ApiError).status).toBe(429);
      expect((error as ApiError).retryAfter).toBe(6);
    }
  });

  it("forgets windows that ended, so the map does not grow for ever", () => {
    const limiter = new IpRateLimiter(limits);
    for (let index = 0; index < 500; index += 1) limiter.hit("tiny", `198.51.100.${index}`, 0);
    expect(limiter.size).toBe(500);
    limiter.hit("tiny", "fresh", 60_000);
    expect(limiter.size).toBe(1);
  });

  it("an unknown bucket is a programming error, not an open door", () => {
    expect(() => new IpRateLimiter(limits).hit("nope", "a")).toThrow();
  });

  it("the real buckets fit a shop behind one address", () => {
    expect(IP_LIMITS.auth.max).toBeGreaterThanOrEqual(20);
    expect(IP_LIMITS.auth.max).toBeLessThanOrEqual(60);
    expect(IP_LIMITS.api.max).toBeGreaterThanOrEqual(300);
  });
});

describe("progressive delay per account", () => {
  it("costs nothing for the first three mistakes, then doubles", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(throttleDelaySeconds)).toEqual([0, 0, 0, 1, 2, 4, 8, 16]);
    expect(THROTTLE_FREE_FAILURES).toBe(3);
  });

  it("is capped at fifteen minutes, however many failures: a pause, never a lock", () => {
    expect(throttleDelaySeconds(13)).toBe(512);
    expect(throttleDelaySeconds(14)).toBe(THROTTLE_MAX_DELAY_SECONDS);
    expect(throttleDelaySeconds(10_000)).toBe(900);
  });

  it("the subject is a keyed hash: stable, separate per kind and per network, and unreadable", () => {
    const key = Buffer.from("unit-test-throttle-key-0123456789abcdef");
    const subject = throttleSubject(key, "member_login", "abcdef", "203.0.113.0/24");
    expect(subject).toHaveLength(32);
    expect(subject.equals(throttleSubject(key, "member_login", "abcdef", "203.0.113.0/24"))).toBe(true);
    expect(subject.equals(throttleSubject(key, "member_login", "abcdef", "198.51.100.0/24"))).toBe(false);
    expect(subject.equals(throttleSubject(key, "staff_login", "abcdef", "203.0.113.0/24"))).toBe(false);
    expect(subject.equals(throttleSubject(Buffer.from("x".repeat(40)), "member_login", "abcdef", "203.0.113.0/24"))).toBe(false);
    expect(subject.toString("hex")).not.toContain("abcdef");
  });
});

describe("addresses", () => {
  it("are stored as a network prefix, never in full", () => {
    expect(ipPrefix("203.0.113.77")).toBe("203.0.113.0/24");
    expect(ipPrefix("::ffff:203.0.113.77")).toBe("203.0.113.0/24");
    expect(ipPrefix("2001:db8:85a3:8d3:1319:8a2e:370:7348")).toBe("2001:db8:85a3:8d3::/64");
    expect(ipPrefix("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipPrefix("not an address")).toBeNull();
    expect(ipPrefix(undefined)).toBeNull();
  });

  it("are counted by address for IPv4 and by /64 for IPv6", () => {
    expect(rateLimitKey("203.0.113.77")).toBe("203.0.113.77");
    expect(rateLimitKey("::ffff:203.0.113.77")).toBe("203.0.113.77");
    expect(rateLimitKey("2001:db8:85a3:8d3:1319:8a2e:370:7348")).toBe(rateLimitKey("2001:db8:85a3:8d3::1"));
    expect(rateLimitKey(undefined)).toBe("unknown");
  });

  it("user agents are trimmed to printable ASCII and 200 characters", () => {
    expect(shortUserAgent("Mozilla/5.0 \u0000\u001b[31m(iPhone)")).toBe("Mozilla/5.0 [31m(iPhone)");
    expect(shortUserAgent("x".repeat(500))).toHaveLength(200);
    expect(shortUserAgent("")).toBeNull();
    expect(shortUserAgent(undefined)).toBeNull();
  });
});
