import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../ops/database-trust.mjs", import.meta.url),
);
const preload = `--import=data:text/javascript;base64,${source.toString("base64")}`;
console.log([process.env.NODE_OPTIONS, preload].filter(Boolean).join(" "));
