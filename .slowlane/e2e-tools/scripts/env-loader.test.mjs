import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAppEnvironment } from './env.mjs'

const harnessDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const envKeys = [
	'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY',
	'CLERK_SECRET_KEY',
	'CLERK_PUBLISHABLE_KEY',
	'DATABASE_URL',
	'DATABASE_URL_UNPOOLED',
	'APP_ORIGIN',
	'PROVISIONING_SUPPLIER_BASE_URL',
	'PROVISIONING_SUPPLIER_API_KEY',
	'SLOWLANE_E2E_CLERK_ENV_FILE',
]

function withIsolatedEnvironment(overrides, run) {
	const saved = new Map(envKeys.map((key) => [key, {
		present: Object.hasOwn(process.env, key),
		value: process.env[key],
	}]))
	for (const key of envKeys) delete process.env[key]
	Object.assign(process.env, overrides)
	try {
		return run()
	} finally {
		for (const key of envKeys) {
			const prior = saved.get(key)
			if (prior.present) process.env[key] = prior.value
			else delete process.env[key]
		}
	}
}

test('rejects a different physical cwd before reading env data or mutating process env', () => {
	const priorCwd = process.cwd()
	const outsideDirectory = mkdtempSync(join(tmpdir(), 'slowlane-env-guard-'))
	const hadSentinel = Object.hasOwn(process.env, 'SLOWLANE_ENV_GUARD_SENTINEL')
	const priorSentinel = process.env.SLOWLANE_ENV_GUARD_SENTINEL
	try {
		withIsolatedEnvironment({ SLOWLANE_ENV_GUARD_SENTINEL: 'unchanged' }, () => {
			process.chdir(outsideDirectory)
			let readCount = 0
			assert.throws(
				() => loadAppEnvironment({ readFile: () => { readCount += 1; return '' } }),
				/Run the E2E environment loader from its private harness directory/u,
			)
			assert.equal(readCount, 0)
			assert.equal(process.env.SLOWLANE_ENV_GUARD_SENTINEL, 'unchanged')
			for (const key of envKeys) assert.equal(Object.hasOwn(process.env, key), false)
		})
	} finally {
		process.chdir(priorCwd)
		rmSync(outsideDirectory, { recursive: true, force: true })
		if (hadSentinel) process.env.SLOWLANE_ENV_GUARD_SENTINEL = priorSentinel
		else delete process.env.SLOWLANE_ENV_GUARD_SENTINEL
	}
})

test('loads only Clerk TEST keys from an explicit env file and preserves existing env values', () => {
	const priorCwd = process.cwd()
	process.chdir(harnessDirectory)
	try {
		withIsolatedEnvironment({
			DATABASE_URL: 'already-configured-db-url',
			SLOWLANE_E2E_CLERK_ENV_FILE: '/private/test-clerk.env',
			PROVISIONING_SUPPLIER_BASE_URL: '',
			PROVISIONING_SUPPLIER_API_KEY: '',
		}, () => {
			let readCount = 0
			const readFile = (path, encoding) => {
				readCount += 1
				assert.equal(path, '/private/test-clerk.env')
				assert.equal(encoding, 'utf8')
				return [
					'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_fixture',
					'CLERK_SECRET_KEY=sk_test_fixture',
					'DATABASE_URL=from-env-file-db-url',
					'DATABASE_URL_UNPOOLED=from-env-file-unpooled-url',
					'APP_ORIGIN=http://example.test',
					'PAYMENTS_SECRET_KEY=sk_live_fixture_must_not_load',
					'UNRELATED_API_TOKEN=fixture-must-not-load',
					'PROVISIONING_SUPPLIER_BASE_URL=https://should-not-overwrite.example',
					'PROVISIONING_SUPPLIER_API_KEY=should-not-overwrite',
				].join('\n')
			}

			loadAppEnvironment({ readFile })
			assert.equal(readCount, 1)
			assert.equal(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.startsWith('pk_test_'), true)
			assert.equal(process.env.CLERK_SECRET_KEY.startsWith('sk_test_'), true)
			assert.equal(process.env.CLERK_PUBLISHABLE_KEY.startsWith('pk_test_'), true)
			assert.equal(process.env.DATABASE_URL, 'already-configured-db-url')
			assert.equal(Object.hasOwn(process.env, 'DATABASE_URL_UNPOOLED'), false)
			assert.equal(Object.hasOwn(process.env, 'APP_ORIGIN'), false)
			assert.equal(Object.hasOwn(process.env, 'PAYMENTS_SECRET_KEY'), false)
			assert.equal(Object.hasOwn(process.env, 'UNRELATED_API_TOKEN'), false)
			assert.equal(process.env.PROVISIONING_SUPPLIER_BASE_URL, '')
			assert.equal(process.env.PROVISIONING_SUPPLIER_API_KEY, '')
		})
	} finally {
		process.chdir(priorCwd)
	}
})
