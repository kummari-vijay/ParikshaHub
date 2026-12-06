import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const applicants = pgTable('applicants', {
  id: uuid('id').primaryKey(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull().unique(),
  feeWaiverEligible: boolean('fee_waiver_eligible').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey(),
  applicantId: uuid('applicant_id')
    .notNull()
    .references(() => applicants.id),
  purpose: text('purpose').notNull(), // EXAM_FEE | OBJECTION_FEE
  amountPaise: integer('amount_paise').notNull(),
  status: text('status').notNull(), // INITIATED | SUCCESS | FAILED
  gatewayRef: text('gateway_ref').unique(),
  waived: boolean('waived').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const paymentEvents = pgTable('payment_events', {
  id: uuid('id').primaryKey(),
  paymentId: uuid('payment_id')
    .notNull()
    .references(() => payments.id),
  source: text('source').notNull(), // GATEWAY_CALLBACK | RECONCILIATION | WAIVER
  reportedStatus: text('reported_status').notNull(),
  rawPayload: jsonb('raw_payload').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const objectionPayments = pgTable(
  'objection_payments',
  {
    id: uuid('id').primaryKey(),
    applicantId: uuid('applicant_id')
      .notNull()
      .references(() => applicants.id),
    questionId: text('question_id').notNull(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    status: text('status').notNull(), // FILED | UPHELD | REJECTED
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_objection_applicant_question').on(table.applicantId, table.questionId)],
);

export const refunds = pgTable('refunds', {
  id: uuid('id').primaryKey(),
  objectionId: uuid('objection_id')
    .notNull()
    .unique()
    .references(() => objectionPayments.id),
  paymentId: uuid('payment_id')
    .notNull()
    .references(() => payments.id),
  amountPaise: integer('amount_paise').notNull(),
  status: text('status').notNull(), // ISSUED
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
