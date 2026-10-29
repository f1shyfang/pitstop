const billingCodes = new Set([
	'UNAUTHENTICATED',
	'FORBIDDEN',
	'INVALID_INPUT',
	'IDEMPOTENCY_CONFLICT',
	'INSUFFICIENT_CREDITS',
	'ENTITLEMENT_DENIED',
	'CONFIGURATION_UNAVAILABLE',
	'RECONCILIATION_PENDING',
	'INTERNAL_ERROR',
])

const billingMessageCategories = new Map([
	['An existing owner billing account needs an explicit workspace link.', 'owner_link_required'],
	['Workspace billing is not configured.', 'workspace_unconfigured'],
	['Billing account link requires reconciliation.', 'account_link_reconciliation'],
	['Billing funding link requires owner reconciliation.', 'funding_link_owner_reconciliation'],
	['Billing account could not be created.', 'account_creation_failed'],
	['Billing account link requires explicit reconciliation.', 'account_link_explicit_reconciliation'],
	['Billing funding link could not be created.', 'funding_link_creation_failed'],
	['Billing account is unavailable', 'account_inactive_or_missing'],
	['Identity service is unavailable.', 'identity_service_unavailable'],
	['Billing request failed', 'internal_error'],
])

export function classifyBillingSummaryError(error) {
	const code = typeof error?.code === 'string' && billingCodes.has(error.code)
		? error.code
		: 'UNKNOWN'
	const category = typeof error?.message === 'string'
		? billingMessageCategories.get(error.message) ?? 'other'
		: 'other'
	return { code, category }
}
