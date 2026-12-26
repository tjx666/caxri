CREATE TABLE `agent_chat_html_renders` (
	`terminal_id` text NOT NULL,
	`conversation_key` text NOT NULL,
	`render_id` text NOT NULL,
	`turn_id_hint` text,
	`sequence` integer NOT NULL,
	`title` text NOT NULL,
	`height` integer,
	`source_path` text,
	`request_key` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`terminal_id`, `conversation_key`, `render_id`),
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`render_id`) REFERENCES `html_render_blobs`(`render_id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `agent_chat_html_renders_conversation` ON `agent_chat_html_renders` (`terminal_id`,`conversation_key`,`sequence`);--> statement-breakpoint
CREATE INDEX `agent_chat_html_renders_render` ON `agent_chat_html_renders` (`render_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_chat_html_renders_request_key` ON `agent_chat_html_renders` (`terminal_id`,`conversation_key`,`request_key`);--> statement-breakpoint
CREATE TABLE `agent_chat_version_html_renders` (
	`terminal_id` text NOT NULL,
	`version_id` text NOT NULL,
	`render_id` text NOT NULL,
	`title` text NOT NULL,
	`height` integer,
	`sequence` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`terminal_id`, `version_id`, `render_id`),
	FOREIGN KEY (`render_id`) REFERENCES `html_render_blobs`(`render_id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`terminal_id`,`version_id`) REFERENCES `agent_chat_versions`(`terminal_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_chat_version_html_renders_render` ON `agent_chat_version_html_renders` (`render_id`);--> statement-breakpoint
CREATE TABLE `html_render_blobs` (
	`render_id` text PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`byte_size` integer NOT NULL,
	`created_at` integer NOT NULL
);
