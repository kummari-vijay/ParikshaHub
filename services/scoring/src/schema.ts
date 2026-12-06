import {
  pgTable,
  uuid,
  text,
  integer,
  jsonb,
  timestamp,
  primaryKey,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const scanUploads = pgTable('scan_uploads', {
  id: uuid('id').primaryKey(),
  batchId: text('batch_id').notNull(),
  totalChunks: integer('total_chunks').notNull(),
  contentHash: text('content_hash').notNull(),
  status: text('status').notNull(), // IN_PROGRESS | COMPLETED
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const scanUploadChunks = pgTable(
  'scan_upload_chunks',
  {
    uploadId: uuid('upload_id')
      .notNull()
      .references(() => scanUploads.id),
    chunkIndex: integer('chunk_index').notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    objectKey: text('object_key').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.uploadId, table.chunkIndex] })],
);

export const scanBatches = pgTable('scan_batches', {
  id: uuid('id').primaryKey(),
  batchId: text('batch_id').notNull().unique(),
  contentHash: text('content_hash').notNull().unique(),
  totalSheets: integer('total_sheets').notNull(),
  status: text('status').notNull(), // INGESTED
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const sheets = pgTable(
  'sheets',
  {
    id: uuid('id').primaryKey(),
    batchId: text('batch_id').notNull(),
    candidateId: uuid('candidate_id').notNull(),
    shiftNumber: integer('shift_number').notNull(),
    imageKey: text('image_key').notNull(),
    status: text('status').notNull(), // READABLE | UNREADABLE | CORRUPT
    answers: jsonb('answers').$type<Array<string | null>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_sheet_candidate_shift').on(table.candidateId, table.shiftNumber)],
);

export const humanReviewQueue = pgTable('human_review_queue', {
  id: uuid('id').primaryKey(),
  sheetId: uuid('sheet_id')
    .notNull()
    .unique()
    .references(() => sheets.id),
  status: text('status').notNull(), // PENDING | RESOLVED
  resolvedAnswers: jsonb('resolved_answers').$type<Array<string | null>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
});

export const quarantinedSheets = pgTable('quarantined_sheets', {
  id: uuid('id').primaryKey(),
  sheetId: uuid('sheet_id')
    .notNull()
    .unique()
    .references(() => sheets.id),
  reason: text('reason').notNull(),
  imageKey: text('image_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
