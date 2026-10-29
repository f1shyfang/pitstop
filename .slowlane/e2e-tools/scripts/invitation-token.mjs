import { createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { assertRunnerOwnership } from './runner-attestation.mjs'

const databaseUrl = 'postgresql://mf@localhost:5432/test_slowlane_backend_20261025'

function attestOwnedTestRunner() {
	const cwd = process.cwd()
	const attestation = JSON.parse(requireText(resolve(cwd, '.private/runtime-attestation.json')))
	if (attestation.database !== 'test_slowlane_backend_20261025') {
		throw new Error('Invitation token reconstruction requires the isolated local E2E database.')
	}
	try {
		process.kill(attestation.pid, 0)
	} catch {
		throw new Error('Invitation token reconstruction requires the active owned E2E runner.')
	}
	const processCommand = execFileSync('ps', ['-p', String(attestation.pid), '-o', 'command='], { encoding: 'utf8' }).trim()
	assertRunnerOwnership(attestation, { cwd, processCommand })
	const parsed = new URL(databaseUrl)
	if (parsed.hostname !== 'localhost' || parsed.port !== '5432' || parsed.pathname !== '/test_slowlane_backend_20261025') {
		throw new Error('Invitation token reconstruction database target is not the isolated local E2E database.')
	}
	return attestation
}

function requireText(path) {
	return readFileSync(path, 'utf8')
}

/** Read exactly one newly-created invitation's nonce/key ID and derive its token in memory. */
export async function reconstructOwnedInvitationToken({ invitationId, workspaceId, creatorUserId, email }) {
	const attestation = attestOwnedTestRunner()
	const keyPath = resolve(process.cwd(), `.private/invitation-signing-key-${attestation.pid}.json`)
	const keyStat = await stat(keyPath)
	if ((keyStat.mode & 0o077) !== 0) throw new Error('The local invitation signing key must remain private (mode 0600).')
	const keyring = JSON.parse(await readFile(keyPath, 'utf8'))
	if (typeof keyring.keyId !== 'string' || typeof keyring.key !== 'string' || Buffer.from(keyring.key, 'base64url').length < 32) {
		throw new Error('The local invitation signing key is invalid.')
	}
	const sql = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5 })
	try {
		const [database] = await sql`select current_database() as name`
		if (database?.name !== 'test_slowlane_backend_20261025') {
			throw new Error('Invitation token reconstruction connected to an unexpected database.')
		}
		const rows = await sql`
			select id, key_id, nonce
			from identity_invitations
			where id = ${invitationId}::uuid
			  and workspace_id = ${workspaceId}::uuid
			  and created_by = ${creatorUserId}::uuid
			  and email = ${email}
			  and status = 'pending'
			limit 1
		`
		const row = rows[0]
		if (!row || row.key_id !== keyring.keyId || typeof row.nonce !== 'string') {
			throw new Error('The created invitation is unavailable for local token reconstruction.')
		}
		const secret = createHmac('sha256', Buffer.from(keyring.key, 'base64url'))
			.update(`slowlane-invite-v1|${row.id}|${row.nonce}`)
			.digest('base64url')
		return `v1.${row.key_id}.${row.id}.${secret}`
	} finally {
		await sql.end({ timeout: 5 })
	}
}
