CREATE TABLE "rimetail_servers" (
	"server_uuid" uuid PRIMARY KEY REFERENCES "servers"("uuid") ON DELETE CASCADE,
	"setup_done" boolean DEFAULT false NOT NULL,
	"listing" jsonb,
	"listing_hidden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
INSERT INTO "rimetail_servers" ("server_uuid", "setup_done") SELECT "uuid", true FROM "servers";
