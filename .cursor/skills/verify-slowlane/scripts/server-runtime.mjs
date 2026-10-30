#!/usr/bin/env node
import { registerHooks } from "node:module";

// Standalone producer checks run outside Next's server compiler. Only the marker
// package is replaced; production modules and authorization execute unchanged.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return {
        url: "data:text/javascript,export%20%7B%7D",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
