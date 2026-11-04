import { resolve } from 'node:path'

// This target was created for this exact verification run on the dedicated
// loopback PostgreSQL 17 instance. Keep the name and OID coupled so an old or
// replaced database cannot be silently reused.
export const runnerTarget = Object.freeze({
	host: '127.0.0.1',
	port: 55484,
	database: 'slowlane_identity_browser_20261105',
	databaseOid: '31226',
	username: 'backend_test',
	origin: 'http://127.0.0.1:3200',
	appHost: '127.0.0.1',
	appPort: 3200,
})

export function runnerDatabaseUrl() {
	return `postgresql://${runnerTarget.username}@${runnerTarget.host}:${runnerTarget.port}/${runnerTarget.database}`
}

export function assertRunnerDatabaseTarget(url, database, oid) {
	const parsed = new URL(url)
	if (
		parsed.protocol !== 'postgresql:' ||
		parsed.hostname !== runnerTarget.host ||
		parsed.port !== String(runnerTarget.port) ||
		parsed.pathname !== `/${runnerTarget.database}` ||
		parsed.search || parsed.hash || parsed.username !== runnerTarget.username || parsed.password ||
		database !== runnerTarget.database || String(oid) !== runnerTarget.databaseOid
	) {
		throw new Error('Runner database target does not match the dedicated loopback database name, port, and OID.')
	}
	return true
}

export function runnerStartupPath(cwd) {
	return resolve(cwd, 'scripts/start-app.mjs')
}
