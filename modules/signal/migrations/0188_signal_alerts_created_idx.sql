-- The alerts page and its API read the newest alerts first.
CREATE INDEX CONCURRENTLY IF NOT EXISTS signal_alerts_created_idx ON signal_alerts (created_at DESC);
