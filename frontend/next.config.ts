import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/call-effects/runtime-0.10.21/*": ["./node_modules/@mediapipe/tasks-vision/{package.json,vision_bundle.cjs,wasm/**/*}"]
  }
};

export default nextConfig;
