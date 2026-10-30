import type { NextConfig } from "next";
import "@repo/env/server";

const nextConfig: NextConfig = {
  // Clerk's proxy rewrites 127.0.0.1 to localhost; keep the incoming host
  // intact so the rewrite does not proxy its own request back into a loop.
  skipProxyUrlNormalize: true,
  async redirects() {
    if (process.env.VERCEL_ENV !== "production") return [];

    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: ".*\\.vercel\\.app" }],
        destination: "https://slowlane.michaelfeng.me/:path*",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
