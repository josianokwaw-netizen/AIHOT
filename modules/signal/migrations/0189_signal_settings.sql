-- 看板设置（总览显示哪些块、关键词订阅、动效等）：在控制台「看板设置」页改，看板（signal-api /api/settings）只读。
CREATE TABLE IF NOT EXISTS signal_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}',
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
