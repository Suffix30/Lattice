import { describe, expect, it } from "vitest";
import { placeAreaKm, placeNote } from "@/lib/geo/types";

describe("how far to trust a host's place", () => {
  it("is the city, never the building", () => {
    expect(placeAreaKm({ precision: "city" })).toBe(25);
    expect(placeAreaKm({})).toBe(25);
    expect(placeNote({ precision: "city", city: "Springfield" })).toMatch(
      /not the building.*around Springfield.*25 km/,
    );
  });

  it("is a wide area when only the country is known", () => {
    expect(placeAreaKm({ precision: "country" })).toBe(300);
    expect(placeNote({ precision: "country" })).toMatch(/only to its country/);
  });
});
