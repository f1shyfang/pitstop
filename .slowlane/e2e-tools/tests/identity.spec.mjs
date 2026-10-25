import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import { loadAppEnvironment } from '../scripts/env.mjs'
import { reconstructOwnedInvitationToken } from '../scripts/invitation-token.mjs'

test.describe.configure({ mode: 'serial' })

async function users() {
	return JSON.parse(await readFile(resolve(process.cwd(), '.private/clerk-users.json'), 'utf8')).users
}

async function signIn(page, user) {
	loadAppEnvironment()
	await setupClerkTestingToken({ page })
	await page.goto('/sign-in')
	const email = page.getByRole('textbox', { name: /email address/i })
	await email.fill(user.email)
	await page.getByRole('button', { name: 'Continue', exact: true }).click()
	await page.getByRole('textbox', { name: /password/i }).fill(user.password)
	await page.getByRole('button', { name: /^(?:Continue|Sign in)$/i }).click()
	const verificationCode = page.getByRole('textbox', { name: 'Enter verification code', exact: true })
	const organizationOption = user.organizationName
		? page.getByText(user.organizationName, { exact: true })
		: null
	const signedInOrOwnOrganizationVisible = async () => {
		const signedIn = !page.url().includes('/sign-in')
		const ownOrganizationVisible = organizationOption
			? await organizationOption.isVisible().catch(() => false)
			: false
		return signedIn || ownOrganizationVisible
	}
	await expect.poll(async () => {
		return await signedInOrOwnOrganizationVisible() || await verificationCode.isVisible().catch(() => false)
	}, { timeout: 25_000 }).toBe(true)
	if (await verificationCode.isVisible().catch(() => false)) {
		if (!user.email.includes('+clerk_test@')) {
			throw new Error('The fixed Clerk test verification code is allowed only for +clerk_test synthetic users.')
		}
		// Clerk auto-submits this six-digit test code when the final digit is entered.
		await verificationCode.fill('424242')
	}
	await expect.poll(signedInOrOwnOrganizationVisible, { timeout: 25_000 }).toBe(true)
	if (page.url().includes('/sign-in')) {
		if (!user.organizationId || !user.organizationName) {
			throw new Error('The Clerk organization task requires this synthetic user’s recorded test organization.')
		}
		// Select only the unique organization created and journaled for this user.
		await organizationOption.click()
	}
	await expect.poll(() => page.url(), { timeout: 25_000 }).not.toContain('/sign-in')
}

async function browserApi(page, path, { method = 'GET', data } = {}) {
	return page.evaluate(async ({ path, method, data }) => {
		const response = await fetch(path, {
			method,
			credentials: 'same-origin',
			cache: 'no-store',
			headers: {
				accept: 'application/json',
				...(data === undefined ? {} : { 'content-type': 'application/json' }),
			},
			...(data === undefined ? {} : { body: JSON.stringify(data) }),
		})
		return { status: response.status, body: await response.json() }
	}, { path, method, data })
}

async function expectOk(response, label) {
	expect(response.status, `${label}: ${JSON.stringify(response.body.error ?? response.body)}`).toBeLessThan(300)
	return response.body.data
}

test('bootstrap, workspace lifecycle, selection, persisted preferences, and signout', async ({ page }) => {
	const [owner] = await users()
	await signIn(page, owner)

	// A brand-new actor has no selected workspace yet. Create the first one
	// through the signed-in app UI before exercising the API lifecycle below.
	const firstWorkspaceName = `E2E first workspace ${crypto.randomUUID().slice(0, 8)}`
	await page.goto('/settings/workspaces')
	const workspacesSection = page.locator('section').filter({
		has: page.getByRole('heading', { name: 'Your workspaces', exact: true }),
	})
	await page.getByRole('button', { name: 'New workspace', exact: true }).click()
	await page.getByRole('textbox', { name: 'Name', exact: true }).fill(firstWorkspaceName)
	await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
	await expect(workspacesSection.getByText(firstWorkspaceName, { exact: true })).toBeVisible()
	await expect(workspacesSection.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()
	const listedWorkspaces = await expectOk(await browserApi(page, '/api/identity/workspaces'), 'list initial workspace')
	expect(listedWorkspaces.items.some((item) => item.name === firstWorkspaceName && item.role === 'owner')).toBe(true)

	const bootstrap = await expectOk(await browserApi(page, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'bootstrap')
	expect(bootstrap.actor.id).toBeTruthy()

	const operationId = crypto.randomUUID()
	const created = await expectOk(await browserApi(page, '/api/identity/workspaces', {
		method: 'POST', data: { name: `E2E workspace ${operationId.slice(0, 8)}`, operationId },
	}), 'create workspace')
	const workspace = created.workspace
	expect(workspace.role).toBe('owner')

	const selected = await expectOk(await browserApi(page, '/api/identity/me/preferences', {
		method: 'PATCH', data: { version: bootstrap.preferenceVersion, selectedWorkspaceId: workspace.id },
	}), 'select workspace')
	expect(selected.preferences.selectedWorkspaceId).toBe(workspace.id)

	const initial = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}`), 'read workspace')
	const renamed = `Renamed ${operationId.slice(0, 8)}`
	const updated = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}`, {
		method: 'PATCH', data: { name: renamed, version: initial.version },
	}), 'rename workspace')
	expect(updated.workspace.name).toBe(renamed)

	const prefs = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`), 'read preferences')
	const saved = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`, {
		method: 'PATCH', data: { workspaceVersion: prefs.workspace.version, language: 'French' },
	}), 'save preferences')
	expect(saved.workspace.language).toBe('French')
	const immediatelyReloaded = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`), 'reread preferences')
	expect(immediatelyReloaded.workspace.language).toBe('French')
	await page.reload()
	const afterNavigation = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`), 'reread after navigation')
	expect(afterNavigation.workspace.language).toBe('French')

	await page.goto('/settings/account')
	await page.getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect.poll(async () => (await browserApi(page, '/api/identity/me')).status).toBe(401)
})

test('a separate signed-in actor cannot read or rename another actor workspace', async ({ browser }) => {
	const [owner, other] = await users()
	const ownerContext = await browser.newContext()
	const ownerPage = await ownerContext.newPage()
	await signIn(ownerPage, owner)
	await expectOk(await browserApi(ownerPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'owner bootstrap')
	const operationId = crypto.randomUUID()
	const created = await expectOk(await browserApi(ownerPage, '/api/identity/workspaces', {
		method: 'POST', data: { name: `Isolation ${operationId.slice(0, 8)}`, operationId },
	}), 'create isolation workspace')
	const workspaceId = created.workspace.id

	const otherContext = await browser.newContext()
	const otherPage = await otherContext.newPage()
	await signIn(otherPage, other)
	await expectOk(await browserApi(otherPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'other bootstrap')
	const read = await browserApi(otherPage, `/api/identity/workspaces/${workspaceId}`)
	const rename = await browserApi(otherPage, `/api/identity/workspaces/${workspaceId}`, {
		method: 'PATCH', data: { name: 'Unauthorized', version: 1 },
	})
	expect(read.status).toBe(404)
	expect(rename.status).toBe(404)
	await ownerContext.close()
	await otherContext.close()
})

test('owner invites a verified member, member access is limited, and owner revocation takes effect', async ({ browser }) => {
	const [owner, member] = await users()
	const ownerContext = await browser.newContext()
	const ownerPage = await ownerContext.newPage()
	await signIn(ownerPage, owner)
	const ownerBootstrap = await expectOk(await browserApi(ownerPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'owner bootstrap')
	const operationId = crypto.randomUUID()
	const created = await expectOk(await browserApi(ownerPage, '/api/identity/workspaces', {
		method: 'POST', data: { name: `Membership ${operationId.slice(0, 8)}`, operationId },
	}), 'create membership workspace')
	const workspaceId = created.workspace.id
	const invitationResult = await expectOk(await browserApi(ownerPage, `/api/identity/workspaces/${workspaceId}/invitations`, {
		method: 'POST', data: { email: member.email },
	}), 'create invitation')
	expect(invitationResult.outcome).toBe('created')
	expect(invitationResult.invitation.email).toBe(member.email)
	expect(invitationResult.invitation.deliveryStatus).toBe('unavailable')
	const token = await reconstructOwnedInvitationToken({
		invitationId: invitationResult.invitation.id,
		workspaceId,
		creatorUserId: ownerBootstrap.actor.id,
		email: member.email,
	})

	const memberContext = await browser.newContext()
	const memberPage = await memberContext.newPage()
	await signIn(memberPage, member)
	const memberBootstrap = await expectOk(await browserApi(memberPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'member bootstrap')
	const acceptance = await expectOk(await browserApi(memberPage, '/api/identity/invitations/accept', {
		method: 'POST', data: { token },
	}), 'accept invitation')
	expect(acceptance).toMatchObject({ workspaceId, outcome: 'joined', membershipActive: true })

	const memberWorkspace = await expectOk(await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`), 'member read workspace')
	expect(memberWorkspace.workspace.role).toBe('member')
	const memberRename = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`, {
		method: 'PATCH', data: { name: 'Unauthorized member rename', version: memberWorkspace.version },
	})
	expect(memberRename.status).toBe(403)
	expect(memberRename.body.error.code).toBe('FORBIDDEN')
	const memberTransfer = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}/transfer`, {
		method: 'POST', data: { targetUserId: ownerBootstrap.actor.id, version: memberWorkspace.version },
	})
	expect(memberTransfer.status).toBe(403)
	expect(memberTransfer.body.error.code).toBe('FORBIDDEN')

	const members = await expectOk(await browserApi(ownerPage, `/api/identity/workspaces/${workspaceId}/members`), 'list workspace members')
	expect(members.items.some((item) => item.userId === memberBootstrap.actor.id)).toBe(true)
	const revoked = await browserApi(ownerPage, `/api/identity/workspaces/${workspaceId}/members/${memberBootstrap.actor.id}`, {
		method: 'DELETE', data: {},
	})
	expect(await expectOk(revoked, 'remove workspace member')).toEqual({ removed: true })
	const deniedRead = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`)
	const deniedRename = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`, {
		method: 'PATCH', data: { name: 'After revocation', version: memberWorkspace.version },
	})
	expect(deniedRead.status).toBe(404)
	expect(deniedRename.status).toBe(404)
	await memberPage.goto('/settings/workspaces')
	await expect(memberPage.getByRole('heading', { name: 'No workspaces', exact: true })).toBeVisible()
	await expect(memberPage.getByRole('button', { name: 'New workspace', exact: true })).toBeVisible()
	await ownerContext.close()
	await memberContext.close()
})
