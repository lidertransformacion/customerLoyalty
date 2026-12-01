import { describe, expect, it } from "vitest";

import {
  clearSessionCookie,
  hashSessionToken,
  looksLikeSessionToken,
  newSessionToken,
  parseCookies,
  readSessionCookie,
  sessionCookie,
  sessionCookieName,
  sessionExpiry,
} from "./session";

const now = new Date("2026-11-30T15:00:00Z");

describe("session tokens", () => {
  it("are 256 random bits, and only their SHA-256 is kept", () => {
    const first = newSessionToken();
    const second = newSessionToken();
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.token).not.toBe(second.token);
    expect(first.hash).toHaveLength(32);
    expect(first.hash.equals(hashSessionToken(first.token))).toBe(true);
    expect(first.hash.toString("base64url")).not.toBe(first.token);
  });

  it("recognises its own shape, so junk never reaches the database", () => {
    expect(looksLikeSessionToken(newSessionToken().token)).toBe(true);
    expect(looksLikeSessionToken("short")).toBe(false);
    expect(looksLikeSessionToken("x".repeat(44))).toBe(false);
    expect(looksLikeSessionToken("../../etc/passwd".padEnd(43, "a"))).toBe(false);
  });
});

describe("session cookies", () => {
  it("over https: __Host- prefix, Secure, HttpOnly, SameSite=Lax, Path=/, no Domain", () => {
    const { token } = newSessionToken();
    const cookie = sessionCookie("member", token, { secure: true, now, expires: new Date(now.getTime() + 3_600_000) });
    const attributes = cookie.split("; ");
    expect(attributes[0]).toBe(`__Host-lbt_session=${token}`);
    expect(attributes).toContain("Secure");
    expect(attributes).toContain("HttpOnly");
    expect(attributes).toContain("SameSite=Lax");
    expect(attributes).toContain("Path=/");
    expect(attributes).toContain("Max-Age=3600");
    expect(cookie).not.toMatch(/domain=/i);
  });

  it("on http://localhost: a plain name and no Secure, or Safari would drop it", () => {
    const { token } = newSessionToken();
    const cookie = sessionCookie("staff", token, { secure: false, now, expires: new Date(now.getTime() + 60_000) });
    expect(cookie.startsWith(`lbt_staff=${token}; `)).toBe(true);
    expect(cookie).not.toContain("Secure");
    expect(cookie).not.toContain("__Host-");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
  });

  it("members and staff have different cookies", () => {
    expect(sessionCookieName("member", true)).toBe("__Host-lbt_session");
    expect(sessionCookieName("staff", true)).toBe("__Host-lbt_staff");
    expect(sessionCookieName("member", false)).toBe("lbt_session");
    expect(sessionCookieName("staff", false)).toBe("lbt_staff");
  });

  it("clearing keeps every attribute the browser matches on", () => {
    expect(clearSessionCookie("member", true)).toBe(
      "__Host-lbt_session=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax; Secure",
    );
    expect(clearSessionCookie("staff", false)).not.toContain("Secure");
  });

  it("reads its own cookie out of a header and ignores the rest", () => {
    const { token } = newSessionToken();
    const header = `theme=dark; lbt_session=${token}; lbt_staff=not-a-token; other="quoted"`;
    expect(readSessionCookie(header, "member", false)).toBe(token);
    expect(readSessionCookie(header, "staff", false)).toBeNull();
    expect(readSessionCookie(header, "member", true)).toBeNull();
    expect(readSessionCookie(undefined, "member", false)).toBeNull();
    expect(parseCookies(header)).toMatchObject({ theme: "dark", other: "quoted" });
  });

  it("the first cookie of a name wins", () => {
    const real = newSessionToken().token;
    const planted = newSessionToken().token;
    expect(readSessionCookie(`lbt_session=${real}; lbt_session=${planted}`, "member", false)).toBe(real);
  });
});

describe("session lifetimes", () => {
  it("a member stays signed in for 90 idle days, a year at most", () => {
    const { idle, absolute } = sessionExpiry("member", now);
    expect(idle.toISOString()).toBe("2027-02-28T15:00:00.000Z");
    expect(absolute.toISOString()).toBe("2027-11-30T15:00:00.000Z");
  });

  it("a staff session is a shift: 12 idle hours, 14 days at most", () => {
    const { idle, absolute } = sessionExpiry("staff", now);
    expect(idle.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(absolute.toISOString()).toBe("2026-12-14T15:00:00.000Z");
  });
});
