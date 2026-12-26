CREATE TABLE "rimetail_alerts" (
	"server_uuid" uuid PRIMARY KEY REFERENCES "servers"("uuid") ON DELETE CASCADE,
	"webhook" text NOT NULL,
	"events" jsonb NOT NULL,
	"broken" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rimetail_deploys" (
	"server_uuid" uuid PRIMARY KEY REFERENCES "servers"("uuid") ON DELETE CASCADE,
	"repository" text NOT NULL,
	"branch" text NOT NULL,
	"token" text,
	"secret" text NOT NULL,
	"automatic" boolean DEFAULT true NOT NULL,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last" jsonb
);
