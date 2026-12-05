/**
 * Follow a file another program is still writing, such as the output.json of a BBOT scan
 * running in a terminal or a container. The read itself is in fileread.server.ts; who may ask
 * is checked once for every server function, in src/start.ts.
 */
import { followFile } from "@/lib/scan/fileread.server";
import type { FileTail } from "@/lib/scan/types";

export async function tailAt(
  location: string,
  path: string,
  offset: number,
  skip: boolean,
): Promise<FileTail> {
  return followFile(location, path, offset, skip);
}
