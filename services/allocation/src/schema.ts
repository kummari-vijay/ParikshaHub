import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const centres = pgTable('centres', {
  id: uuid('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  district: text('district').notNull(),
  active: boolean('active').notNull().default(true),
});

export const centreShifts = pgTable(
  'centre_shifts',
  {
    id: uuid('id').primaryKey(),
    centreId: uuid('centre_id')
      .notNull()
      .references(() => centres.id),
    shiftNumber: integer('shift_number').notNull(), // 1, 2, 3
    capacity: integer('capacity').notNull(),
    seatsTaken: integer('seats_taken').notNull().default(0),
    groundFloorCapacity: integer('ground_floor_capacity').notNull(),
    groundFloorTaken: integer('ground_floor_taken').notNull().default(0),
    scribeCapacity: integer('scribe_capacity').notNull(),
    scribeTaken: integer('scribe_taken').notNull().default(0),
    cancelled: boolean('cancelled').notNull().default(false),
  },
  (table) => [uniqueIndex('uq_centre_shift').on(table.centreId, table.shiftNumber)],
);

export const candidates = pgTable('candidates', {
  id: uuid('id').primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
  prefDistrict1: text('pref_district_1').notNull(),
  prefDistrict2: text('pref_district_2').notNull(),
  prefDistrict3: text('pref_district_3').notNull(),
  needsGroundFloor: boolean('needs_ground_floor').notNull().default(false),
  needsScribe: boolean('needs_scribe').notNull().default(false),
  feeConfirmed: boolean('fee_confirmed').notNull().default(false),
});

export const allocations = pgTable('allocations', {
  id: uuid('id').primaryKey(),
  candidateId: uuid('candidate_id')
    .notNull()
    .unique()
    .references(() => candidates.id),
  centreShiftId: uuid('centre_shift_id')
    .notNull()
    .references(() => centreShifts.id),
  seatNumber: integer('seat_number').notNull(),
  preferenceRank: integer('preference_rank').notNull(), // 1, 2, 3, or 0 for fallback
  status: text('status').notNull(), // ALLOCATED | CANCELLED
  runId: uuid('run_id').notNull(),
  allocatedAt: timestamp('allocated_at', { withTimezone: true }).notNull(),
});

export const allocationRuns = pgTable('allocation_runs', {
  id: uuid('id').primaryKey(),
  status: text('status').notNull(), // RUNNING | COMPLETED
  lastAppliedAt: timestamp('last_applied_at', { withTimezone: true }),
  lastCandidateId: uuid('last_candidate_id'),
  processedCount: integer('processed_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const admitCards = pgTable('admit_cards', {
  id: uuid('id').primaryKey(),
  candidateId: uuid('candidate_id')
    .notNull()
    .references(() => candidates.id),
  allocationId: uuid('allocation_id')
    .notNull()
    .references(() => allocations.id),
  version: integer('version').notNull(),
  status: text('status').notNull(), // PENDING | GENERATED | INVALID
  pdfKey: text('pdf_key'),
  qrToken: text('qr_token'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
