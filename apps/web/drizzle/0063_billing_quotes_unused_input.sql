CREATE INDEX "billing_quotes_unused_input_idx" ON "billing_quotes" USING btree ("account_id","input_hash") WHERE accepted_operation_id IS NULL;
