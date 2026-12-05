/**
 * Follow a file another program is still writing, such as the output.json of a BBOT scan
 * running in a terminal or a container. The read itself is in fileread.server.ts; this adds
 * the check that the request comes from a browser on this computer.
 */
import { followFile } from "@/lib/scan/fileread.server";
import { blockedReason } from "@/lib/scan/runner.server";
import type { FileTail } from "@/lib/scan/types";

export async function tailAt(
  location: string,
  path: string,
  offset: number,
  skip: boolean,
): Promise<FileTail> {
  const reason = blockedReason();
  if (reason) throw new Error(reason);
  return followFile(location, path, offset, skip);
}
