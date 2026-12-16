-- Preserve the dedicated Publishing and Planning validators when routing capacity effects.
-- Migration0036 replaced the generic trigger predicates and accidentally included Publishing again.
DROP TRIGGER billing_pilot_capacity_effects_insert_guard ON billing_pilot_capacity_effects;
CREATE TRIGGER billing_pilot_capacity_effects_insert_guard BEFORE INSERT ON billing_pilot_capacity_effects
FOR EACH ROW WHEN (NEW.meter<>'publishing.connections' AND NEW.meter<>'planning.campaigns'
  AND NEW.producer<>'planning' AND NEW.domain_operation NOT LIKE 'planning.%')
EXECUTE FUNCTION public.billing_pilot_validate_capacity_effect();
--> statement-breakpoint
DROP TRIGGER billing_pilot_capacity_request_bindings_guard ON billing_pilot_capacity_request_bindings;
CREATE TRIGGER billing_pilot_capacity_request_bindings_guard BEFORE INSERT ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (NEW.domain_operation NOT LIKE 'publishing.connection.%' AND NEW.domain_operation NOT LIKE 'planning.%')
EXECUTE FUNCTION public.billing_pilot_validate_request_binding();
