export async function createFixtureOrganization(clerk, input) {
  try {
    return await clerk.organizations.createOrganization(input);
  } catch (error) {
    if (
      error.status === 403 &&
      error.errors?.length === 1 &&
      error.errors[0].code === "organization_not_enabled_in_instance"
    ) {
      return null;
    }
    throw error;
  }
}
