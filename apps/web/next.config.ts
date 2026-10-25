import type { NextConfig } from "next";
import "@repo/env/server";

const nextConfig: NextConfig = {
  // Clerk's proxy rewrites 127.0.0.1 to localhost; keep the incoming host
  // intact so the rewrite does not proxy its own request back into a loop.
  skipProxyUrlNormalize: true,
};

export default nextConfig;
