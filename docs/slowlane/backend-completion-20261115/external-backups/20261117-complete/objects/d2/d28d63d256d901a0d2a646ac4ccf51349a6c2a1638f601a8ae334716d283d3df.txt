import { resolve } from 'node:path'

export function assertRunnerOwnership(attestation, { cwd, processCommand }) {
	const origin = 'http://127.0.0.1:3200'
	const expectedScript = resolve(cwd, 'scripts/start-app.mjs')
	if (
		attestation.origin !== origin ||
		attestation.database !== 'test_slowlane_backend_20261025' ||
		attestation.host !== '127.0.0.1' ||
		attestation.port !== 3200 ||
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
