CREATE TABLE IF NOT EXISTS signal_crawl_targets (
  id bigserial PRIMARY KEY,
  platform text NOT NULL,
  kind text NOT NULL,
  value text NOT NULL,
  label text,
  note text,
  tags text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  source_id text,
  extra jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, kind, value)
);
