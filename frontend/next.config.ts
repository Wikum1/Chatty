import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async rewrites() {
    const mode = process.env.CHATTY_PROXY_MODE || "next";
    if (mode === "caddy") return { fallback: [] };
    if (mode !== "next") throw new Error("CHATTY_PROXY_MODE must be next or caddy");
    const upstream = process.env.CHATTY_API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";
    const socketUpstream = new URL(process.env.NEXT_PUBLIC_SOCKET_URL || upstream);
    if (socketUpstream.protocol === "ws:") socketUpstream.protocol = "http:";
    if (socketUpstream.protocol === "wss:") socketUpstream.protocol = "https:";
    return { fallback: [
      { source: "/api/:path*", destination: `${upstream.replace(/\/+$/, "")}/:path*` },
      { source: "/socket.io", destination: `${socketUpstream.origin}/socket.io/` }
    ] };
  },
  async headers() {
    return [
      { source: "/sw.js", headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Service-Worker-Allowed", value: "/" }
      ] },
      { source: "/chat", headers: [{ key: "X-Chatty-Public-Shell", value: "1" }] },
      { source: "/offline.html", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }] }
    ];
  },
  outputFileTracingIncludes: {
    "/call-effects/runtime-0.10.21/*": ["./node_modules/@mediapipe/tasks-vision/{package.json,vision_bundle.cjs,wasm/**/*}"]
  }
};

export default nextConfig;
