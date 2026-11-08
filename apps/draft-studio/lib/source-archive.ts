import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { extract } from "tar";

/** Extracts a verified source tarball, stripping its enclosing directory.
 * Uses UTF-8 archive paths on every platform and stops I/O before rejecting.
 */
export async function extractSourceArchive(
  archive: string,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  await pipeline(
    createReadStream(archive),
    extract({ cwd: destination, strip: 1, strict: true }),
    { signal: AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]) },
  );
}
