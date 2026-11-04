import { access, chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { clerkSetup } from '@clerk/testing/playwright'
import { createClerkClient } from '@clerk/backend'
import { test as setup } from '@playwright/test'
import { loadAppEnvironment } from '../scripts/env.mjs'

setup.describe.configure({ mode: 'serial' })

async function persistManifest(users) {
	const privateDir = resolve(process.cwd(), '.private')
	await mkdir(privateDir, { recursive: true, mode: 0o700 })
	const manifestPath = resolve(privateDir, 'clerk-users.json')
	const tempPath = `${manifestPath}.tmp`
	await writeFile(tempPath, JSON.stringify({ users }), { mode: 0o600 })
	await chmod(privateDir, 0o700)
	await chmod(tempPath, 0o600)
	await rename(tempPath, manifestPath)
}

async function assertNoPendingManifest() {
	const manifestPath = resolve(process.cwd(), '.private/clerk-users.json')
	try {
		await access(manifestPath)
		throw new Error('A prior private Clerk fixture manifest still exists; its exact-owned resources must be cleaned before creating new fixtures.')
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error
	}
}

async function deleteOwnedUserResources(clerk, user) {
	if (user.organizationId !== undefined && user.organizationId !== null) {
		if (typeof user.organizationId !== 'string' || user.organizationOwnerId !== user.userId) return false
		try {
			await clerk.organizations.deleteOrganization(user.organizationId)
		} catch (error) {
			if (error?.status !== 404) return false
		}
	}
	if (typeof user.sessionId === 'string') {
		try {
			await clerk.sessions.revokeSession(user.sessionId)
		} catch {
		}
	}
	try {
		await clerk.users.deleteUser(user.userId)
		return true
	} catch (error) {
		return error?.status === 404
	}
}

// Reserved selectors stay unprovisioned while the invitation lifecycle test is skipped.
const activePurposes = [
	'identity-lifecycle-owner',
	'identity-isolation-owner',
	'identity-isolation-outsider',
	'identity-domain-reads-owner',
	'brand-profile-isolation-owner',
	'brand-knowledge-owner',
]
// Reserved, intentionally unprovisioned: identity-membership-owner and identity-membership-member.

setup('prepare isolated Clerk test authentication', async () => {
	await assertNoPendingManifest()
	loadAppEnvironment()
	await clerkSetup()
	const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
	const runId = randomUUID().replaceAll('-', '').slice(0, 24)
	const fixtureEmails = activePurposes.map((_, index) =>
		`slowlane-${index}-${runId}+clerk_test@example.com`,
	)
	if (
		fixtureEmails.some((email) => Buffer.byteLength(email.split('@')[0], 'utf8') > 64) ||
		new Set(fixtureEmails).size !== activePurposes.length
	) {
		throw new Error('Synthetic Clerk TEST email local parts must be unique and at most 64 bytes.')
	}
	const users = []
	try {
		for (const [index, purpose] of activePurposes.entries()) {
			const email = fixtureEmails[index]
			const password = `E2e-${randomUUID()}-Aa9!`
			const user = await clerk.users.createUser({
				emailAddress: [email],
				emailAddressIdentificationStatus: ['verified'],
				password,
				firstName: 'Slowlane',
				lastName: `Synthetic ${purpose}`,
			})
			const record = {
				purpose,
				role: purpose.endsWith('outsider') ? 'outsider' : 'owner',
				userId: user.id,
				sessionId: null,
				email,
				password,
				organizationId: null,
				organizationOwnerId: user.id,
				organizationName: `Slowlane E2E ${purpose} ${runId.slice(0, 8)}`,
			}
			users.push(record)
			await persistManifest(users)
			const organization = await clerk.organizations.createOrganization({
				name: record.organizationName,
				createdBy: user.id,
			})
			record.organizationId = organization.id
			await persistManifest(users)
			if (organization.createdBy && organization.createdBy !== user.id) {
				throw new Error('Clerk did not record the synthetic user as organization creator.')
			}
			const session = await clerk.sessions.createSession({ userId: user.id })
			record.sessionId = session.id
			await persistManifest(users)
			const token = await clerk.sessions.getToken(session.id)
			if (!token?.jwt) throw new Error('Clerk failed to mint a session token.')
		}
		console.log(`Prepared ${users.length} purpose-labelled synthetic Clerk TEST users, their owned test organizations and short-lived sessions in ignored private state.`)
	} catch (error) {
		const remaining = []
		for (const user of users) {
			if (!(await deleteOwnedUserResources(clerk, user))) remaining.push(user)
		}
		const manifestPath = resolve(process.cwd(), '.private/clerk-users.json')
		if (remaining.length) {
			await persistManifest(remaining)
			throw new Error('Clerk setup failed; remaining synthetic TEST user IDs are retained in private state for cleanup retry.')
		}
		await rm(manifestPath, { force: true })
		throw error
	}
})
