import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const envFile = resolve(process.cwd(), '../../apps/web/.env.local')

export function loadAppEnvironment() {
	try {
		const contents = readFileSync(envFile, 'utf8')
		for (const line of contents.split(/\r?\n/u)) {
			const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/u)
			if (!match || Object.hasOwn(process.env, match[1])) continue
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
