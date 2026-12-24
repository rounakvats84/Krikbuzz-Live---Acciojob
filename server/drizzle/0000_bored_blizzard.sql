CREATE TYPE "public"."extras_type" AS ENUM('wide', 'no_ball', 'bye', 'leg_bye');--> statement-breakpoint
CREATE TYPE "public"."match_status" AS ENUM('live', 'innings_break', 'completed');--> statement-breakpoint
CREATE TYPE "public"."prediction_bucket" AS ENUM('0-5', '6-10', '11+');--> statement-breakpoint
CREATE TYPE "public"."prediction_status" AS ENUM('pending', 'scored');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('fan', 'admin');--> statement-breakpoint
CREATE TABLE "balls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle" integer NOT NULL,
	"seq" integer NOT NULL,
	"innings" integer NOT NULL,
	"over" integer NOT NULL,
	"ball_in_over" integer NOT NULL,
	"legal_ball_number" integer NOT NULL,
	"is_legal" boolean NOT NULL,
	"runs_off_bat" integer DEFAULT 0 NOT NULL,
	"extras_runs" integer DEFAULT 0 NOT NULL,
	"total_runs" integer DEFAULT 0 NOT NULL,
	"extras_type" "extras_type",
	"is_wicket" boolean DEFAULT false NOT NULL,
	"wicket_type" text,
	"batter" text NOT NULL,
	"bowler" text NOT NULL,
	"score_after" jsonb NOT NULL,
	"commentary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"user_name" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "innings_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle" integer NOT NULL,
	"innings" integer NOT NULL,
	"as_of_seq" integer NOT NULL,
	"summary" text NOT NULL,
	"stats_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"team_a" text NOT NULL,
	"team_b" text NOT NULL,
	"overs_per_innings" integer DEFAULT 5 NOT NULL,
	"cycle" integer DEFAULT 1 NOT NULL,
	"innings" integer DEFAULT 1 NOT NULL,
	"current_over" integer DEFAULT 1 NOT NULL,
	"legal_balls_in_over" integer DEFAULT 0 NOT NULL,
	"over_started" boolean DEFAULT false NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"wickets" integer DEFAULT 0 NOT NULL,
	"target" integer,
	"status" "match_status" DEFAULT 'live' NOT NULL,
	"last_seq" integer DEFAULT 0 NOT NULL,
	"innings_1_summary" text,
	"innings_2_summary" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "predictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"innings" integer NOT NULL,
	"over" integer NOT NULL,
	"bucket" "prediction_bucket" NOT NULL,
	"points_awarded" integer DEFAULT 0 NOT NULL,
	"status" "prediction_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scored_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"name" text NOT NULL,
	"role" "user_role" DEFAULT 'fan' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings_summaries" ADD CONSTRAINT "innings_summaries_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "balls_match_seq_uniq" ON "balls" USING btree ("match_id","seq");--> statement-breakpoint
CREATE INDEX "balls_match_cycle_seq_idx" ON "balls" USING btree ("match_id","cycle","seq");--> statement-breakpoint
CREATE INDEX "chat_match_created_idx" ON "chat_messages" USING btree ("match_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_match_cycle_idx" ON "chat_messages" USING btree ("match_id","cycle");--> statement-breakpoint
CREATE UNIQUE INDEX "innings_summaries_match_cycle_innings_uniq" ON "innings_summaries" USING btree ("match_id","cycle","innings");--> statement-breakpoint
CREATE UNIQUE INDEX "predictions_unique_per_over" ON "predictions" USING btree ("match_id","cycle","innings","over","user_id");--> statement-breakpoint
CREATE INDEX "predictions_settle_idx" ON "predictions" USING btree ("match_id","cycle","innings","over","status");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique_idx" ON "users" USING btree ("email");