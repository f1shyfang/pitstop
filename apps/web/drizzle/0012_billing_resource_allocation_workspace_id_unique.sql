-- Required by Publishing's tenant-scoped composite reference to an allocation.
-- The UUID primary key remains unchanged; this adds no cross-tenant reference path.
ALTER TABLE billing_resource_allocations
  ADD CONSTRAINT billing_resource_allocations_workspace_id_unique
  UNIQUE (workspace_id, id);
