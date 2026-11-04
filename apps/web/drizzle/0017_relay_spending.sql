CREATE TABLE IF NOT EXISTS "dataset_spending" (
	"workspace_id" uuid PRIMARY KEY NOT NULL CONSTRAINT "dataset_spending_workspace_id_dataset_workspaces_id_fk" REFERENCES "public"."dataset_workspaces"("id"),
	"limit_microusd" bigint NOT NULL,
	"committed_microusd" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_spending_bounded" CHECK ("dataset_spending"."limit_microusd" >= 0 AND "dataset_spending"."committed_microusd" >= 0 AND "dataset_spending"."committed_microusd" <= "dataset_spending"."limit_microusd")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dataset_spending_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL CONSTRAINT "dataset_spending_requests_workspace_id_dataset_spending_workspace_id_fk" REFERENCES "public"."dataset_spending"("workspace_id"),
	"reserved_microusd" bigint NOT NULL,
	"charged_microusd" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_spending_request_bounded" CHECK ("dataset_spending_requests"."reserved_microusd" > 0 AND ("dataset_spending_requests"."charged_microusd" IS NULL OR ("dataset_spending_requests"."charged_microusd" >= 0 AND "dataset_spending_requests"."charged_microusd" <= "dataset_spending_requests"."reserved_microusd")))
);
