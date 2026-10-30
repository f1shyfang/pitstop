ALTER TABLE billing_resource_allocations
  ADD CONSTRAINT billing_resource_allocations_workspace_id_unique
  UNIQUE (workspace_id, id);
