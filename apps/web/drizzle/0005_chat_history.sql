CREATE TABLE "chat_conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace" varchar(128) NOT NULL,
	"title" varchar(100) NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending" text,
	"version" integer DEFAULT 0 NOT NULL,
	"active_token" uuid,
	"active_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_owner_workspace_updated_idx" ON "chat_conversations" USING btree ("owner_id","workspace","updated_at" DESC NULLS LAST,"id");