/**
 * Text that comes out of a scan is somebody else's text: a host name, a page title, a
 * banner. Before it is drawn, kept or sent anywhere it loses the characters that can fake
 * or hide other text (control characters, direction overrides and isolates, zero-width marks).
 * Every reader ends in this one function, so there is one list of what counts as unsafe.
 */

/** C0 controls (tab, newline and the rest), DEL and the C1 controls. */
const CONTROLS = "\u0000-\u001F\u007F-\u009F";
/** Controls that are fine inside a multi-line value: tab and newline. */
const CONTROLS_KEEPING_LINES = "\u0000-\u0008\u000B-\u001F\u007F-\u009F";
/**
 * Marks that reorder or hide text: the Arabic letter mark (061C), zero-width space (200B),
 * left-to-right and right-to-left marks (200E, 200F), line and paragraph separators and the
 * embeddings and overrides (2028–202E), and the invisible operators and isolates (2060–206F),
 * and the byte order mark (FEFF). The zero-width joiners (200C, 200D) stay: scripts need them.
 */
const MARKS = "\u061C\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF";

const ONE_LINE = new RegExp(`[${CONTROLS}${MARKS}]`, "g");
const SEVERAL_LINES = new RegExp(`[${CONTROLS_KEEPING_LINES}${MARKS}]`, "g");
const ONE_LINE_TEST = new RegExp(ONE_LINE.source);
const SEVERAL_LINES_TEST = new RegExp(SEVERAL_LINES.source);

/**
 * The text with its control characters and direction marks replaced by a space.
 *
 * A label is one line, so every control character there goes, tab and newline included. A
 * value that is meant to run over several lines (`multiline`) keeps its tabs and newlines
 * (a carriage return counts as a newline). Nothing else is changed: no trimming, no
 * collapsing of spaces, so a key made from clean text stays the same from one run to the next.
 */
export function cleanScanText(value: string, multiline = false): string {
  if (!(multiline ? SEVERAL_LINES_TEST : ONE_LINE_TEST).test(value)) return value;
  const text = multiline ? value.replace(/\r\n?/g, "\n") : value;
  return text.replace(multiline ? SEVERAL_LINES : ONE_LINE, " ");
}

/** One line of plain, printable text, cut to `max` characters. */
export function cleanLine(value: string, max = 120): string {
  const flat = cleanScanText(value).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
