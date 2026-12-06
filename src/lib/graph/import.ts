import { parseBbot, type ParseResult } from "@/lib/graph/bbot";
import { cleanParse } from "@/lib/graph/clean";
import { looksLikeNmap, parseNmap } from "@/lib/graph/nmap";

export type ScanFormat = "bbot" | "nmap";

/**
 * Read BBOT output.json or nmap XML, whichever the text is. The BBOT reader cleans its own
 * text (see `BbotFeed.build`); the nmap result is cleaned here.
 */
export function parseScan(text: string): ParseResult & { format: ScanFormat } {
  if (looksLikeNmap(text)) return { ...cleanParse(parseNmap(text)), format: "nmap" };
  return { ...parseBbot(text), format: "bbot" };
}
