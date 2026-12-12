// fs tracker: one pretty JSON file per card at <dir>/<status>/<id>.json. The folder is the status (the file holds no
// `status` field). The vocabulary (statuses, prefixes) comes from the config.
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { CompiledConfig } from "../config/schema.ts";
import { prefixOf } from "../workflow/conditions.ts";
import type { Card } from "../workflow/types.ts";
import { type Tracker, TrackerError } from "./types.ts";

interface CardFile {
  id: string;
  status: string;
  path: string;
  mtimeMs: number;
  size: number;
}

const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, "en", { numeric: true });

export function createFsTracker(root: string, config: CompiledConfig): Tracker {
  const rel = config.trackerDir.replace(/\/+$/, "");
  const base = resolve(root, rel);

  async function scanFiles(): Promise<CardFile[]> {
    const dirs = await readdir(base, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const files: CardFile[] = [];
    const folderOf = new Map<string, string>();
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      if (!config.statusSet.has(dir.name)) throw new TrackerError(`${rel}/${dir.name}/ is not a status (${config.statuses.join(", ")})`);
      for (const name of await readdir(join(base, dir.name))) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -".json".length);
        const prefix = prefixOf(id);
        if (!prefix || !config.roleOfPrefix.has(prefix)) {
          throw new TrackerError(`${rel}/${dir.name}/${name}: the name must be <prefix>-NNNN.json with a configured prefix`);
        }
        const other = folderOf.get(id);
        if (other) throw new TrackerError(`${id} is in both ${rel}/${other}/ and ${rel}/${dir.name}/`);
        folderOf.set(id, dir.name);
        const path = join(base, dir.name, name);
        const info = await stat(path);
        files.push({ id, status: dir.name, path, mtimeMs: info.mtimeMs, size: info.size });
      }
    }
    return files.sort(byId);
  }

  async function readCard(file: CardFile): Promise<Card> {
    const where = `${rel}/${file.status}/${file.id}.json`;
    let body: unknown;
    try {
      body = JSON.parse(await readFile(file.path, "utf8"));
    } catch {
      throw new TrackerError(`${where} is not valid JSON`);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body) || !("id" in body) || body.id !== file.id) {
      throw new TrackerError(`${where} must be an object with "id": "${file.id}"`);
    }
    const { status: _stray, ...rest } = body as Record<string, unknown>;
    return { ...rest, status: file.status } as Card;
  }

  return {
    location: rel,
    async scan() {
      return (await scanFiles()).map((f) => `${f.status}/${f.id}:${f.mtimeMs}:${f.size}`).join("|");
    },
    async list() {
      return Promise.all((await scanFiles()).map(readCard));
    },
    async get(id) {
      const file = (await scanFiles()).find((f) => f.id === id);
      return file && readCard(file);
    },
    async nextId(prefix) {
      let max = 0;
      for (const f of await scanFiles()) {
        if (prefixOf(f.id) === prefix) max = Math.max(max, Number(/-(\d+)$/.exec(f.id)?.[1] ?? 0));
      }
      return `${prefix}-${String(max + 1).padStart(4, "0")}`;
    },
    // Content lands first, in place and atomically (temp + rename), and only then the file moves to the new folder:
    // a watcher never sees the new status with the previous `by`/`at`.
    async write(card, previousStatus) {
      const { status, ...body } = card;
      if (!config.statusSet.has(status)) throw new TrackerError(`unknown status ${status}`);
      const target = join(base, status, `${card.id}.json`);
      const current = previousStatus ? join(base, previousStatus, `${card.id}.json`) : target;
      await mkdir(dirname(current), { recursive: true });
      const temp = `${current}.tmp`;
      await writeFile(temp, JSON.stringify(body, null, 2) + "\n");
      await rename(temp, current);
      if (current === target) return;
      await mkdir(dirname(target), { recursive: true });
      await rename(current, target);
    },
  };
}
