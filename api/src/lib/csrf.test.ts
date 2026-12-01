import { describe, expect, it } from "vitest";

import { checkCsrf, isStateChanging } from "./csrf";

const allowed = ["https://brujula.libertariocoffee.com"];
const good = { method: "POST", origin: "https://brujula.libertariocoffee.com", secFetchSite: "same-origin", csrfHeader: "1" };

describe("csrf", () => {
  it("lets a same-origin request with the custom header through", () => {
    expect(checkCsrf(good, allowed)).toEqual({ ok: true });
  });

  it("does not look at reads", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "get"]) {
      expect(isStateChanging(method)).toBe(false);
      expect(checkCsrf({ method, origin: "https://evil.example", secFetchSite: "cross-site", csrfHeader: undefined }, allowed)).toEqual({ ok: true });
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(isStateChanging(method)).toBe(true);
  });

  it("refuses a state-changing request without an Origin", () => {
    expect(checkCsrf({ ...good, origin: undefined }, allowed)).toEqual({ ok: false, reason: "origin_missing" });
    // a sandboxed iframe or a data: page sends the literal string "null"
    expect(checkCsrf({ ...good, origin: "null" }, allowed)).toEqual({ ok: false, reason: "origin_missing" });
  });

  it("refuses another origin, including look-alikes", () => {
    for (const origin of [
      "https://evil.example",
      "http://brujula.libertariocoffee.com",
      "https://brujula.libertariocoffee.com.evil.example",
      "https://brujula.libertariocoffee.com:8443",
      "https://sub.brujula.libertariocoffee.com",
    ]) {
      expect(checkCsrf({ ...good, origin }, allowed), origin).toEqual({ ok: false, reason: "origin_not_allowed" });
    }
  });

  it("refuses a request without the custom header, which a plain form cannot add", () => {
    expect(checkCsrf({ ...good, csrfHeader: undefined }, allowed)).toEqual({ ok: false, reason: "header_missing" });
    expect(checkCsrf({ ...good, csrfHeader: "true" }, allowed)).toEqual({ ok: false, reason: "header_missing" });
  });

  it("tolerates a missing Sec-Fetch-Site (iOS before 16.4 does not send it)", () => {
    expect(checkCsrf({ ...good, secFetchSite: undefined }, allowed)).toEqual({ ok: true });
  });

  it("refuses a Sec-Fetch-Site that is present and not same-origin", () => {
    for (const secFetchSite of ["cross-site", "same-site", "none"]) {
      expect(checkCsrf({ ...good, secFetchSite }, allowed), secFetchSite).toEqual({ ok: false, reason: "cross_site" });
    }
  });

  it("accepts each origin of the allow list and only those", () => {
    const two = [...allowed, "http://localhost:5173"];
    expect(checkCsrf({ ...good, origin: "http://localhost:5173" }, two)).toEqual({ ok: true });
    expect(checkCsrf({ ...good, origin: "http://localhost:5174" }, two)).toEqual({ ok: false, reason: "origin_not_allowed" });
    expect(checkCsrf(good, [])).toEqual({ ok: false, reason: "origin_not_allowed" });
  });
});
