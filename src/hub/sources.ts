import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { HttpError } from "./errors.ts";

export type SourceEntry = { name: string; kind: "folder" | "file" | "link" | "special" };
export type SourcePage = { size: number; text: string | null; next: number | null };

const PAGE = 128 * 1024;
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

// On Linux resolve each component relative to the pinned parent, never through a replaceable symlink.
async function directory(root: string, parts: string[]) {
  if (process.platform !== "linux") {
    const path = join(await realpath(root), ...parts);
    if ((await realpath(path)) !== path) throw new HttpError(403, "Cannot browse symbolic links");
    return { path, close: undefined };
  }
  let dir = await open(root, flags | constants.O_DIRECTORY);
  try {
    for (const part of parts) {
      const parent = dir;
      dir = await open(`/proc/self/fd/${parent.fd}/${part}`, flags | constants.O_DIRECTORY);
      await parent.close();
    }
    return { path: `/proc/self/fd/${dir.fd}`, close: () => dir.close() };
  } catch (error) {
    await dir.close();
    throw error;
  }
}

async function page(path: string, offset: number): Promise<SourcePage> {
  const file = await open(path, flags);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new HttpError(400, "Not a regular file");
    const size = stat.size;
    if (offset > size) throw new HttpError(400, "File changed; refresh Sources");
    const bytes = Buffer.allocUnsafe(Math.min(PAGE, size - offset));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
    let end = bytesRead;
    if (end && offset + end < size) {
      // Prefer whole lines. For very long lines, restart at the last UTF-8 character boundary.
      const newline = bytes.lastIndexOf(10, end - 1);
      if (newline >= PAGE / 2) end = newline + 1;
      else {
        let start = end - 1;
        while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
        if (start && bytes[start]! >= 0xc0) end = start;
      }
    }
    const chunk = bytes.subarray(0, end);
    const text = chunk.includes(0) ? null : chunk.toString("utf8");
    return { size, text, next: text !== null && end && offset + end < size ? offset + end : null };
  } finally {
    await file.close();
  }
}

export async function sources(root: string, query: URLSearchParams): Promise<SourceEntry[] | SourcePage> {
  const path = query.get("path") ?? "";
  const parts = path ? path.split("/") : [];
  if (parts.some((p) => !p || p === "." || p === ".." || p.includes("\0") || (process.platform === "win32" && /[\\:]/.test(p)))) {
    throw new HttpError(400, "Invalid project path");
  }
  const offset = Number(query.get("offset"));
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, "Invalid offset");
  const file = query.has("file") ? parts.pop() : undefined;
  try {
    const dir = await directory(root, parts);
    try {
      if (file) return await page(join(dir.path, file), offset);
      const entries = await readdir(dir.path, { withFileTypes: true });
      return entries.map<SourceEntry>((e) => ({
        name: e.name,
        kind: e.isDirectory() ? "folder" : e.isFile() ? "file" : e.isSymbolicLink() ? "link" : "special",
      })).sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name));
    } finally {
      await dir.close?.();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new HttpError(404, "Path no longer exists");
    if (code === "EACCES" || code === "EPERM" || code === "ELOOP" || code === "ENOTDIR") throw new HttpError(403, "Cannot read path or follow symbolic links");
    throw error;
  }
}
