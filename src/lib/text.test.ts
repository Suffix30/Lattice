import { describe, expect, it } from "vitest";
import { cleanLine, cleanScanText } from "@/lib/text";

const ch = (...codes: number[]) => String.fromCodePoint(...codes);

describe("cleanScanText", () => {
  it("removes C0 and C1 controls from a label, tab and newline included", () => {
    const dirty = `a${ch(0)}b${ch(7)}c${ch(0x1b)}[31md${ch(0x7f)}e${ch(0x85)}f${ch(0x9f)}g\th\ni\rj`;
    expect(cleanScanText(dirty)).toBe("a b c [31md e f g h i j");
  });

  it("removes every direction override, embedding, isolate and mark", () => {
    const marks = [
      0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f,
      0x061c,
    ];
    for (const code of marks) {
      expect(cleanScanText(`a${ch(code)}b`), code.toString(16)).toBe("a b");
    }
  });

  it("removes the zero-width and invisible marks, but not the joiners scripts need", () => {
    expect(cleanScanText(`a${ch(0x200b)}b${ch(0x2060)}c${ch(0xfeff)}d`)).toBe("a b c d");
    expect(cleanScanText(`a${ch(0x200c)}b${ch(0x200d)}c`)).toBe(`a${ch(0x200c)}b${ch(0x200d)}c`);
  });

  it("keeps tab and newline in a value that may run over several lines", () => {
    const text = `one${ch(0)}\ttwo\r\nthree\rfour${ch(0x202e)}`;
    expect(cleanScanText(text, true)).toBe("one \ttwo\nthree\nfour ");
  });

  it("leaves clean text, including accents, emoji and other scripts, exactly as it is", () => {
    for (const s of ["www.example.com", "Café ☕ 日本語 العربية", "  spaced  out  ", ""]) {
      expect(cleanScanText(s)).toBe(s);
      expect(cleanScanText(s, true)).toBe(s);
    }
  });

  it("does not let a host name be written backwards", () => {
    // "moc.elpmaxe" reads as "example.com" when an override reverses it.
    const spoof = `${ch(0x202e)}moc.elpmaxe`;
    expect(cleanScanText(spoof)).not.toContain(ch(0x202e));
  });
});

describe("cleanLine", () => {
  it("is one trimmed line, cut to the length asked for", () => {
    expect(cleanLine(` a${ch(10)}\n  b${ch(0x202e)} `)).toBe("a b");
    expect(cleanLine("x".repeat(500), 20)).toHaveLength(20);
  });
});
