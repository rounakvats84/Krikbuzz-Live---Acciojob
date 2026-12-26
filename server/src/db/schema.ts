import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['fan', 'admin']);
export const matchStatusEnum = pgEnum('match_status', ['live', 'innings_break', 'completed']);
export const extrasTypeEnum = pgEnum('extras_type', ['wide', 'no_ball', 'bye', 'leg_bye']);
export const predictionBucketEnum = pgEnum('prediction_bucket', ['0-5', '6-10', '11+']);
export const predictionStatusEnum = pgEnum('prediction_status', ['pending', 'scored']);

export type UserRole = (typeof userRoleEnum.enumValues)[number];
export type MatchStatus = (typeof matchStatusEnum.enumValues)[number];
export type ExtrasType = (typeof extrasTypeEnum.enumValues)[number];
export type PredictionBucket = (typeof predictionBucketEnum.enumValues)[number];
export type PredictionStatus = (typeof predictionStatusEnum.enumValues)[number];

export interface ScoreAfterSnapshot {
  runs: number;
  wickets: number;
  oversDisplay: string;
  target: number | null;
  innings: number;
  status: MatchStatus;
}

export interface InningsHighlight {
  title: string;
  detail: string;
  seq: number;
  ballLabel: string;
}

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    name: text('name').notNull(),
    role: userRoleEnum('role').notNull().default('fan'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('users_email_unique_idx').on(table.email)]
);

export const matches = pgTable('matches', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  teamA: text('team_a').notNull(),
  teamB: text('team_b').notNull(),
  oversPerInnings: integer('overs_per_innings').notNull().default(5),
  cycle: integer('cycle').notNull().default(1),
  innings: integer('innings').notNull().default(1),
  currentOver: integer('current_over').notNull().default(1),
  legalBallsInOver: integer('legal_balls_in_over').notNull().default(0),
  overStarted: boolean('over_started').notNull().default(false),
  runs: integer('runs').notNull().default(0),
  wickets: integer('wickets').notNull().default(0),
  target: integer('target'),
  status: matchStatusEnum('status').notNull().default('live'),
  lastSeq: integer('last_seq').notNull().default(0),
  innings1Summary: text('innings_1_summary'),
  innings2Summary: text('innings_2_summary'),
  innings1Highlights: jsonb('innings_1_highlights').$type<InningsHighlight[] | null>(),
  innings2Highlights: jsonb('innings_2_highlights').$type<InningsHighlight[] | null>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const balls = pgTable(
  'balls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycle: integer('cycle').notNull(),
    seq: integer('seq').notNull(),
    innings: integer('innings').notNull(),
    over: integer('over').notNull(),
    ballInOver: integer('ball_in_over').notNull(),
    legalBallNumber: integer('legal_ball_number').notNull(),
    isLegal: boolean('is_legal').notNull(),
    runsOffBat: integer('runs_off_bat').notNull().default(0),
    extrasRuns: integer('extras_runs').notNull().default(0),
    totalRuns: integer('total_runs').notNull().default(0),
    extrasType: extrasTypeEnum('extras_type'),
    isWicket: boolean('is_wicket').notNull().default(false),
    wicketType: text('wicket_type'),
    batter: text('batter').notNull(),
    bowler: text('bowler').notNull(),
    scoreAfter: jsonb('score_after').$type<ScoreAfterSnapshot>().notNull(),
    commentary: text('commentary'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('balls_match_seq_uniq').on(table.matchId, table.seq),
    index('balls_match_cycle_seq_idx').on(table.matchId, table.cycle, table.seq),
  ]
);

export const predictions = pgTable(
  'predictions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycle: integer('cycle').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    over: integer('over').notNull(),
    bucket: predictionBucketEnum('bucket').notNull(),
    pointsAwarded: integer('points_awarded').notNull().default(0),
    status: predictionStatusEnum('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    scoredAt: timestamp('scored_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('predictions_unique_per_over').on(
      table.matchId,
      table.cycle,
      table.innings,
      table.over,
      table.userId
    ),
    index('predictions_settle_idx').on(
      table.matchId,
      table.cycle,
      table.innings,
      table.over,
      table.status
    ),
  ]
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycle: integer('cycle').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userName: text('user_name').notNull(),
    text: text('text').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('chat_match_created_idx').on(table.matchId, table.createdAt),
    index('chat_match_cycle_idx').on(table.matchId, table.cycle),
  ]
);

export const inningsSummaries = pgTable(
  'innings_summaries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycle: integer('cycle').notNull(),
    innings: integer('innings').notNull(),
    asOfSeq: integer('as_of_seq').notNull(),
    summary: text('summary').notNull(),
    highlights: jsonb('highlights').$type<InningsHighlight[]>().notNull().default([]),
    statsSnapshot: jsonb('stats_snapshot').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('innings_summaries_match_cycle_innings_uniq').on(
      table.matchId,
      table.cycle,
      table.innings
    ),
  ]
);

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    matchId: text('match_id').notNull().default('demo'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('push_subscriptions_endpoint_uniq').on(table.endpoint),
    index('push_subscriptions_match_idx').on(table.matchId),
  ]
);

export type UserRow = typeof users.$inferSelect;
export type MatchRow = typeof matches.$inferSelect;
export type BallRow = typeof balls.$inferSelect;
export type PredictionRow = typeof predictions.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type InningsSummaryRow = typeof inningsSummaries.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
