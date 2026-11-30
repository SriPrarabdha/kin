CREATE TABLE "catalog_accounts" (
	"provider_id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"client_info_ciphertext" text,
	"tokens_ciphertext" text,
	"code_verifier_ciphertext" text,
	"oauth_state" text,
	"key_id" text,
	"address_id" text,
	"address_label" text,
	"latitude" real,
	"longitude" real,
	"schema_fingerprint" text,
	"tools" jsonb,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_cache" (
	"provider_id" text NOT NULL,
	"query" text NOT NULL,
	"location" text NOT NULL,
	"offers" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "phone_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"request_id" uuid,
	"phone_e164" text NOT NULL,
	"status" text NOT NULL,
	"provider_request_uuid" text,
	"provider_call_uuid" text,
	"stream_token_hash" text NOT NULL,
	"end_reason" text,
	"turns" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_cache_pk" ON "catalog_cache" USING btree ("provider_id","query","location");--> statement-breakpoint
CREATE INDEX "phone_calls_user" ON "phone_calls" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "phone_calls_status" ON "phone_calls" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "rate_limits_pk" ON "rate_limits" USING btree ("key","window_start");