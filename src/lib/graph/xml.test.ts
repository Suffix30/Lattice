import { describe, expect, it } from "vitest";
import { parseXml, XmlElement, XmlError } from "@/lib/graph/xml";

const el = (doc: { documentElement: XmlElement }) => doc.documentElement;

describe("XML reader", () => {
  it("reads elements, attributes, text, CDATA and entities", () => {
    const doc = parseXml(
      String.fromCharCode(0xfeff) +
        `<?xml version="1.0"?>\n<!DOCTYPE r>\n<!-- c -->\n<r a="1 &amp; 2" b='&#x41;&#66;&lt;'><x/>t&gt;<![CDATA[<raw>]]><y z="&quot;"></y></r>\n`,
    );
    const r = el(doc);
    expect(r.nodeName).toBe("r");
    expect(r.getAttribute("a")).toBe("1 & 2");
    expect(r.getAttribute("b")).toBe("AB<");
    expect(r.getAttribute("missing")).toBe(null);
    expect(r.childNodes.map((n) => n.nodeName)).toEqual(["x", "#text", "y"]);
    expect(r.textContent).toBe("t><raw>");
    expect((r.childNodes[2] as XmlElement).getAttribute("z")).toBe('"');
  });

  it("allows -- in a comment, as nmap writes its command line there", () => {
    expect(el(parseXml("<!-- nmap --top-ports 10 -- 192.0.2.1 --><r/>")).nodeName).toBe("r");
  });

  it("has no children property, only childNodes", () => {
    expect("children" in el(parseXml("<r><a/></r>"))).toBe(false);
  });

  const bad: [string, RegExp][] = [
    ["", /No root element/],
    ["<r>", /<r> is not closed/],
    ["<r></s>", /<\/s> closes <r>/],
    ["<r/><s/>", /second root/],
    ["text<r/>", /Text outside/],
    ["<r a=1/>", /must be quoted/],
    ['<r a="<"/>', /must be quoted/],
    ['<r a="1" a="2"/>', /twice/],
    ['<r a="1"b="2"/>', /space before an attribute/],
    ["<r>&nbsp;</r>", /Unknown entity/],
    ["<r>a & b</r>", /bare &/],
    ["<r><!-- a </r>", /comment is not closed/],
    ["<!DOCTYPE r [<!ENTITY x 'y'>]><r/>", /DOCTYPE with declarations/],
    ['<r/><?xml version="1.0"?>', /must come first/],
    ["<r>]]></r>", /outside a CDATA/],
    ["<r>&#0;</r>", /Unknown entity/],
  ];
  it.each(bad)("refuses %j", (text, message) => {
    expect(() => parseXml(text)).toThrow(XmlError);
    expect(() => parseXml(text)).toThrow(message);
  });

  it("says which line went wrong", () => {
    expect(() => parseXml("<r>\n<a>\n</b>\n</r>")).toThrow(/line 3/);
  });
});
