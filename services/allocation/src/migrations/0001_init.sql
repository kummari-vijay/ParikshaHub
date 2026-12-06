CREATE TABLE IF NOT EXISTS centres (
  id UUID PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  district TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS centre_shifts (
  id UUID PRIMARY KEY,
  centre_id UUID NOT NULL REFERENCES centres(id),
  shift_number INTEGER NOT NULL CHECK (shift_number IN (1, 2, 3)),
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  seats_taken INTEGER NOT NULL DEFAULT 0 CHECK (seats_taken >= 0 AND seats_taken <= capacity),
  ground_floor_capacity INTEGER NOT NULL CHECK (ground_floor_capacity >= 0 AND ground_floor_capacity <= capacity),
  ground_floor_taken INTEGER NOT NULL DEFAULT 0 CHECK (ground_floor_taken >= 0 AND ground_floor_taken <= ground_floor_capacity),
  scribe_capacity INTEGER NOT NULL CHECK (scribe_capacity >= 0 AND scribe_capacity <= capacity),
  scribe_taken INTEGER NOT NULL DEFAULT 0 CHECK (scribe_taken >= 0 AND scribe_taken <= scribe_capacity),
  cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (centre_id, shift_number)
);

CREATE TABLE IF NOT EXISTS candidates (
  id UUID PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL,
  pref_district_1 TEXT NOT NULL,
  pref_district_2 TEXT NOT NULL,
  pref_district_3 TEXT NOT NULL,
  needs_ground_floor BOOLEAN NOT NULL DEFAULT FALSE,
  needs_scribe BOOLEAN NOT NULL DEFAULT FALSE,
  fee_confirmed BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_candidates_deterministic_order
  ON candidates (applied_at ASC, id ASC)
  WHERE fee_confirmed = TRUE;

CREATE TABLE IF NOT EXISTS allocations (
  id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL UNIQUE REFERENCES candidates(id),
  centre_shift_id UUID NOT NULL REFERENCES centre_shifts(id),
  seat_number INTEGER NOT NULL CHECK (seat_number > 0),
  preference_rank INTEGER NOT NULL CHECK (preference_rank IN (0, 1, 2, 3)),
  status TEXT NOT NULL CHECK (status IN ('ALLOCATED', 'CANCELLED')),
  run_id UUID NOT NULL,
  allocated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (centre_shift_id, seat_number)
);

CREATE INDEX IF NOT EXISTS idx_allocations_centre_shift_active
  ON allocations (centre_shift_id)
  WHERE status = 'ALLOCATED';

CREATE TABLE IF NOT EXISTS allocation_runs (
  id UUID PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED')),
  last_applied_at TIMESTAMPTZ,
  last_candidate_id UUID,
  processed_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS admit_cards (
  id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL REFERENCES candidates(id),
  allocation_id UUID NOT NULL REFERENCES allocations(id),
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'GENERATED', 'INVALID')),
  pdf_key TEXT,
  qr_token TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (candidate_id, version)
);
