import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createClerkClient } from '@clerk/backend'
import { loadAppEnvironment } from './env.mjs'

export default async function cleanup() {
	const manifestPath = resolve(process.cwd(), '.private/clerk-users.json')
	let users
	try {
		users = JSON.parse(await readFile(manifestPath, 'utf8')).users
	} catch {
		return
	}
	const initialCount = users.length

	loadAppEnvironment()
	const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
	let failed = 0
	for (const user of [...users]) {
		if (typeof user.userId !== 'string') {
			failed += 1
			continue
		}
		if (user.organizationId !== undefined && user.organizationId !== null) {
			if (typeof user.organizationId !== 'string' || user.organizationOwnerId !== user.userId) {
				failed += 1
				continue
			}
			try {
				await clerk.organizations.deleteOrganization(user.organizationId)
			} catch (error) {
				if (error?.status !== 404) {
					failed += 1
					continue
				}
			}
		}
		if (typeof user.sessionId === 'string') {
			try {
				await clerk.sessions.revokeSession(user.sessionId)
			} catch {
				// Deleting the user also revokes every session; continue to the owned user cleanup.
			}
		}
		try {
			await clerk.users.deleteUser(user.userId)
		} catch (error) {
			if (error?.status !== 404) {
				failed += 1
				continue
			}
		}
		users = users.filter((remaining) => remaining.userId !== user.userId)
		const tempPath = `${manifestPath}.tmp`
		await writeFile(tempPath, JSON.stringify({ users }), { mode: 0o600 })
		await chmod(tempPath, 0o600)
		await rename(tempPath, manifestPath)
		users = JSON.parse(await readFile(manifestPath, 'utf8')).users
	}
	if (failed) throw new Error(`Could not confirm cleanup for ${failed} synthetic Clerk TEST users; private manifest retained for retry.`)
	await rm(manifestPath, { force: true })
	console.log(`Cleaned up ${initialCount} synthetic Clerk TEST users, owned organizations and their sessions.`)
}
