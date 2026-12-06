CREATE TABLE IF NOT EXISTS applicants (
  id UUID PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  fee_waiver_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  applicant_id UUID NOT NULL REFERENCES applicants(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('EXAM_FEE', 'OBJECTION_FEE')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
  status TEXT NOT NULL CHECK (status IN ('INITIATED', 'SUCCESS', 'FAILED')),
  gateway_ref TEXT UNIQUE,
  waived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

-- Invariant 1: At most one successful EXAM_FEE payment per applicant
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_one_success_exam_fee
  ON payments (applicant_id)
  WHERE purpose = 'EXAM_FEE' AND status = 'SUCCESS';

CREATE TABLE IF NOT EXISTS payment_events (
  id UUID PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments(id),
  source TEXT NOT NULL,
  reported_status TEXT NOT NULL,
  raw_payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS objection_payments (
  id UUID PRIMARY KEY,
  applicant_id UUID NOT NULL REFERENCES applicants(id),
  question_id TEXT NOT NULL,
  payment_id UUID NOT NULL REFERENCES payments(id),
  status TEXT NOT NULL CHECK (status IN ('FILED', 'UPHELD', 'REJECTED')),
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (applicant_id, question_id)
);

-- Invariant 1: An upheld objection is refunded at most once
CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY,
  objection_id UUID NOT NULL UNIQUE REFERENCES objection_payments(id),
  payment_id UUID NOT NULL REFERENCES payments(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL CHECK (status IN ('ISSUED')),
  created_at TIMESTAMPTZ NOT NULL
);
