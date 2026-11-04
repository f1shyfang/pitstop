import { readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const modulePath = realpathSync(fileURLToPath(import.meta.url))
const harnessDirectory = realpathSync(resolve(dirname(modulePath), '..'))
const defaultEnvFile = resolve(harnessDirectory, '../../apps/web/.env.local')

function assertHarnessWorkingDirectory() {
	if (realpathSync(process.cwd()) !== harnessDirectory) {
		throw new Error('Run the E2E environment loader from its private harness directory.')
	}
}

export function loadAppEnvironment({ readFile = readFileSync } = {}) {
	assertHarnessWorkingDirectory()
	const explicitClerkEnvFile = Boolean(process.env.SLOWLANE_E2E_CLERK_ENV_FILE)
	const envFile = process.env.SLOWLANE_E2E_CLERK_ENV_FILE || defaultEnvFile
	const allowedKeys = explicitClerkEnvFile
		? new Set(['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY'])
		: null
	try {
		const contents = readFile(envFile, 'utf8')
		for (const line of contents.split(/\r?\n/u)) {
			const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/u)
			if (!match || (allowedKeys && !allowedKeys.has(match[1])) || Object.hasOwn(process.env, match[1])) continue
			let value = match[2]
			if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
				value = value.slice(1, -1)
			}
			process.env[match[1]] = value
		}
	} catch {
		throw new Error('Could not read apps/web/.env.local; E2E requires the existing Clerk TEST instance configuration.')
	}
	const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
	const secretKey = process.env.CLERK_SECRET_KEY
	if (!publishableKey?.startsWith('pk_test_') || !secretKey?.startsWith('sk_test_')) {
		throw new Error('E2E requires Clerk test-instance keys (pk_test_* and sk_test_*).')
	}
	process.env.CLERK_PUBLISHABLE_KEY = publishableKey
	process.env.CLERK_SECRET_KEY = secretKey
}
