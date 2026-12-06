CREATE TABLE IF NOT EXISTS publication_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  announced_at TIMESTAMPTZ NOT NULL,
  final_key_version INTEGER NOT NULL,
  published_revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS published_results (
  id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  reason TEXT NOT NULL,
  document JSONB NOT NULL,
  published_at TIMESTAMPTZ NOT NULL,
  UNIQUE (candidate_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_published_results_candidate
  ON published_results (candidate_id, revision DESC);

CREATE TABLE IF NOT EXISTS department_deliveries (
  id UUID PRIMARY KEY,
  department_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload JSONB NOT NULL,
  signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (department_id, revision)
);

CREATE TABLE IF NOT EXISTS notification_logs (
  id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('SMS', 'WHATSAPP')),
  result_revision INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SENT', 'DELIVERED', 'UNDELIVERED')),
  vendor_msg_id TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (candidate_id, channel, result_revision)
);
