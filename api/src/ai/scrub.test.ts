import { describe, expect, it } from "vitest";

import { scrubComment } from "./scrub";

describe("scrubComment: what never reaches the model", () => {
  it("replaces emails, phones, long digit runs and @handles, and counts them", () => {
    const { text, removed } = scrubComment("Llámenme al 300 123 4567 o escriban a laura.gomez@gmail.com, mi cédula 1032456789, soy @laurita_g en IG");
    expect(text).toBe("Llámenme al [número] o escriban a [correo], mi cédula [número], soy [usuario] en IG");
    expect(removed).toBe(4);
  });

  it("catches phones written with a plus, dashes, dots and brackets", () => {
    expect(scrubComment("mi número +57 (310) 555-12-34").text).toBe("mi número [número]");
    expect(scrubComment("tel 310.555.1234!").text).toBe("tel [número]!");
  });

  it("keeps what is not personal: small numbers, sizes, prices, times and words with @ inside an address", () => {
    expect(scrubComment("El latte de 12 oz a las 3 pm tardó 20 min, 2 de 5").text).toBe("El latte de 12 oz a las 3 pm tardó 20 min, 2 de 5");
    expect(scrubComment("costó 18.500").text).toBe("costó 18.500");
    expect(scrubComment("contacto@libertario.co").text).toBe("[correo]");
  });

  it("drops links too, and never needs the member list (no names are looked up)", () => {
    const { text } = scrubComment("Vean https://example.com/foto?x=1 — Laura");
    expect(text).toBe("Vean [enlace] — Laura");
  });

  it("is idempotent", () => {
    const once = scrubComment("cel 3001234567 y @juan").text;
    expect(scrubComment(once).text).toBe(once);
  });
});
