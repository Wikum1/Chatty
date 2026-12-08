export const runtime = "nodejs";

type MediaRoute = { params: Promise<{ segments: string[] }> };

const responseHeaders = [
  "accept-ranges", "cache-control", "content-disposition", "content-length",
  "content-range", "content-security-policy", "content-type",
  "cross-origin-resource-policy", "referrer-policy", "x-content-type-options"
];

async function proxyMedia(request: Request, { params }: MediaRoute) {
  const { segments } = await params;
  const session = segments.length === 1 && segments[0] === "session";
  const media = segments.length === 2 && ["messages", "stories", "covers", "stickers"].includes(segments[0]) && /^\d+$/.test(segments[1]);
  const mutating = request.method === "POST" || request.method === "DELETE";
  if (mutating ? !session : !media) return new Response(null, { status: 404 });

  const base = process.env.CHATTY_API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";
  const target = `${base.replace(/\/+$/, "")}/media/${segments.join("/")}`;
  const headers = new Headers();
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)(chatty_media=[A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
  if (cookie) headers.set("cookie", cookie);
  const forwarded = session ? ["authorization", "origin", "x-chatty-media"] : ["range"];
  for (const name of forwarded) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      cache: "no-store",
      redirect: "manual",
      signal: request.signal
    });
    const outgoing = new Headers({ "Cache-Control": "private, no-store" });
    for (const name of responseHeaders) {
      const value = upstream.headers.get(name);
      if (value) outgoing.set(name, value);
    }
    if (session) {
      for (const value of upstream.headers.getSetCookie()) outgoing.append("Set-Cookie", value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return new Response(null, { status: 502, headers: { "Cache-Control": "private, no-store" } });
  }
}

export { proxyMedia as GET, proxyMedia as HEAD, proxyMedia as POST, proxyMedia as DELETE };
