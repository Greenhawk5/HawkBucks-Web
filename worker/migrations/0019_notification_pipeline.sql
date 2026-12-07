-- Notification pipeline overhaul: subscription metadata/retry fields + durable jobs & deliveries.

ALTER TABLE push_subscriptions ADD COLUMN timezone TEXT;
ALTER TABLE push_subscriptions ADD COLUMN vapid_key_hash TEXT;
ALTER TABLE push_subscriptions ADD COLUMN expiration_time INTEGER;
ALTER TABLE push_subscriptions ADD COLUMN last_error_status INTEGER;
ALTER TABLE push_subscriptions ADD COLUMN last_error_message TEXT;
ALTER TABLE push_subscriptions ADD COLUMN next_retry_at TEXT;
ALTER TABLE push_subscriptions ADD COLUMN deactivated_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active_retry
  ON push_subscriptions(is_active, next_retry_at, updated_at);

CREATE TABLE IF NOT EXISTS notification_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  mission_date_utc TEXT NOT NULL,
  mission_fingerprint TEXT NOT NULL UNIQUE,
  mission_count INTEGER NOT NULL DEFAULT 0,
  total_vbucks INTEGER NOT NULL DEFAULT 0,
  missions_summary_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  target_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  permanent_failed_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_date_status
  ON notification_jobs(mission_date_utc, status);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_status
  ON notification_jobs(status, created_at);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  error_code TEXT,
  error_message TEXT,
  next_retry_at TEXT,
  claimed_at TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id, subscription_id)
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_due
  ON notification_deliveries(status, next_retry_at, created_at);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_sub
  ON notification_deliveries(subscription_id, created_at);

