CREATE TABLE "identity_dataset_bindings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"dataset_workspace_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"approved_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_dataset_bindings_positive_version" CHECK ("identity_dataset_bindings"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "identity_dataset_bindings" ADD CONSTRAINT "identity_dataset_bindings_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_dataset_bindings" ADD CONSTRAINT "identity_dataset_bindings_dataset_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("dataset_workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_dataset_bindings" ADD CONSTRAINT "identity_dataset_bindings_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "identity_dataset_bindings_active_dataset_unique" ON "identity_dataset_bindings" USING btree ("dataset_workspace_id") WHERE "identity_dataset_bindings"."enabled";