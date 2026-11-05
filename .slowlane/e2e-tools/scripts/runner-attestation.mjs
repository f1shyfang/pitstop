import { runnerTarget, runnerStartupPath } from './runner-target.mjs'

export function assertRunnerOwnership(attestation, { cwd, processCommand }) {
	const expectedScript = runnerStartupPath(cwd)
	if (
		attestation.origin !== runnerTarget.origin ||
		attestation.database !== runnerTarget.database ||
		String(attestation.databaseOid) !== runnerTarget.databaseOid ||
		attestation.databaseHost !== runnerTarget.host ||
		attestation.databasePort !== runnerTarget.port ||
		attestation.host !== runnerTarget.appHost ||
		attestation.port !== runnerTarget.appPort ||
		!Number.isInteger(attestation.pid) ||
		attestation.pid <= 0
	) {
		throw new Error('Runner attestation does not match the required local origin and isolated test database.')
	}
	if (typeof processCommand !== 'string' || !processCommand.includes(expectedScript)) {
		throw new Error('The loopback server is not owned by this private E2E runner.')
	}
	return true
}
