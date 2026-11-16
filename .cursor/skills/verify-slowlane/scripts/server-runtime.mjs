#!/usr/bin/env node
import { registerHooks } from "node:module";

// Standalone producer checks run outside Next's server compiler. The optional
// Clerk adapter verifies the real browser JWT through the backend SDK; it never
// manufactures an Actor. Normal app/browser request authentication is unchanged.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "@clerk/nextjs/server" &&
      process.env.VERIFY_PRODUCER_SESSION_TOKEN
    )
      return {
        url: new URL("./producer-clerk-session.mjs", import.meta.url).href,
        shortCircuit: true,
      };
    if (specifier === "server-only") {
      return {
        url: "data:text/javascript,export%20%7B%7D",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
