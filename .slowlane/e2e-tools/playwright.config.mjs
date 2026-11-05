import { defineConfig, devices } from '@playwright/test'

const { readFileSync } = await import('node:fs')
const { execFileSync } = await import('node:child_process')
const { assertRunnerOwnership } = await import('./scripts/runner-attestation.mjs')
const baseURL = 'http://127.0.0.1:3200'
if (process.env.E2E_BASE_URL && process.env.E2E_BASE_URL !== baseURL) {
	throw new Error('E2E_BASE_URL must be the runner-owned loopback origin http://127.0.0.1:3200.')
}
let attestation
try {
	attestation = JSON.parse(readFileSync(new URL('./.private/runtime-attestation.json', import.meta.url), 'utf8'))
} catch {
	throw new Error('No runner attestation found. Start this harness with `npm run app:start` before running Playwright journeys.')
}
try {
	process.kill(attestation.pid, 0)
} catch {
	throw new Error('The runner-owned local app process is not active; start it with `npm run app:start`.')
}
try {
	const runnerCommand = execFileSync('ps', ['-p', String(attestation.pid), '-o', 'command='], { encoding: 'utf8' }).trim()
	assertRunnerOwnership(attestation, { cwd: process.cwd(), processCommand: runnerCommand })
} catch {
	throw new Error('Could not verify this harness owns the active app process; start it with `npm run app:start`.')
}

export default defineConfig({
	testDir: './tests',
	testMatch: '**/*.spec.mjs',
	globalTeardown: './scripts/cleanup.mjs',
	fullyParallel: false,
	workers: 1,
	retries: 0,
	forbidOnly: Boolean(process.env.CI),
	timeout: 45_000,
	globalTimeout: 8 * 60_000,
	reporter: [['line'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
	use: {
		baseURL,
		...devices['Desktop Chrome'],
		browserName: 'chromium',
		headless: true,
		ignoreHTTPSErrors: false,
		trace: 'off',
		screenshot: 'only-on-failure',
		video: 'off',
	},
	projects: [
		{
			name: 'clerk-setup',
			testMatch: '**/setup.spec.mjs',
		},
		{
			name: 'identity-smoke',
			dependencies: ['clerk-setup'],
			testMatch: '**/identity.spec.mjs',
		},
	],
})
