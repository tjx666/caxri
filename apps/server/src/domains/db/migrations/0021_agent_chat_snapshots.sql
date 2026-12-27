CREATE TABLE `agent_chat_snapshots` (
	`terminal_id` text PRIMARY KEY NOT NULL,
	`agent_session_id` text NOT NULL,
	`snapshot_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE cascade
);
