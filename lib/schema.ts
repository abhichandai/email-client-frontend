import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  boolean,
  timestamp,
  uuid,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// user_id everywhere is the Clerk user ID (text, e.g. "user_2abc...").
// Neon has no RLS — every query MUST be scoped with WHERE user_id = <clerk id>
// at the application layer.

export const priorityRules = pgTable('priority_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().unique(),
  importantSenders: text('important_senders').array().default([]),
  importantDomains: text('important_domains').array().default([]),
  importantKeywords: text('important_keywords').array().default([]),
  unimportantSenders: text('unimportant_senders').array().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const emails = pgTable(
  'emails',
  {
    id: text('id').notNull(),
    userId: text('user_id').notNull(),
    provider: text('provider').notNull().default('gmail'),
    accountEmail: text('account_email'),
    fromAddress: text('from_address'),
    subject: text('subject'),
    date: timestamp('date', { withTimezone: true }),
    snippet: text('snippet'),
    isRead: boolean('is_read').default(false),
    threadId: text('thread_id'),
    priority: text('priority').default('MEDIUM'),
    priorityReason: text('priority_reason'),
    priorityOverride: text('priority_override'),
    body: text('body'),
    bodyHtml: text('body_html'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
    isSent: boolean('is_sent').default(false),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true }),
    isComplete: boolean('is_complete').default(false),
    isMarketing: boolean('is_marketing').default(false),
    rawDate: text('raw_date'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.userId] }),
    index('emails_user_id_idx').on(t.userId),
    index('emails_date_idx').on(t.userId, t.date.desc()),
    index('emails_priority_idx').on(t.userId, t.priority),
    index('emails_sent_idx').on(t.userId, t.isSent).where(sql`is_sent = true`),
    index('emails_snoozed_idx').on(t.userId, t.snoozedUntil),
  ]
);

export const userPreferences = pgTable('user_preferences', {
  userId: text('user_id').primaryKey(),
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  defaultTab: text('default_tab').default('ALL'),
  signature: text('signature').default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').notNull(),
    email: text('email').notNull(),
    name: text('name'),
    photoUrl: text('photo_url'),
    source: text('source').default('google_contacts'),
    frequency: integer('frequency').default(0),
    syncedAt: timestamp('synced_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex('contacts_user_email_uq').on(t.userId, t.email),
    index('contacts_user_id_idx').on(t.userId),
  ]
);
