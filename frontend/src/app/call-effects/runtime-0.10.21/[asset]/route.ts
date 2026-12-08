import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

export const runtime = "nodejs";
const allowed = new Set(["vision_wasm_internal.js", "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js", "vision_wasm_nosimd_internal.wasm"]);
const resolveDependency = createRequire(join(process.cwd(), "package.json"));

export async function GET(_request: Request, { params }: { params: Promise<{ asset: string }> }) {
  const { asset } = await params;
  if (!allowed.has(asset)) return new Response(null, { status: 404 });
  try {
    const filename = join(dirname(resolveDependency.resolve("@mediapipe/tasks-vision")), "wasm", asset);
    const size = statSync(filename).size;
    return new Response(Readable.toWeb(createReadStream(filename)) as ReadableStream<Uint8Array>, {
      headers: { "Content-Type": asset.endsWith(".wasm") ? "application/wasm" : "application/javascript",
        "Content-Length": String(size), "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" }
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
