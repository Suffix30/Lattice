import { parseBbot, type ParseResult } from "@/lib/graph/bbot";
import { looksLikeNmap, parseNmap } from "@/lib/graph/nmap";

export type ScanFormat = "bbot" | "nmap";

/** Read BBOT output.json or nmap XML, whichever the text is. */
export function parseScan(text: string): ParseResult & { format: ScanFormat } {
  if (looksLikeNmap(text)) return { ...parseNmap(text), format: "nmap" };
  return { ...parseBbot(text), format: "bbot" };
}
