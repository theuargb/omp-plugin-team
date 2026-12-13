// The board client, built in memory by the hub on the first page request (Bun.build + the Tailwind plugin). The hub's
// cwd is the user's project, so no bunfig static plugin applies; this builds from the client's own directory.
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";

export const CLIENT_DIR = fileURLToPath(new URL("../board/client/", import.meta.url));
const ENTRY = join(CLIENT_DIR, "index.html");

export interface BoardBundle {
  index: Blob;
  /** "/<file>" → artifact. */
  assets: Map<string, Blob>;
}

export async function buildBoard(dev: boolean): Promise<BoardBundle> {
  const out = await Bun.build({
    entrypoints: [ENTRY],
    target: "browser",
    plugins: [tailwind],
    minify: !dev,
    sourcemap: dev ? "inline" : "none",
    publicPath: "/",
    define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
  });
  if (!out.success) throw new Error(`board build failed:\n${out.logs.map(String).join("\n")}`);
  let index: Blob | undefined;
  const assets = new Map<string, Blob>();
  for (const artifact of out.outputs) {
    if (artifact.path.endsWith(".html")) index = artifact;
    else assets.set(`/${basename(artifact.path)}`, artifact);
  }
  if (!index) throw new Error("board build failed: no html output");
  return { index, assets };
}

/** An asset, a 404 for any other file-like path, else the app page (client-side routes). */
export function bundleResponse(b: BoardBundle, pathname: string): Response {
  const asset = b.assets.get(pathname);
  if (asset) return new Response(asset, { headers: { "content-type": asset.type, "cache-control": "public, max-age=31536000, immutable" } });
  if (pathname.slice(pathname.lastIndexOf("/") + 1).includes(".")) return new Response("not found", { status: 404 });
  return new Response(b.index, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
