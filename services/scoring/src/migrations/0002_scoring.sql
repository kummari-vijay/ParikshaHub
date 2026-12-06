CREATE TABLE IF NOT EXISTS answer_keys (
  id UUID PRIMARY KEY,
  shift_number INTEGER NOT NULL CHECK (shift_number IN (1, 2, 3)),
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL CHECK (status IN ('PROVISIONAL', 'FINAL')),
  questions JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (shift_number, version)
);

CREATE TABLE IF NOT EXISTS sheet_scores (
  id UUID PRIMARY KEY,
  sheet_id UUID NOT NULL REFERENCES sheets(id),
  candidate_id UUID NOT NULL,
  shift_number INTEGER NOT NULL CHECK (shift_number IN (1, 2, 3)),
  sheet_image_key TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  normalisation_version INTEGER NOT NULL DEFAULT 1,
  raw_marks NUMERIC(6, 2) NOT NULL,
  wrong_count INTEGER NOT NULL CHECK (wrong_count >= 0),
  normalised_marks NUMERIC(6, 2),
  breakdown JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (sheet_id, key_version)
);

CREATE INDEX IF NOT EXISTS idx_sheets_readable_shift_id
  ON sheets (shift_number, id ASC)
  WHERE status = 'READABLE';

CREATE INDEX IF NOT EXISTS idx_sheet_scores_key_version
  ON sheet_scores (key_version);

CREATE TABLE IF NOT EXISTS normalisation_runs (
  id UUID PRIMARY KEY,
  version INTEGER NOT NULL UNIQUE,
  key_version INTEGER NOT NULL,
  overall_mean NUMERIC(8, 4) NOT NULL,
  overall_sd NUMERIC(8, 4) NOT NULL,
  shift_stats JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS rescore_sagas (
  id UUID PRIMARY KEY,
  shift_number INTEGER NOT NULL,
  from_key_version INTEGER NOT NULL,
  to_key_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RESCORING', 'NORMALISING', 'COMPLETED', 'PARKED_ALERT')),
  last_sheet_id UUID,
  processed_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS score_explanations (
  id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL,
  from_key_version INTEGER NOT NULL,
  to_key_version INTEGER NOT NULL,
  old_raw NUMERIC(6, 2) NOT NULL,
  new_raw NUMERIC(6, 2) NOT NULL,
  reasons JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (candidate_id, from_key_version, to_key_version)
);
