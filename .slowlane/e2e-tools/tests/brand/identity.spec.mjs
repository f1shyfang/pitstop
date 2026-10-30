import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import { loadAppEnvironment } from '../../scripts/env.mjs'
import { isPreparedClerkEmailCode } from '../../scripts/clerk-email-code-readiness.mjs'

test.describe.configure({ mode: 'serial' })

async function users() {
  return JSON.parse(
    await readFile(resolve(process.cwd(), '.private/clerk-users.json'), 'utf8'),
  ).users
}

async function signIn(page, user) {
  loadAppEnvironment()
  await setupClerkTestingToken({ page })
  await page.goto('/sign-in')
  await page.getByRole('textbox', { name: /email address/i }).fill(user.email)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('textbox', { name: /password/i }).fill(user.password)
  await page.getByRole('button', { name: /^(?:Continue|Sign in)$/i }).click()

  const verificationCode = page.getByRole('textbox', {
    name: 'Enter verification code',
    exact: true,
  })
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
    return (
      (await signedInOrOwnOrganizationVisible()) ||
      (await verificationCode.isVisible().catch(() => false))
    )
  }, { timeout: 25_000 }).toBe(true)

  if (await verificationCode.isVisible().catch(() => false)) {
    if (!user.email.includes('+clerk_test@')) {
      throw new Error(
        'The fixed Clerk test verification code is allowed only for +clerk_test synthetic users.',
      )
    }
    const expectedAttemptId = await page.evaluate(() => {
      const signIn = globalThis.Clerk?.client?.signIn
      return typeof signIn?.id === 'string' ? signIn.id : null
    })
    await page.waitForFunction(
      isPreparedClerkEmailCode,
      { expectedIdentifier: user.email, expectedAttemptId },
      { timeout: 10_000 },
    )
    await verificationCode.fill('424242')
  }

  await expect.poll(signedInOrOwnOrganizationVisible, { timeout: 25_000 }).toBe(true)
  if (page.url().includes('/sign-in')) {
    if (!user.organizationId || !user.organizationName) {
      throw new Error(
        'The Clerk organization task requires this synthetic user’s recorded test organization.',
      )
    }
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
  expect(
    response.status,
    `${label}: ${JSON.stringify(response.body.error ?? response.body)}`,
  ).toBeLessThan(300)
  return response.body.data
}

async function createWorkspace(page, name) {
  await page.goto('/settings/workspaces')
  const section = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Your workspaces', exact: true }),
  })
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
  const row = section.locator('.info-row').filter({
    has: page.getByText(name, { exact: true }),
  })
  await expect(row.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()
  const actor = await expectOk(await browserApi(page, '/api/identity/me'), 'read selected workspace')
  expect(actor.selectedWorkspaceId).toBeTruthy()
  return actor.selectedWorkspaceId
}

test('saves Brand profile and offer text, preserves a text product, and isolates workspaces', async ({ page }) => {
  const [owner] = await users()
  await signIn(page, owner)

  const apiFailures = []
  page.on('response', (response) => {
    try {
      const url = new URL(response.url())
      if (
        url.origin === 'http://127.0.0.1:3200' &&
        /^\/api\/(?:brand|identity)\//u.test(url.pathname) &&
        response.status() >= 500
      ) {
        apiFailures.push(response.status())
      }
    } catch {}
  })

  const runId = randomUUID().slice(0, 8)
  const primaryName = `Brand journey primary ${runId}`
  const primaryWorkspaceId = await createWorkspace(page, primaryName)

  await page.goto('/brand')
  const nameField = page.getByRole('button', { name: /Name\s+Add name/u })
  await expect(nameField).toBeVisible()
  const initialProfile = await expectOk(
    await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
    'read empty Brand profile',
  )
  expect(initialProfile.revision).toBe(0)
  expect(initialProfile.fields.name).toBeUndefined()

  await nameField.click()
  let dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Canceled Brand draft')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('button', { name: /Name\s+Add name/u })).toBeVisible()
  const afterCancel = await expectOk(
    await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
    'verify Cancel made no write',
  )
  expect(afterCancel.revision).toBe(initialProfile.revision)
  expect(afterCancel.fields.name).toBeUndefined()

  const savedName = `Saved Brand ${runId}`
  await page.getByRole('button', { name: /Name\s+Add name/u }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(savedName)
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Brand details saved.', { exact: true })).toBeVisible()
  await expect(page.getByText(savedName, { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(savedName, { exact: true })).toBeVisible()
  const savedProfile = await expectOk(
    await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
    'verify saved profile',
  )
  expect(savedProfile.fields.name.value).toBe(savedName)

  const serviceText = `Service text ${runId}`
  await page.goto('/brand/products')
  await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'A service', exact: true }).click()
  const service = page.getByRole('textbox', { name: 'Describe your service', exact: true })
  await service.fill(serviceText)
  await page.getByRole('button', { name: 'Save service details', exact: true }).click()
  await expect(page.getByText('Service description saved.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(
    page.getByRole('textbox', { name: 'Describe your service', exact: true }),
  ).toHaveValue(serviceText)

  const productName = `Text product ${runId}`
  await page.getByRole('button', { name: 'Add product', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Product name', exact: true }).fill(productName)
  await dialog.getByRole('textbox', { name: 'Description', exact: true }).fill(`Description ${runId}`)
  await dialog.getByRole('textbox', { name: 'Display price', exact: true }).fill('From $12')
  await dialog.getByRole('button', { name: 'Save product', exact: true }).click()
  await expect(page.getByText('Product saved.', { exact: true })).toBeVisible()
  await expect(page.getByText(productName, { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(productName, { exact: true })).toBeVisible()
  const withProduct = await expectOk(
    await browserApi(page, `/api/brand/${primaryWorkspaceId}/products`),
    'verify text-only product',
  )
  expect(withProduct.some((product) => product.name === productName)).toBe(true)

  await page.getByRole('button', { name: 'Products', exact: true }).click()
  const servicePreserved = await expectOk(
    await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
    'verify inactive service text is retained',
  )
  expect(servicePreserved.serviceDescription.value).toBe(serviceText)

  const emptyWorkspaceName = `Brand journey empty ${runId}`
  const emptyWorkspaceId = await createWorkspace(page, emptyWorkspaceName)
  await page.goto('/brand')
  await expect(page.getByRole('button', { name: /Name\s+Add name/u })).toBeVisible()
  await expect(page.getByText(savedName, { exact: true })).toHaveCount(0)
  const emptyProfile = await expectOk(
    await browserApi(page, `/api/brand/${emptyWorkspaceId}/profile`),
    'verify second workspace is empty',
  )
  expect(emptyProfile.revision).toBe(0)
  expect(emptyProfile.fields.name).toBeUndefined()

  await page.goto('/brand/products')
  await expect(page.getByText('No products on file yet.', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('textbox', { name: 'Describe your service', exact: true }),
  ).toHaveCount(0)

  const workspaceSelector = page.locator('button.workspace-select')
  await expect(workspaceSelector).toContainText(emptyWorkspaceName)
  await workspaceSelector.click()
  await page.getByRole('button', { name: primaryName, exact: true }).click()
  await expect(page.getByText(`Switched to ${primaryName}`, { exact: true })).toBeVisible()
  const selected = await expectOk(
    await browserApi(page, '/api/identity/me'),
    'verify return to primary workspace',
  )
  expect(selected.selectedWorkspaceId).toBe(primaryWorkspaceId)

  await page.goto('/brand/products')
  await expect(page.getByText(productName, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'A service', exact: true }).click()
  await expect(
    page.getByRole('textbox', { name: 'Describe your service', exact: true }),
  ).toHaveValue(serviceText)
  expect(apiFailures).toEqual([])
})
