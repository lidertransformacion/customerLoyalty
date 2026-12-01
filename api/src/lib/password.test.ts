import { describe, expect, it } from "vitest";

import { COMMON_PASSWORD_COUNT, isCommonPassword } from "./common-passwords";
import { ApiError } from "./errors";
import {
  ARGON2,
  MAX_CONCURRENT_HASHES,
  assertPasswordAcceptable,
  createPasswordHasher,
  detectPasswordBackend,
  hashingLoad,
  initPasswordHashing,
  passwordProblem,
} from "./password";

const pepper = Buffer.from("unit-test-pepper-0123456789abcdef0123");
const otherPepper = Buffer.from("another-pepper-0123456789abcdef012345");

describe("password hashing", () => {
  it("uses the built-in argon2id on this runtime", () => {
    expect(detectPasswordBackend()).toBe("argon2id");
  });

  it("hashes to a self-describing string and verifies it", async () => {
    const hasher = createPasswordHasher(pepper);
    const stored = await hasher.hash("correct horse battery");
    expect(stored).toMatch(new RegExp(`^\\$argon2id\\$v=19\\$m=${ARGON2.memoryKiB},t=${ARGON2.passes},p=${ARGON2.parallelism}\\$[A-Za-z0-9+/]+\\$[A-Za-z0-9+/]+$`));
    expect(await hasher.verify("correct horse battery", stored)).toBe(true);
    expect(await hasher.verify("correct horse batterx", stored)).toBe(false);
    expect(hasher.needsRehash(stored)).toBe(false);
  });

  it("salts: the same password never hashes to the same string", async () => {
    const hasher = createPasswordHasher(pepper);
    expect(await hasher.hash("misma clave 123")).not.toBe(await hasher.hash("misma clave 123"));
  });

  it("needs the pepper: a hash cannot be verified with another key", async () => {
    const stored = await createPasswordHasher(pepper).hash("correct horse battery");
    expect(await createPasswordHasher(otherPepper).verify("correct horse battery", stored)).toBe(false);
  });

  it("refuses a short pepper", () => {
    expect(() => createPasswordHasher(Buffer.from("short"))).toThrow();
  });

  it("answers false, never throws, for a stored hash that is not one", async () => {
    const hasher = createPasswordHasher(pepper);
    for (const bad of ["", "plain", "$argon2id$v=19$m=1,t=1,p=1$AAAA$AAAA", "$argon2id$v=19$m=999999999,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA", "$scrypt$ln=99,r=8,p=1$c2FsdA$aGFzaGhhc2hoYXNoaGFzaA"]) {
      expect(await hasher.verify("whatever", bad)).toBe(false);
    }
  });

  it("the scrypt fallback works with its raised memory limit, and each backend verifies the other's hashes", async () => {
    const scrypt = createPasswordHasher(pepper, "scrypt");
    const stored = await scrypt.hash("correct horse battery");
    expect(stored).toMatch(/^\$scrypt\$ln=15,r=8,p=1\$/);
    expect(await scrypt.verify("correct horse battery", stored)).toBe(true);
    expect(await scrypt.verify("nope nope nope", stored)).toBe(false);
    expect(await createPasswordHasher(otherPepper, "scrypt").verify("correct horse battery", stored)).toBe(false);

    const argon = createPasswordHasher(pepper, "argon2id");
    expect(await argon.verify("correct horse battery", stored)).toBe(true);
    // a scrypt hash is not what an argon2id runtime would write today
    expect(argon.needsRehash(stored)).toBe(true);
    expect(await scrypt.verify("otra clave larga", await argon.hash("otra clave larga"))).toBe(true);
  });

  it("the dummy verification is always false and still does the work", async () => {
    const hasher = createPasswordHasher(pepper);
    expect(await hasher.verifyDummy("anything at all")).toBe(false);
    expect(await hasher.verifyDummy("anything at all")).toBe(false);
  });

  it("the startup self-test reports the algorithm it chose", async () => {
    const result = await initPasswordHashing(pepper);
    expect(result.degraded).toBe(false);
    expect(result.note).toContain("argon2id");
    expect(result.hasher.backend).toBe("argon2id");
  });

  it(`never runs more than ${MAX_CONCURRENT_HASHES} hashes at once`, async () => {
    const hasher = createPasswordHasher(pepper);
    let peak = 0;
    const watch = setInterval(() => {
      peak = Math.max(peak, hashingLoad().running);
    }, 0);
    const jobs = Array.from({ length: 10 }, (_unused, index) => hasher.hash(`clave numero ${index}`));
    peak = Math.max(peak, hashingLoad().running);
    expect(hashingLoad().running).toBe(MAX_CONCURRENT_HASHES);
    expect(hashingLoad().waiting).toBe(10 - MAX_CONCURRENT_HASHES);
    const hashes = await Promise.all(jobs);
    clearInterval(watch);
    expect(peak).toBe(MAX_CONCURRENT_HASHES);
    expect(new Set(hashes).size).toBe(10);
    expect(hashingLoad()).toEqual({ running: 0, waiting: 0 });
  });

  it("answers 503 unavailable instead of queueing without bound", async () => {
    const hasher = createPasswordHasher(pepper);
    const jobs = Array.from({ length: 80 }, () => hasher.hash("clave en la cola").then(() => "done", (error: unknown) => error));
    const results = await Promise.all(jobs);
    const refused = results.filter((result) => result instanceof ApiError);
    expect(refused.length).toBe(80 - MAX_CONCURRENT_HASHES - 32);
    expect((refused[0] as ApiError).code).toBe("unavailable");
    expect(hashingLoad()).toEqual({ running: 0, waiting: 0 });
  });
});

describe("password policy", () => {
  it("accepts a long ordinary phrase with no composition rules", () => {
    expect(passwordProblem("me gusta el cafe de la manana")).toBeNull();
    expect(passwordProblem("xk3-plato-verde")).toBeNull();
  });

  it("asks for eight characters and stops at 128", () => {
    expect(passwordProblem("siete77")).toBe("too_short");
    expect(passwordProblem("ochoocho")).toBeNull();
    expect(passwordProblem("a".repeat(129))).toBe("too_long");
  });

  it("knows the usual suspects, whatever the case or the accents", () => {
    expect(COMMON_PASSWORD_COUNT).toBeGreaterThan(300);
    for (const common of ["12345678", "Password123", "QWERTYUIOP", "contraseña", "Contrasena123", "libertario", "Colombia2026", " iloveyou1 "]) {
      expect(isCommonPassword(common), common).toBe(true);
    }
    expect(passwordProblem("Colombia2026")).toBe("common");
    expect(isCommonPassword("me gusta el cafe de la manana")).toBe(false);
  });

  it("refuses a password built from the cedula, with or without separators", () => {
    const cedula = "1032456789";
    expect(passwordProblem("1032456789", { cedula })).toBe("contains_cedula");
    expect(passwordProblem("clave1032456789!", { cedula })).toBe("contains_cedula");
    expect(passwordProblem("1.032.456.789", { cedula })).toBe("contains_cedula");
    expect(passwordProblem("cc 1 032 456 789", { cedula: "1.032.456.789" })).toBe("contains_cedula");
    expect(passwordProblem("0052345678x", { cedula: "0052345678" })).toBe("contains_cedula");
    expect(passwordProblem("otra cosa 9988", { cedula })).toBeNull();
  });

  it("throws the contract error with the reason on the field", () => {
    try {
      assertPasswordAcceptable("12345678");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("weak_password");
      expect((error as ApiError).status).toBe(422);
      expect((error as ApiError).fields).toEqual({ password: "common" });
    }
  });
});
