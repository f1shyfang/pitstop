import { randomUUID } from 'node:crypto'
import { createClerkClient } from '@clerk/backend'
import { loadAppEnvironment } from './env.mjs'

loadAppEnvironment()
const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
const email = `slowlane-e2e-${randomUUID()}@example.com`
let userId
let sessionId

try {
	const user = await clerk.users.createUser({
		emailAddress: [email],
		emailAddressIdentificationStatus: ['verified'],
		password: `E2e-${randomUUID()}-Aa9!`,
		firstName: 'Slowlane',
		lastName: 'E2E Synthetic',
	})
	userId = user.id
	const session = await clerk.sessions.createSession({ userId })
	sessionId = session.id
	const token = await clerk.sessions.getToken(sessionId)
	if (!token?.jwt?.startsWith('eyJ')) throw new Error('Clerk did not return a session JWT.')
	console.log('Clerk TEST auth check passed: created one synthetic test user, activated one session, and minted a short-lived session token.')
} finally {
	if (sessionId) await clerk.sessions.revokeSession(sessionId).catch(() => undefined)
	if (userId) {
		try {
			await clerk.users.deleteUser(userId)
		} catch (error) {
			if (error?.status !== 404) {
				throw new Error('Could not confirm cleanup of the synthetic Clerk TEST user; inspect Clerk TEST users for the slowlane-e2e prefix.')
			}
		}
	}
}
