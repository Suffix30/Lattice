/**
 * A small, strict XML reader: the one Lattice uses for nmap output, in the browser and on
 * the server alike, so a file reads the same and is refused the same way on both. It covers
 * what nmap writes (elements, attributes, text, CDATA, comments, processing instructions, a
 * DOCTYPE with no internal subset, and the five named and numeric entities) and refuses
 * anything not well formed instead of guessing. One allowance: "--" inside a comment, which
 * nmap's own header comment has whenever its command line does.
 *
 * Nodes follow the DOM's names (nodeType, nodeName, childNodes, getAttribute, textContent),
 * and nothing here has `children`: readers walk `childNodes`.
 */

export class XmlError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`${message} (line ${line})`);
    this.name = "XmlError";
  }
}

export type XmlNode = XmlElement | XmlText;

export class XmlText {
  readonly nodeType = 3;
  readonly nodeName = "#text";
  constructor(public data: string) {}
  get textContent(): string {
    return this.data;
  }
}

export class XmlElement {
  readonly nodeType = 1;
  readonly childNodes: XmlNode[] = [];
  constructor(
    readonly nodeName: string,
    private readonly attrs: Map<string, string>,
  ) {}
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
}

export type XmlDocument = { documentElement: XmlElement };

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
const SPACE = /[ \t\r\n]*/y;
const ATTR_VALUE = /"([^"<]*)"|'([^'<]*)'/y;
const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Parse a whole document. Throws XmlError, with the line, on anything not well formed. */
export function parseXml(source: string): XmlDocument {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  let pos = 0;
  let root: XmlElement | null = null;
  const stack: XmlElement[] = [];

  const lineAt = (at: number) => {
    let n = 1;
    for (let i = text.indexOf("\n"); i !== -1 && i < at; i = text.indexOf("\n", i + 1)) n++;
    return n;
  };
  const fail = (message: string, at = pos): never => {
    throw new XmlError(message, lineAt(at));
  };
  const skipSpace = () => {
    SPACE.lastIndex = pos;
    SPACE.exec(text);
    pos = SPACE.lastIndex;
  };
  const name = (): string => {
    NAME.lastIndex = pos;
    const m = NAME.exec(text);
    if (!m) fail("Expected a name");
    pos = NAME.lastIndex;
    return m![0];
  };
  const decode = (raw: string, at: number): string => {
    if (!raw.includes("&")) return raw;
    return raw.replace(/&([^;&\s]*);?/g, (whole, ref: string) => {
      if (!whole.endsWith(";")) fail("A bare & must be written &amp;", at);
      if (ref in NAMED) return NAMED[ref];
      const num = ref.match(/^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/);
      if (num) {
        const code = num[1] ? parseInt(num[1], 16) : Number(num[2]);
        if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff))
          return String.fromCodePoint(code);
      }
      return fail(`Unknown entity &${ref};`, at);
    });
  };
  const until = (end: string, what: string): string => {
    const at = text.indexOf(end, pos);
    if (at === -1) fail(`${what} is not closed`);
    const body = text.slice(pos, at);
    pos = at + end.length;
    return body;
  };
  const addText = (data: string) => {
    if (!data) return;
    const parent = stack[stack.length - 1];
    if (!parent) {
      if (/[^ \t\r\n]/.test(data)) fail("Text outside the root element");
      return;
    }
    const last = parent.childNodes[parent.childNodes.length - 1];
    if (last instanceof XmlText) last.data += data;
    else parent.childNodes.push(new XmlText(data));
  };

  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    if (lt === -1) {
      addText(decode(text.slice(pos), pos));
      pos = text.length;
      break;
    }
    if (lt > pos) {
      const raw = text.slice(pos, lt);
      if (raw.includes("]]>")) fail("]]> outside a CDATA section", pos);
      addText(decode(raw, pos));
      pos = lt;
    }
    if (text.startsWith("<!--", pos)) {
      pos += 4;
      // XML forbids "--" inside a comment, but nmap writes its command line into one, and
      // that line almost always has "--" in it (--top-ports, or "--" before the targets).
      until("-->", "A comment");
    } else if (text.startsWith("<![CDATA[", pos)) {
      if (!stack.length) fail("CDATA outside the root element");
      pos += 9;
      addText(until("]]>", "A CDATA section"));
    } else if (text.startsWith("<?", pos)) {
      pos += 2;
      const target = name();
      if (target.toLowerCase() === "xml" && (root || stack.length || lt !== 0))
        fail("The XML declaration must come first", lt);
      until("?>", "A processing instruction");
    } else if (text.startsWith("<!DOCTYPE", pos)) {
      if (root || stack.length) fail("A DOCTYPE after the root element", lt);
      pos += 9;
      const body = until(">", "The DOCTYPE");
      if (body.includes("[")) fail("A DOCTYPE with declarations is not read", lt);
    } else if (text.startsWith("</", pos)) {
      pos += 2;
      const tag = name();
      skipSpace();
      if (text[pos] !== ">") fail(`Expected > to close </${tag}`);
      pos += 1;
      const open = stack.pop();
      if (!open) fail(`</${tag}> closes nothing`, lt);
      if (open!.nodeName !== tag) fail(`</${tag}> closes <${open!.nodeName}>`, lt);
    } else {
      pos += 1;
      const tag = name();
      if (root && !stack.length) fail("A second root element", lt);
      const attrs = new Map<string, string>();
      for (;;) {
        const before = pos;
        skipSpace();
        if (text.startsWith("/>", pos) || text[pos] === ">") break;
        if (pos === before) fail(`Expected a space before an attribute of <${tag}>`);
        if (pos >= text.length) fail(`<${tag}> is not closed`);
        const key = name();
        skipSpace();
        if (text[pos] !== "=") fail(`Expected = after ${key}`);
        pos += 1;
        skipSpace();
        ATTR_VALUE.lastIndex = pos;
        const m = ATTR_VALUE.exec(text);
        if (!m) fail(`The value of ${key} must be quoted, with no < in it`);
        if (attrs.has(key)) fail(`${key} appears twice on <${tag}>`);
        attrs.set(key, decode(m![1] ?? m![2], pos));
        pos = ATTR_VALUE.lastIndex;
      }
      const el = new XmlElement(tag, attrs);
      const parent = stack[stack.length - 1];
      if (parent) parent.childNodes.push(el);
      else root = el;
      if (text.startsWith("/>", pos)) pos += 2;
      else {
        pos += 1;
        stack.push(el);
      }
    }
  }
  if (stack.length) fail(`<${stack[stack.length - 1].nodeName}> is not closed`, text.length);
  if (!root) fail("No root element", text.length);
  return { documentElement: root! };
}
