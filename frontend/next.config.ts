import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
