CREATE TABLE `admin_audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`child_id` text NOT NULL,
	`actor_coach_id` text NOT NULL,
	`action` text NOT NULL,
	`target_coach_id` text NOT NULL,
	`previous_owner_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`child_id`) REFERENCES `children`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_coach_id`) REFERENCES `coaches`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`target_coach_id`) REFERENCES `coaches`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`previous_owner_id`) REFERENCES `coaches`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "admin_audit_logs_action" CHECK("admin_audit_logs"."action" IN ('add_member', 'transfer_owner', 'remove_member'))
);
--> statement-breakpoint
CREATE INDEX `admin_audit_logs_child_id` ON `admin_audit_logs` (`child_id`,`created_at`);