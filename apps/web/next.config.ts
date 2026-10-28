import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import "@repo/env/server";
import {
  assertHarnessEnvironment,
  isHarnessRequested,
} from "./test-harness/user-flows-e2e/guard.mjs";

const nextConfig: NextConfig = {
  // Clerk's proxy rewrites 127.0.0.1 to localhost; keep the incoming host
  // intact so the rewrite does not proxy its own request back into a loop.
  skipProxyUrlNormalize: true,
};

if (isHarnessRequested(process.env)) {
  assertHarnessEnvironment(process.env);
  const clerkClient = fileURLToPath(
    new URL("./test-harness/user-flows-e2e/clerk-client.tsx", import.meta.url),
  );
  const clerkServer = fileURLToPath(
    new URL("./test-harness/user-flows-e2e/clerk-server.ts", import.meta.url),
  );
  nextConfig.webpack = (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      "@clerk/nextjs$": clerkClient,
      "@clerk/nextjs/server$": clerkServer,
    };
    return config;
  };
}

export default nextConfig;
