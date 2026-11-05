import assert from 'node:assert/strict'
import test from 'node:test'
import { assertRunnerDatabaseTarget, runnerDatabaseUrl, runnerTarget } from './runner-target.mjs'
import { assertRunnerOwnership } from './runner-attestation.mjs'

test('accepts only the dedicated loopback PostgreSQL target identity', () => {
	assert.equal(assertRunnerDatabaseTarget(runnerDatabaseUrl(), runnerTarget.database, runnerTarget.databaseOid), true)
	for (const [url, name, oid] of [
		['postgresql://backend_test@localhost:55484/slowlane_identity_browser_20261105', runnerTarget.database, runnerTarget.databaseOid],
		['postgresql://backend_test@127.0.0.1:5432/slowlane_identity_browser_20261105', runnerTarget.database, runnerTarget.databaseOid],
	['postgresql://backend_test@127.0.0.1:55484/postgres', runnerTarget.database, runnerTarget.databaseOid],
		[runnerDatabaseUrl(), runnerTarget.database, '1'],
	]) {
		assert.throws(() => assertRunnerDatabaseTarget(url, name, oid), /dedicated loopback database name, port, and OID/u)
	}
})

test('runner attestation binds database and owned loopback app process', () => {
	const attestation = {
		origin: runnerTarget.origin,
		database: runnerTarget.database,
		databaseOid: runnerTarget.databaseOid,
		databaseHost: runnerTarget.host,
		databasePort: runnerTarget.port,
		host: runnerTarget.appHost,
		port: runnerTarget.appPort,
		pid: 42,
	}
	assert.equal(assertRunnerOwnership(attestation, {
		cwd: '/private/harness',
		processCommand: 'node /private/harness/scripts/start-app.mjs',
	}), true)
	assert.throws(() => assertRunnerOwnership({ ...attestation, databaseOid: '1' }, {
		cwd: '/private/harness', processCommand: 'node /private/harness/scripts/start-app.mjs',
	}), /required local origin and isolated test database/u)
	assert.throws(() => assertRunnerOwnership(attestation, {
		cwd: '/private/harness', processCommand: 'node unrelated.mjs',
	}), /not owned by this private E2E runner/u)
})
