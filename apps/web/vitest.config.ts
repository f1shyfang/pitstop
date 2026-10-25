import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@": resolve(fileURLToPath(new URL(".", import.meta.url)), "src"),
			"server-only": resolve(
				fileURLToPath(new URL(".", import.meta.url)),
				"src/test/server-only.ts",
			),
		},
	},
	test: {
		environment: "node",
		include: ["src/**/*.test.ts"],
		passWithNoTests: true,
	},
});
