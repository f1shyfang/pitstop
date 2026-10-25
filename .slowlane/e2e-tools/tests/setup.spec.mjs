import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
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

setup('prepare isolated Clerk test authentication', async () => {
	loadAppEnvironment()
	await clerkSetup()
	const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
	const runId = randomUUID().replaceAll('-', '').slice(0, 24)
	const users = []
	try {
		for (const role of ['owner', 'other']) {
			const email = `slowlane-e2e-${role}-${runId}+clerk_test@example.com`
			const password = `E2e-${randomUUID()}-Aa9!`
			const user = await clerk.users.createUser({
				emailAddress: [email],
				emailAddressIdentificationStatus: ['verified'],
				password,
				firstName: 'Slowlane',
				lastName: `Synthetic ${role}`,
			})
			const record = { role, userId: user.id, sessionId: null, email, password }
			users.push(record)
			await persistManifest(users)
			const session = await clerk.sessions.createSession({ userId: user.id })
			record.sessionId = session.id
			await persistManifest(users)
			const token = await clerk.sessions.getToken(session.id)
			if (!token?.jwt) throw new Error('Clerk failed to mint a session token.')
		}
		console.log('Prepared two synthetic Clerk TEST users and short-lived sessions in ignored private state.')
	} catch (error) {
		const remaining = []
		for (const user of users) {
			if (user.sessionId) await clerk.sessions.revokeSession(user.sessionId).catch(() => undefined)
			try {
				await clerk.users.deleteUser(user.userId)
			} catch (deleteError) {
				if (deleteError?.status !== 404) remaining.push(user)
			}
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
