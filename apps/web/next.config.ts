import type { NextConfig } from "next";
import "@repo/env/server";

const nextConfig: NextConfig = {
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
