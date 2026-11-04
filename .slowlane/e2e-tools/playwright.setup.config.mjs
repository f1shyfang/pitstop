import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
	testDir: './tests',
	testMatch: '**/setup.spec.mjs',
	fullyParallel: false,
	workers: 1,
	retries: 0,
	timeout: 45_000,
	globalTimeout: 3 * 60_000,
	globalTeardown: './scripts/cleanup.mjs',
	reporter: [['line']],
	use: {
		...devices['Desktop Chrome'],
		browserName: 'chromium',
		headless: true,
		trace: 'off',
		screenshot: 'only-on-failure',
		video: 'off',
	},
})
