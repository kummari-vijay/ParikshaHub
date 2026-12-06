CREATE TABLE IF NOT EXISTS scan_uploads (
  id UUID PRIMARY KEY,
  batch_id TEXT NOT NULL,
  total_chunks INTEGER NOT NULL CHECK (total_chunks > 0),
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS scan_upload_chunks (
  upload_id UUID NOT NULL REFERENCES scan_uploads(id),
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  checksum_sha256 TEXT NOT NULL,
  object_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (upload_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS scan_batches (
  id UUID PRIMARY KEY,
  batch_id TEXT NOT NULL UNIQUE,
  content_hash TEXT NOT NULL UNIQUE,
  total_sheets INTEGER NOT NULL CHECK (total_sheets >= 0),
  status TEXT NOT NULL CHECK (status IN ('INGESTED')),
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS sheets (
  id UUID PRIMARY KEY,
  batch_id TEXT NOT NULL,
  candidate_id UUID NOT NULL,
  shift_number INTEGER NOT NULL CHECK (shift_number IN (1, 2, 3)),
  image_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('READABLE', 'UNREADABLE', 'CORRUPT')),
  answers JSONB,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (candidate_id, shift_number)
);

CREATE TABLE IF NOT EXISTS human_review_queue (
  id UUID PRIMARY KEY,
  sheet_id UUID NOT NULL UNIQUE REFERENCES sheets(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED')),
  resolved_answers JSONB,
  created_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS quarantined_sheets (
  id UUID PRIMARY KEY,
  sheet_id UUID NOT NULL UNIQUE REFERENCES sheets(id),
  reason TEXT NOT NULL,
  image_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
