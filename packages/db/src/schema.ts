import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const sourceKind = pgEnum('source_kind', [
  'resume',
  'linkedin',
  'github',
  'drive',
  'gmail',
  'calendar',
]);
export const sourceStatus = pgEnum('source_status', ['connected', 'disconnected', 'partial']);
export const secretKind = pgEnum('secret_kind', ['google_refresh_token', 'ats_password']);

/** The tenant row itself has no tenant_id; its RLS policy keys on `id`. */
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Server-set only (seed script or migration); no API writes it. */
  demo: boolean('demo').notNull().default(false),
  /** Natural key of seeded tenants (`demo`); null for every tenant created through sign-in. */
  slug: text('slug').unique(),
  createdAt: createdAt(),
});

/** Identity namespace: Google sign-in, or the one local owner of a personal instance. */
export const identityKind = pgEnum('identity_kind', ['google', 'local']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email').notNull().unique(),
    googleSub: text('google_sub').notNull().unique(),
    displayName: text('display_name'),
    approvedProfileVersion: integer('approved_profile_version'),
    approvedProfileAt: timestamp('approved_profile_at', { withTimezone: true }),
    digestHour: integer('digest_hour').notNull().default(8),
    /** IANA zone the digest hour and slot display are interpreted in. */
    timezone: text('timezone').notNull().default('America/Los_Angeles'),
    dailyTarget: integer('daily_target').notNull().default(12),
    /**
     * A local owner has an opaque, non-routable identity (`local:<uuid>`, `<uuid>@owner.local.invalid`)
     * that can never match a Google subject or a real address, and is never shown as contact data.
     */
    identityKind: identityKind('identity_kind').notNull().default('google'),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'users_identity_namespace_check',
      sql`(${t.identityKind} = 'google' and ${t.googleSub} not like 'local:%') or (${t.identityKind} = 'local' and ${t.googleSub} like 'local:%' and ${t.email} like '%@owner.local.invalid')`,
    ),
    index('users_tenant_idx').on(t.tenantId),
    // Target for composite FKs so a child row cannot reference a user of another tenant.
    unique('users_tenant_id_id_key').on(t.tenantId, t.id),
  ],
);

/** Composite FK (tenant_id, user_id) -> users, so a row cannot point at another tenant's user. */
const userRef = (t: { tenantId: AnyPgColumn; userId: AnyPgColumn }) =>
  foreignKey({
    columns: [t.tenantId, t.userId],
    foreignColumns: [users.tenantId, users.id],
  }).onDelete('cascade');

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sessions_tenant_user_idx').on(t.tenantId, t.userId), userRef(t)],
);

export const sourceConnections = pgTable(
  'source_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    kind: sourceKind('kind').notNull(),
    status: sourceStatus('status').notNull().default('connected'),
    config: jsonb('config')
      .notNull()
      .default(sql`'{}'::jsonb`),
    fileRef: text('file_ref'),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
    disconnectedAt: timestamp('disconnected_at', { withTimezone: true }),
  },
  (t) => [
    index('source_connections_tenant_user_idx').on(t.tenantId, t.userId),
    // One row per (user, kind); both writing paths upsert on this.
    uniqueIndex('source_connections_tenant_user_kind_key').on(t.tenantId, t.userId, t.kind),
    userRef(t),
  ],
);

export const profiles = pgTable(
  'profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    version: integer('version').notNull(),
    document: jsonb('document').notNull(),
    builtFrom: jsonb('built_from')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    index('profiles_tenant_user_idx').on(t.tenantId, t.userId),
    unique('profiles_user_id_version_key').on(t.userId, t.version),
    userRef(t),
  ],
);

export const buildState = pgEnum('build_state', ['running', 'done', 'failed']);

/** One row per profile.build request; the status endpoint reads the latest per user. */
export const profileBuilds = pgTable(
  'profile_builds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    state: buildState('state').notNull().default('running'),
    version: integer('version'),
    reason: text('reason'),
    /** Phase of a running build: gathering, extracting or checking. Null reads as gathering. */
    step: text('step'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('profile_builds_tenant_user_idx').on(t.tenantId, t.userId, t.createdAt),
    // At most one running build per user: the reservation is enforced by the database.
    uniqueIndex('profile_builds_one_running_key')
      .on(t.userId)
      .where(sql`${t.state} = 'running'`),
    userRef(t),
  ],
);

export const activityLog = pgTable(
  'activity_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    applicationId: uuid('application_id'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    detail: jsonb('detail')
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [
    index('activity_log_tenant_user_at_idx').on(t.tenantId, t.userId, t.at),
    index('activity_log_tenant_application_at_idx').on(t.tenantId, t.applicationId, t.at),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }),
  ],
);

export const vaultKeys = pgTable(
  'vault_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    wrappedDek: bytea('wrapped_dek').notNull(),
    /** IV and tag of the AES-256-GCM wrap of the DEK under the master key. */
    wrapIv: bytea('wrap_iv').notNull(),
    wrapTag: bytea('wrap_tag').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('vault_keys_tenant_id_key').on(t.tenantId)],
);

export const secrets = pgTable(
  'secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: secretKind('kind').notNull(),
    ref: varchar('ref', { length: 200 }).notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    iv: bytea('iv').notNull(),
    tag: bytea('tag').notNull(),
    createdAt: createdAt(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('secrets_tenant_kind_ref_key').on(t.tenantId, t.kind, t.ref)],
);

// ---------------------------------------------------------------------------------------------
// Wave 2: companies, daily runs, jobs, applications, ATS credentials, CAPTCHA requests.
// ---------------------------------------------------------------------------------------------

export const atsKind = pgEnum('ats_kind', ['ashby', 'greenhouse', 'lever']);
export const companySource = pgEnum('company_source', ['llm', 'user', 'hn']);
export const runStatus = pgEnum('run_status', [
  'running',
  'finished',
  'short_day',
  'skipped_no_profile',
  'failed',
]);
export const runTrigger = pgEnum('run_trigger', ['scheduled', 'manual']);
/** Manual dispatch bookkeeping: queued (row committed), dispatched (pg-boss accepted) or failed. */
export const dispatchState = pgEnum('dispatch_state', ['queued', 'dispatched', 'failed']);
export const applicationStatus = pgEnum('application_status', [
  'pending',
  'applied',
  'interviewing',
  'offer',
  'closed',
]);
export const confirmationSource = pgEnum('confirmation_source', ['page', 'email']);
export const credentialStatus = pgEnum('credential_status', [
  'registering',
  'verified',
  'rejected',
]);
export const captchaStage = pgEnum('captcha_stage', ['agent1', 'agent2', 'human']);

/** Global ATS board cache shared by every tenant: no tenant_id, no row-level security. */
export const companies = pgTable(
  'companies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    ats: atsKind('ats'),
    boardSlug: text('board_slug'),
    /** '' for the default (US) host, 'eu' for the EU-hosted Lever and Greenhouse boards. */
    boardRegion: text('board_region').notNull().default(''),
    boardUrl: text('board_url'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** An unresolved name is not retried before this instant. */
    unresolvedUntil: timestamp('unresolved_until', { withTimezone: true }),
    createdBy: companySource('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('companies_ats_board_slug_key')
      .on(t.ats, t.boardSlug, t.boardRegion)
      .where(sql`${t.ats} is not null`),
    index('companies_name_idx').on(t.name),
    // One identity per unresolved company name, so concurrent generations cannot fork it.
    uniqueIndex('companies_unresolved_name_key')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.ats} is null`),
  ],
);

export const userCompanies = pgTable(
  'user_companies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id),
    source: companySource('source').notNull(),
    reason: text('reason'),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [
    index('user_companies_tenant_user_idx').on(t.tenantId, t.userId),
    unique('user_companies_user_id_company_id_key').on(t.userId, t.companyId),
    userRef(t),
  ],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** The user's run date in UTC. */
    date: date('date', { mode: 'string' }).notNull(),
    trigger: runTrigger('trigger').notNull().default('scheduled'),
    dispatchState: dispatchState('dispatch_state'),
    status: runStatus('status').notNull().default('running'),
    step: text('step'),
    targetN: integer('target_n').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    sourceStatus: jsonb('source_status')
      .notNull()
      .default(sql`'{}'::jsonb`),
    counts: jsonb('counts')
      .notNull()
      .default(sql`'{}'::jsonb`),
    shortDay: boolean('short_day').notNull().default(false),
    shortfall: integer('shortfall').notNull().default(0),
    error: text('error'),
  },
  (t) => [
    index('runs_tenant_user_date_idx').on(t.tenantId, t.userId, t.date),
    // A failed run releases the date so a retry can run.
    uniqueIndex('runs_user_date_not_failed_key')
      .on(t.userId, t.date)
      .where(sql`${t.status} <> 'failed'`),
    unique('runs_tenant_id_id_key').on(t.tenantId, t.id),
    userRef(t),
  ],
);

export const runCandidates = pgTable(
  'run_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id').notNull(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    companyName: text('company_name').notNull(),
    url: text('url').notNull(),
    ats: atsKind('ats'),
    atsJobId: text('ats_job_id'),
    /** Null when the candidate was never judged (exclusion_reason = unjudged). */
    judgment: jsonb('judgment'),
    promptVersion: text('prompt_version'),
    model: text('model'),
    rank: integer('rank'),
    selected: boolean('selected').notNull().default(false),
    exclusionReason: text('exclusion_reason'),
  },
  (t) => [
    index('run_candidates_tenant_run_idx').on(t.tenantId, t.runId, t.rank),
    foreignKey({
      columns: [t.tenantId, t.runId],
      foreignColumns: [runs.tenantId, runs.id],
    }).onDelete('cascade'),
  ],
);

/** Written only at hand-off. */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id').references(() => companies.id),
    ats: atsKind('ats'),
    atsJobId: text('ats_job_id'),
    title: text('title').notNull(),
    url: text('url').notNull(),
    description: text('description'),
    location: text('location'),
    locationMode: text('location_mode'),
    payMin: bigint('pay_min', { mode: 'number' }),
    payMax: bigint('pay_max', { mode: 'number' }),
    currency: text('currency'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    raw: jsonb('raw'),
    /** True for demo fixture postings the simulated recruiter answers; set only by the seed script. */
    seeded: boolean('seeded').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('jobs_tenant_idx').on(t.tenantId),
    uniqueIndex('jobs_tenant_ats_job_id_key')
      .on(t.tenantId, t.ats, t.atsJobId)
      .where(sql`${t.atsJobId} is not null`),
    unique('jobs_tenant_url_key').on(t.tenantId, t.url),
    unique('jobs_tenant_id_id_key').on(t.tenantId, t.id),
  ],
);

export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    jobId: uuid('job_id').notNull(),
    /** Runs are deleted after 7 days; the application stays. */
    runId: uuid('run_id'),
    status: applicationStatus('status').notNull().default('pending'),
    pendingReason: text('pending_reason'),
    closedReason: text('closed_reason'),
    attemptCount: integer('attempt_count').notNull().default(0),
    resumePdfRef: text('resume_pdf_ref'),
    formAnswers: jsonb('form_answers')
      .notNull()
      .default(sql`'{}'::jsonb`),
    unmetRequirements: jsonb('unmet_requirements')
      .notNull()
      .default(sql`'[]'::jsonb`),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    /** Set once the follow-up job is confirmed queued. Null on an applied row is the outbox record: the job is still owed and reconciliation enqueues it. */
    followUpEnqueuedAt: timestamp('follow_up_enqueued_at', { withTimezone: true }),
    /** Set when the follow-up email was sent; the follow-up job sends at most once. */
    followedUpAt: timestamp('followed_up_at', { withTimezone: true }),
    confirmationSource: confirmationSource('confirmation_source'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    /** Offer panel data `{posted_min, posted_max, currency, floor, comparables[], fetched_at, error}`. */
    negotiation: jsonb('negotiation'),
    createdAt: createdAt(),
  },
  (t) => [
    index('applications_tenant_user_status_idx').on(t.tenantId, t.userId, t.status),
    unique('applications_user_id_job_id_key').on(t.userId, t.jobId),
    unique('applications_tenant_id_id_key').on(t.tenantId, t.id),
    userRef(t),
    foreignKey({ columns: [t.tenantId, t.jobId], foreignColumns: [jobs.tenantId, jobs.id] }),
    // set null only the run column (hand-edited to `SET NULL (run_id)` in the migration SQL so the
    // non-null tenant column is kept).
    foreignKey({
      columns: [t.tenantId, t.runId],
      foreignColumns: [runs.tenantId, runs.id],
    }).onDelete('set null'),
  ],
);

/** Vault reference `<ats>:<company_id>`; the password itself lives in `secrets`. */
export const atsCredentials = pgTable(
  'ats_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    ats: atsKind('ats').notNull(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id),
    username: text('username').notNull(),
    vaultRef: text('vault_ref').notNull(),
    /** registering: sign-up may not have completed (resume with the vaulted password). */
    status: credentialStatus('status').notNull().default('registering'),
    /** Start of the latest sign-up attempt; verification mail must arrive after it. */
    registrationStartedAt: timestamp('registration_started_at', { withTimezone: true }),
    createdAt: createdAt(),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
  },
  (t) => [
    index('ats_credentials_tenant_user_idx').on(t.tenantId, t.userId),
    unique('ats_credentials_user_ats_company_key').on(t.userId, t.ats, t.companyId),
    userRef(t),
  ],
);

export const captchaRequests = pgTable(
  'captcha_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** Denormalized from the application so "one open human request per user" is one query. */
    userId: uuid('user_id').notNull(),
    applicationId: uuid('application_id').notNull(),
    stage: captchaStage('stage').notNull().default('agent1'),
    attempts: jsonb('attempts')
      .notNull()
      .default(sql`'{"agent1":0,"agent2":0,"human":0}'::jsonb`),
    imageRef: text('image_ref'),
    /** sha256 of the single-use token; the token itself is never stored. */
    tokenHash: text('token_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    humanAnswer: text('human_answer'),
    resolvedBy: captchaStage('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('captcha_requests_tenant_application_idx').on(t.tenantId, t.applicationId),
    index('captcha_requests_tenant_user_stage_idx').on(t.tenantId, t.userId, t.stage),
    uniqueIndex('captcha_requests_token_hash_key')
      .on(t.tokenHash)
      .where(sql`${t.tokenHash} is not null`),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }).onDelete('cascade'),
  ],
);

// ---------------------------------------------------------------------------------------------
// Wave 3: inbox sync, interview scheduling, outgoing mail.
// ---------------------------------------------------------------------------------------------

export const threadKind = pgEnum('thread_kind', [
  'confirmation',
  'rejection',
  'interview',
  'offer',
  'other',
  'unlinked',
]);
export const processedOutcome = pgEnum('processed_outcome', ['linked', 'unlinked', 'failed']);
export const prepPlanStatus = pgEnum('prep_plan_status', ['pending', 'ready', 'failed']);
/** pending: the send is in flight or its outcome is unknown; sent: Gmail accepted it; blocked: a guard stopped it. */
export const outgoingState = pgEnum('outgoing_state', ['pending', 'sent', 'blocked']);

export const outgoingKind = pgEnum('outgoing_kind', [
  'follow_up',
  'slot_confirmation',
  'recruiter_reply',
  'reminder',
  'digest',
  'captcha_request',
  'other',
]);

export const emailThreads = pgTable(
  'email_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** Null while the thread is unlinked. */
    applicationId: uuid('application_id'),
    gmailThreadId: text('gmail_thread_id').notNull(),
    kind: threadKind('kind').notNull(),
    compensationFlag: boolean('compensation_flag').notNull().default(false),
    bookingLink: text('booking_link'),
    /** Subject of the thread's first message, written at sync time. */
    subject: text('subject'),
    promptVersion: text('prompt_version'),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('email_threads_tenant_gmail_thread_key').on(t.tenantId, t.gmailThreadId),
    unique('email_threads_tenant_id_id_key').on(t.tenantId, t.id),
    index('email_threads_tenant_application_idx').on(t.tenantId, t.applicationId),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }).onDelete('cascade'),
  ],
);

export const processedMessages = pgTable(
  'processed_messages',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    gmailMessageId: text('gmail_message_id').notNull(),
    /** Null for a message that failed before a thread row existed. */
    threadId: uuid('thread_id'),
    outcome: processedOutcome('outcome').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.gmailMessageId] }),
    index('processed_messages_tenant_user_idx').on(t.tenantId, t.userId),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.threadId],
      foreignColumns: [emailThreads.tenantId, emailThreads.id],
    }).onDelete('cascade'),
  ],
);

export const interviews = pgTable(
  'interviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    applicationId: uuid('application_id').notNull(),
    /** The recruiter thread the interview came from; null for one the user recorded by hand. */
    threadId: uuid('thread_id'),
    /** The slot the user confirmed (no foreign key: slots reference their interview). */
    confirmedSlotId: uuid('confirmed_slot_id'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    calendarEventId: text('calendar_event_id'),
    replySentAt: timestamp('reply_sent_at', { withTimezone: true }),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    prepPlan: text('prep_plan'),
    prepPlanStatus: prepPlanStatus('prep_plan_status'),
    feedback: jsonb('feedback'),
    confirmationEmailSentAt: timestamp('confirmation_email_sent_at', { withTimezone: true }),
    /** Bumped each time a slot is confirmed and each time a reschedule clears the confirmation; booking writes are conditioned on it. */
    confirmedGeneration: integer('confirmed_generation').notNull().default(0),
    /** Client-generated Calendar event id, persisted before the insert so a retry finds the same event. */
    calendarEventClientId: text('calendar_event_client_id'),
    /** The confirmed generation whose reply and Calendar write both completed; null until then. */
    bookedGeneration: integer('booked_generation'),
    /**
     * How the time was fixed outside the app's own slot flow: `email` when a confirmation email
     * stated it, `manual` when the user typed it in. Null for an interview booked through a slot
     * link (reply and Calendar event by the booking job).
     */
    bookedVia: text('booked_via'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('interviews_tenant_id_id_key').on(t.tenantId, t.id),
    // One interview per application thread.
    index('interviews_tenant_thread_created_idx').on(t.tenantId, t.threadId, t.createdAt),
    index('interviews_tenant_application_idx').on(t.tenantId, t.applicationId),
    index('interviews_tenant_user_starts_idx').on(t.tenantId, t.userId, t.startsAt),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.tenantId, t.threadId],
      foreignColumns: [emailThreads.tenantId, emailThreads.id],
    }).onDelete('cascade'),
  ],
);

export const interviewSlots = pgTable(
  'interview_slots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    interviewId: uuid('interview_id').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    tzHint: text('tz_hint'),
    /** sha256 of the single-use token; the token itself is never stored. */
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('interview_slots_token_hash_key').on(t.tokenHash),
    index('interview_slots_tenant_interview_idx').on(t.tenantId, t.interviewId),
    foreignKey({
      columns: [t.tenantId, t.interviewId],
      foreignColumns: [interviews.tenantId, interviews.id],
    }).onDelete('cascade'),
  ],
);

export const outgoingMessages = pgTable(
  'outgoing_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    applicationId: uuid('application_id'),
    kind: outgoingKind('kind').notNull(),
    toAddress: text('to_address').notNull(),
    subject: text('subject').notNull(),
    bodyText: text('body_text').notNull(),
    bodyHtml: text('body_html'),
    gmailMessageId: text('gmail_message_id'),
    blocked: boolean('blocked').notNull().default(false),
    blockedReason: text('blocked_reason'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    state: outgoingState('state').notNull().default('sent'),
    /** Logical identity of the send (kind + logical id); written before Gmail is called. */
    deliveryKey: text('delivery_key'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('outgoing_messages_tenant_delivery_key_key')
      .on(t.tenantId, t.deliveryKey)
      .where(sql`${t.deliveryKey} is not null`),
    index('outgoing_messages_tenant_user_created_idx').on(t.tenantId, t.userId, t.createdAt),
    index('outgoing_messages_tenant_application_idx').on(t.tenantId, t.applicationId),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }).onDelete('cascade'),
  ],
);

export const mailSyncState = pgTable(
  'mail_sync_state',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    historyId: text('history_id'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    reauthNeeded: boolean('reauth_needed').notNull().default(false),
    /** Messages listed but not processed (calendar unreadable); retried by id on every sync. */
    deferredMessageIds: text('deferred_message_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] }), userRef(t)],
);

/** Per-user digest cursor: activity up to `collectedThrough` was included in a digest. */
export const digestState = pgTable(
  'digest_state',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    collectedThrough: timestamp('collected_through', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] }), userRef(t)],
);

// ---------------------------------------------------------------------------------------------
// Wave 4: user stage moves and the per-tenant demo mailbox and calendar.
// ---------------------------------------------------------------------------------------------

/** One row per board move made by the user (the agent's own transitions never write here). */
export const stageOverrides = pgTable(
  'stage_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    applicationId: uuid('application_id').notNull(),
    fromStatus: applicationStatus('from_status').notNull(),
    toStatus: applicationStatus('to_status').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('stage_overrides_tenant_application_idx').on(t.tenantId, t.applicationId, t.at),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }).onDelete('cascade'),
  ],
);

/** The demo tenant's mailbox: what Gmail would hold for the user, read by the same inbox code. */
export const demoMailboxMessages = pgTable(
  'demo_mailbox_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    threadId: text('thread_id').notNull(),
    gmailMessageId: text('gmail_message_id').notNull(),
    /** Per-tenant, strictly increasing (wma_demo_next_history_id). */
    historyId: bigint('history_id', { mode: 'number' }).notNull(),
    fromAddress: text('from_address').notNull(),
    fromName: text('from_name'),
    toAddress: text('to_address').notNull(),
    subject: text('subject').notNull(),
    bodyText: text('body_text').notNull(),
    headers: jsonb('headers')
      .notNull()
      .default(sql`'{}'::jsonb`),
    labelIds: text('label_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    internalDate: timestamp('internal_date', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('demo_mailbox_tenant_message_key').on(t.tenantId, t.gmailMessageId),
    unique('demo_mailbox_tenant_history_key').on(t.tenantId, t.historyId),
    index('demo_mailbox_tenant_thread_idx').on(t.tenantId, t.threadId, t.internalDate),
    userRef(t),
  ],
);

/** The demo tenant's calendar: events the fake calendar port records. */
export const demoCalendarEvents = pgTable(
  'demo_calendar_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** The id the scheduling code uses to find the event again (a Google event id in production). */
    clientId: text('client_id').notNull(),
    summary: text('summary').notNull(),
    description: text('description').notNull().default(''),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('demo_calendar_tenant_client_key').on(t.tenantId, t.clientId),
    index('demo_calendar_tenant_user_starts_idx').on(t.tenantId, t.userId, t.startsAt),
    userRef(t),
  ],
);

/**
 * Durable follow-on work, written inside the transaction of the parent change and dispatched to
 * the queue by a reconciler. `dedupeKey` is unique per tenant so a repeated trigger is one row.
 */
export const pendingJobs = pgTable(
  'pending_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    kind: text('kind').notNull(),
    payload: jsonb('payload')
      .notNull()
      .default(sql`'{}'::jsonb`),
    dedupeKey: text('dedupe_key').notNull(),
    createdAt: createdAt(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  },
  (t) => [
    unique('pending_jobs_tenant_dedupe_key').on(t.tenantId, t.dedupeKey),
    index('pending_jobs_undispatched_idx').on(t.tenantId, t.dispatchedAt),
    userRef(t),
  ],
);

/**
 * One row per model call the worker makes: who it was for, which part of the product, the prompt,
 * the token counts and the estimated cost. Written by the LLM tracking wrapper; summed by the
 * usage endpoint. `applicationId` is set when the call served one application.
 */
export const llmUsage = pgTable(
  'llm_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    applicationId: uuid('application_id'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    purpose: text('purpose').notNull(),
    prompt: text('prompt').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    cacheCreationInputTokens: integer('cache_creation_input_tokens').notNull().default(0),
    cacheReadInputTokens: integer('cache_read_input_tokens').notNull().default(0),
    /** Estimated USD from the price table at call time; null when the model had no known price. */
    costUsd: numeric('cost_usd', { precision: 14, scale: 8 }),
    durationMs: integer('duration_ms').notNull().default(0),
  },
  (t) => [
    index('llm_usage_tenant_user_at_idx').on(t.tenantId, t.userId, t.at),
    index('llm_usage_tenant_application_idx').on(t.tenantId, t.applicationId),
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
    }).onDelete('set null'),
  ],
);

/**
 * One model operation, identified by a digest of everything it would send. Pauses, attempts and
 * the finished result survive a restart, so an operation resumes instead of running twice. Holds
 * the reply but never the prompt text.
 */
export const inferenceOperations = pgTable(
  'inference_operations',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    key: text('key').notNull(),
    /** Prompt id, never its text. */
    prompt: text('prompt').notNull(),
    status: text('status').notNull(),
    reason: text('reason'),
    attempts: integer('attempts').notNull(),
    elapsedMs: integer('elapsed_ms').notNull(),
    retryAt: timestamp('retry_at', { withTimezone: true }),
    resumeRequested: boolean('resume_requested').notNull().default(false),
    output: jsonb('output'),
    /** Null when the CLI did not report usage. */
    usage: jsonb('usage'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    userRef(t),
    primaryKey({ columns: [t.tenantId, t.userId, t.key] }),
    check('inference_operations_status_check', sql`${t.status} in ('running','paused','done')`),
    check(
      'inference_operations_paused_check',
      sql`(${t.status} = 'paused') = (${t.reason} is not null)`,
    ),
  ],
);

/**
 * Record mode: instance-level audit of denied capability probes. Category and time only, never a
 * request body, URL, token or user record. Not tenant data, so no tenant column and no RLS; the
 * application role may insert and read, never change or delete.
 */
export const capabilityDenials = pgTable(
  'capability_denials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    /** api, worker or startup. */
    surface: text('surface').notNull(),
    /** A capability name from @wma/shared runtime.ts. */
    category: text('category').notNull(),
  },
  (t) => [index('capability_denials_at_idx').on(t.at)],
);

/**
 * The single owner of a personal instance (singleton row). Written only by the installer with the
 * owner role; the application role reaches it only through wma_local_owner_verify and
 * wma_local_owner, which return identifiers, never the secret hash.
 */
export const localInstallation = pgTable(
  'local_installation',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** sha256 (hex) of the high-entropy owner secret kept in an owner-only file. */
    secretHash: text('secret_hash').notNull(),
    createdAt: createdAt(),
    secretRotatedAt: timestamp('secret_rotated_at', { withTimezone: true }),
  },
  (t) => [check('local_installation_singleton_check', sql`${t.singleton}`), userRef(t)],
);

// ---------------------------------------------------------------------------------------------
// Manual activity ledger (Record mode). Side by side with the worker's jobs and applications:
// no foreign key into them, so run cleanup can never cascade into this history. Events are
// append-only; activity rows hold a reproducible projection of their latest event.
// ---------------------------------------------------------------------------------------------

/** The ledger's record cursor (events, evidence and link changes). */
export const ledgerSeq = pgSequence('ledger_seq');

export const ledgerDomain = pgEnum('ledger_domain', ['employment', 'commercial', 'unclassified']);
export const ledgerOpportunityType = pgEnum('ledger_opportunity_type', [
  'employment',
  'deliverable',
  'consulting',
  'managed_service',
  'business_idea',
]);
export const ledgerOpportunityVariant = pgEnum('ledger_opportunity_variant', [
  'primary',
  'supplemental',
  'piecework',
  'batch',
]);
export const ledgerKind = pgEnum('ledger_kind', [
  'application',
  'attempt',
  'confirmation',
  'interview_invitation',
  'interview',
  'outcome',
  'employer_contact',
  'job_fair',
  'other',
  'prospect',
  'proposal',
  'engagement',
  'delivery',
  'acceptance',
  'payment',
  'investigation',
  'experiment',
  'decision',
]);
export const ledgerSubjectKind = pgEnum('ledger_subject_kind', [
  'candidacy',
  'prospect',
  'proposal',
  'engagement',
  'delivery',
  'acceptance',
  'payment',
  'investigation',
  'experiment',
  'decision',
]);
export const ledgerExecutionMode = pgEnum('ledger_execution_mode', [
  'personal',
  'assisted',
  'autonomous',
  'unknown',
]);
export const ledgerTimePrecision = pgEnum('ledger_time_precision', ['instant', 'date', 'unknown']);
export const ledgerEventOp = pgEnum('ledger_event_op', ['record', 'correct', 'void', 'restore']);
export const ledgerEventStatus = pgEnum('ledger_event_status', ['draft', 'recorded']);

/** Variant validity per type (the shared contract's table), as SQL. */
const variantCheck = (type: string, variant: string) =>
  sql.raw(
    `(${type} = 'employment' and ${variant} in ('primary','supplemental')) or (${type} = 'deliverable' and ${variant} in ('piecework','batch')) or (${type} in ('consulting','managed_service','business_idea') and ${variant} is null)`,
  );

export const ledgerOrganizations = pgTable(
  'ledger_organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    displayName: text('display_name').notNull(),
    /** A matching suggestion only, never authority for a merge. */
    normalizedName: text('normalized_name').notNull(),
    canonicalDomain: text('canonical_domain'),
    street: text('street'),
    city: text('city'),
    state: text('state'),
    postalCode: text('postal_code'),
    phone: text('phone'),
    webAddress: text('web_address'),
    sourceNamespace: text('source_namespace').notNull().default('manual'),
    sourceKey: text('source_key'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('ledger_organizations_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('ledger_organizations_source_idx')
      .on(t.tenantId, t.userId, t.sourceNamespace, t.sourceKey)
      .where(sql`${t.sourceKey} is not null`),
    index('ledger_organizations_name_idx').on(t.tenantId, t.userId, t.normalizedName),
  ],
);

export const ledgerOpportunities = pgTable(
  'ledger_opportunities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    type: ledgerOpportunityType('type').notNull(),
    variant: ledgerOpportunityVariant('variant'),
    domain: ledgerDomain('domain').notNull(),
    organizationId: uuid('organization_id'),
    label: text('label').notNull(),
    roleTitle: text('role_title'),
    /** The URL as the user or source gave it. */
    sourceUrl: text('source_url'),
    /** Employment only: `ats:id` or the normalized URL (tracking parameters stripped). */
    matchKey: text('match_key'),
    ats: text('ats'),
    atsJobId: text('ats_job_id'),
    location: text('location'),
    description: text('description'),
    sourceNamespace: text('source_namespace').notNull().default('manual'),
    sourceKey: text('source_key'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('ledger_opportunities_tenant_id_key').on(t.tenantId, t.id),
    unique('ledger_opportunities_tenant_id_type_key').on(t.tenantId, t.id, t.type),
    foreignKey({
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [ledgerOrganizations.tenantId, ledgerOrganizations.id],
    }),
    check('ledger_opportunities_variant_check', variantCheck('type', 'variant')),
    check(
      'ledger_opportunities_domain_check',
      sql`${t.domain} = (case when ${t.type} = 'employment' then 'employment' else 'commercial' end)::ledger_domain`,
    ),
    check(
      'ledger_opportunities_match_key_check',
      sql`${t.matchKey} is null or ${t.type} = 'employment'`,
    ),
    uniqueIndex('ledger_opportunities_source_idx')
      .on(t.tenantId, t.userId, t.sourceNamespace, t.type, t.sourceKey)
      .where(sql`${t.sourceKey} is not null`),
    index('ledger_opportunities_match_idx').on(t.tenantId, t.userId, t.matchKey),
    index('ledger_opportunities_org_idx').on(t.tenantId, t.organizationId),
  ],
);

export const ledgerSubjects = pgTable(
  'ledger_subjects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    opportunityId: uuid('opportunity_id').notNull(),
    kind: ledgerSubjectKind('kind').notNull(),
    /** Same opportunity, enforced by the composite foreign key. */
    parentId: uuid('parent_id'),
    label: text('label'),
    /**
     * An explicit link to a worker-era application (no foreign key on purpose: the worker's
     * cleanup must never cascade into ledger history).
     */
    legacyApplicationId: uuid('legacy_application_id'),
    sourceNamespace: text('source_namespace').notNull().default('manual'),
    sourceKey: text('source_key'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('ledger_subjects_tenant_id_key').on(t.tenantId, t.id),
    unique('ledger_subjects_tenant_opportunity_id_key').on(t.tenantId, t.opportunityId, t.id),
    foreignKey({
      columns: [t.tenantId, t.opportunityId],
      foreignColumns: [ledgerOpportunities.tenantId, ledgerOpportunities.id],
    }),
    foreignKey({
      name: 'ledger_subjects_parent_fk',
      columns: [t.tenantId, t.opportunityId, t.parentId],
      foreignColumns: [t.tenantId, t.opportunityId, t.id],
    }),
    check('ledger_subjects_not_own_parent', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    uniqueIndex('ledger_subjects_source_idx')
      .on(t.tenantId, t.userId, t.sourceNamespace, t.sourceKey)
      .where(sql`${t.sourceKey} is not null`),
    index('ledger_subjects_opportunity_idx').on(t.tenantId, t.opportunityId),
  ],
);

export const ledgerActivities = pgTable(
  'ledger_activities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** Immutable context: correcting across domains means void and recreate. */
    domain: ledgerDomain('domain').notNull(),
    opportunityType: ledgerOpportunityType('opportunity_type'),
    opportunityVariant: ledgerOpportunityVariant('opportunity_variant'),
    opportunityId: uuid('opportunity_id'),
    subjectId: uuid('subject_id'),
    organizationId: uuid('organization_id'),
    kind: ledgerKind('kind').notNull(),
    sourceNamespace: text('source_namespace').notNull().default('manual'),
    sourceKey: text('source_key'),
    /** Set when this activity replaces a voided one under a different classification. */
    reclassifiedFrom: uuid('reclassified_from'),
    /** SHA-256 of the normalized source row an import created this from (replay detection). */
    sourceHash: text('source_hash'),
    createdAt: createdAt(),
    // Projection of the latest event (reproducible from ledger_events).
    currentRevision: integer('current_revision').notNull(),
    currentEventId: uuid('current_event_id').notNull(),
    status: ledgerEventStatus('status').notNull(),
    voided: boolean('voided').notNull().default(false),
    timePrecision: ledgerTimePrecision('time_precision').notNull(),
    localDate: date('local_date'),
    result: text('result'),
    updatedSeq: bigint('updated_seq', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    userRef(t),
    unique('ledger_activities_tenant_id_key').on(t.tenantId, t.id),
    unique('ledger_activities_tenant_id_domain_key').on(t.tenantId, t.id, t.domain),
    foreignKey({
      name: 'ledger_activities_opportunity_fk',
      columns: [t.tenantId, t.opportunityId, t.opportunityType],
      foreignColumns: [
        ledgerOpportunities.tenantId,
        ledgerOpportunities.id,
        ledgerOpportunities.type,
      ],
    }),
    foreignKey({
      name: 'ledger_activities_subject_fk',
      columns: [t.tenantId, t.opportunityId, t.subjectId],
      foreignColumns: [ledgerSubjects.tenantId, ledgerSubjects.opportunityId, ledgerSubjects.id],
    }),
    foreignKey({
      name: 'ledger_activities_organization_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [ledgerOrganizations.tenantId, ledgerOrganizations.id],
    }),
    foreignKey({
      name: 'ledger_activities_reclassified_fk',
      columns: [t.tenantId, t.reclassifiedFrom],
      foreignColumns: [t.tenantId, t.id],
    }),
    check(
      'ledger_activities_context_check',
      sql`(${t.domain} = 'unclassified' and ${t.opportunityType} is null and ${t.opportunityVariant} is null and ${t.opportunityId} is null and ${t.subjectId} is null) or (${t.domain} <> 'unclassified' and ${t.opportunityType} is not null and ${t.domain} = (case when ${t.opportunityType} = 'employment' then 'employment' else 'commercial' end)::ledger_domain and (${variantCheck('opportunity_type', 'opportunity_variant')}))`,
    ),
    check(
      'ledger_activities_subject_needs_opportunity',
      sql`${t.subjectId} is null or ${t.opportunityId} is not null`,
    ),
    uniqueIndex('ledger_activities_source_idx')
      .on(t.tenantId, t.userId, t.sourceNamespace, t.sourceKey)
      .where(sql`${t.sourceKey} is not null`),
    index('ledger_activities_date_idx').on(t.tenantId, t.userId, t.domain, t.localDate),
    index('ledger_activities_subject_idx').on(t.tenantId, t.subjectId),
    index('ledger_activities_opportunity_idx').on(t.tenantId, t.opportunityId),
    index('ledger_activities_organization_idx').on(t.tenantId, t.organizationId),
  ],
);

export const ledgerEvents = pgTable(
  'ledger_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    activityId: uuid('activity_id').notNull(),
    revision: integer('revision').notNull(),
    /** Global record cursor; per-owner writes are serialized, so it follows commit order. */
    seq: bigint('seq', { mode: 'bigint' })
      .notNull()
      .default(sql`nextval('ledger_seq')`),
    op: ledgerEventOp('op').notNull(),
    status: ledgerEventStatus('status').notNull(),
    supersedesEventId: uuid('supersedes_event_id'),
    reason: text('reason'),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
    actor: text('actor').notNull(),
    importBatchId: uuid('import_batch_id'),
    timePrecision: ledgerTimePrecision('time_precision').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }),
    localDate: date('local_date'),
    zone: text('zone').notNull(),
    /** The time exactly as entered or imported. */
    occurredRaw: text('occurred_raw'),
    result: text('result'),
    mode: ledgerExecutionMode('mode').notNull(),
    method: text('method').notNull(),
    authorizationRef: text('authorization_ref'),
    evidenceClaim: text('evidence_claim'),
    roleTitle: text('role_title'),
    postingUrl: text('posting_url'),
    /** Frozen contact facts as of this revision (employer, address, person, method values). */
    contact: jsonb('contact').notNull().default({}),
    /** Exportable factual description of the result. */
    description: text('description'),
    amount: numeric('amount'),
    currency: text('currency'),
    basis: text('basis'),
    volume: numeric('volume'),
    unit: text('unit'),
    acceptanceDescription: text('acceptance_description'),
    /** Never exported. */
    privateNote: text('private_note'),
  },
  (t) => [
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.activityId],
      foreignColumns: [ledgerActivities.tenantId, ledgerActivities.id],
    }),
    unique('ledger_events_activity_revision_key').on(t.tenantId, t.activityId, t.revision),
    unique('ledger_events_seq_key').on(t.seq),
    check(
      'ledger_events_time_check',
      sql`(${t.timePrecision} = 'instant' and ${t.occurredAt} is not null and ${t.localDate} is not null) or (${t.timePrecision} = 'date' and ${t.occurredAt} is null and ${t.localDate} is not null) or (${t.timePrecision} = 'unknown' and ${t.occurredAt} is null and ${t.localDate} is null)`,
    ),
    check(
      'ledger_events_amount_check',
      sql`(${t.amount} is null) = (${t.currency} is null) and (${t.amount} is null) = (${t.basis} is null) and (${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$') and (${t.amount} is null or ${t.amount} >= 0)`,
    ),
    check(
      'ledger_events_revision_check',
      sql`${t.revision} >= 1 and (${t.op} = 'record') = (${t.revision} = 1) and (${t.revision} = 1 or (${t.supersedesEventId} is not null and ${t.reason} is not null and length(btrim(${t.reason})) > 0))`,
    ),
    index('ledger_events_owner_date_idx').on(t.tenantId, t.userId, t.localDate),
    index('ledger_events_seq_idx').on(t.tenantId, t.seq),
  ],
);

/** Request idempotency: the same key replays the stored response instead of writing again. */
export const ledgerRequests = pgTable(
  'ledger_requests',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    response: jsonb('response').notNull(),
    createdAt: createdAt(),
  },
  (t) => [userRef(t), primaryKey({ columns: [t.tenantId, t.userId, t.key] })],
);

/** Physical file content, deduplicated per owner by SHA-256. Never grants access by itself. */
export const ledgerBlobs = pgTable(
  'ledger_blobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    sha256: text('sha256').notNull(),
    byteCount: bigint('byte_count', { mode: 'number' }).notNull(),
    blobKey: text('blob_key').notNull(),
    /** available, missing, damaged (set by reconciliation and export checks). */
    state: text('state').notNull().default('available'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('ledger_blobs_tenant_id_key').on(t.tenantId, t.id),
    unique('ledger_blobs_owner_sha_key').on(t.tenantId, t.userId, t.sha256),
    check('ledger_blobs_state_check', sql`${t.state} in ('available','missing','damaged')`),
    check('ledger_blobs_sha_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/** A logical artifact in one domain; the same bytes in another domain are another artifact. */
export const ledgerEvidence = pgTable(
  'ledger_evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    blobId: uuid('blob_id').notNull(),
    domain: ledgerDomain('domain').notNull(),
    label: text('label').notNull(),
    mediaType: text('media_type').notNull(),
    displayName: text('display_name').notNull(),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }),
    sourceRef: text('source_ref'),
    /** The original this redacted copy was made from (same owner and domain). */
    redactionOf: uuid('redaction_of'),
    seq: bigint('seq', { mode: 'bigint' })
      .notNull()
      .default(sql`nextval('ledger_seq')`),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('ledger_evidence_tenant_id_key').on(t.tenantId, t.id),
    unique('ledger_evidence_tenant_id_domain_key').on(t.tenantId, t.id, t.domain),
    foreignKey({
      columns: [t.tenantId, t.blobId],
      foreignColumns: [ledgerBlobs.tenantId, ledgerBlobs.id],
    }),
    foreignKey({
      name: 'ledger_evidence_redaction_fk',
      columns: [t.tenantId, t.redactionOf, t.domain],
      foreignColumns: [t.tenantId, t.id, t.domain],
    }),
    index('ledger_evidence_blob_idx').on(t.tenantId, t.blobId),
  ],
);

/** A dated, deliberate association of an artifact with an activity in the same domain. */
export const ledgerEvidenceLinks = pgTable(
  'ledger_evidence_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    evidenceId: uuid('evidence_id').notNull(),
    activityId: uuid('activity_id').notNull(),
    domain: ledgerDomain('domain').notNull(),
    /** confirmation (the artifact shows the action happened) or supporting material. */
    purpose: text('purpose').notNull(),
    /** What the owner attests the artifact shows. */
    attestation: text('attestation'),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull(),
    addedSeq: bigint('added_seq', { mode: 'bigint' })
      .notNull()
      .default(sql`nextval('ledger_seq')`),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedSeq: bigint('removed_seq', { mode: 'bigint' }),
    removedReason: text('removed_reason'),
  },
  (t) => [
    userRef(t),
    foreignKey({
      name: 'ledger_evidence_links_evidence_fk',
      columns: [t.tenantId, t.evidenceId, t.domain],
      foreignColumns: [ledgerEvidence.tenantId, ledgerEvidence.id, ledgerEvidence.domain],
    }),
    foreignKey({
      name: 'ledger_evidence_links_activity_fk',
      columns: [t.tenantId, t.activityId, t.domain],
      foreignColumns: [ledgerActivities.tenantId, ledgerActivities.id, ledgerActivities.domain],
    }),
    check(
      'ledger_evidence_links_purpose_check',
      sql`${t.purpose} in ('confirmation','supporting')`,
    ),
    check(
      'ledger_evidence_links_removed_check',
      sql`(${t.removedSeq} is null) = (${t.removedAt} is null)`,
    ),
    uniqueIndex('ledger_evidence_links_live_idx')
      .on(t.tenantId, t.evidenceId, t.activityId)
      .where(sql`${t.removedSeq} is null`),
    index('ledger_evidence_links_activity_idx').on(t.tenantId, t.activityId),
  ],
);

export const ledgerImportBatches = pgTable(
  'ledger_import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    batchKey: text('batch_key').notNull(),
    namespace: text('namespace').notNull(),
    format: text('format').notNull(),
    fileSha256: text('file_sha256').notNull(),
    result: jsonb('result').notNull(),
    createdAt: createdAt(),
  },
  (t) => [userRef(t), unique('ledger_import_batches_key').on(t.tenantId, t.userId, t.batchKey)],
);

// ---------------------------------------------------------------------------------------------
// Reports (phase 02): frozen snapshots and their stored files, weekly selections, user-entered
// requirements and reminders. Snapshots, files and requirements are append-only for the app.
// ---------------------------------------------------------------------------------------------

export const reportSnapshots = pgTable(
  'report_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    type: text('type').notNull(),
    /** First revision of this report's chain (itself for revision 1). */
    rootId: uuid('root_id').notNull(),
    parentId: uuid('parent_id'),
    revision: integer('revision').notNull(),
    requestKey: text('request_key').notNull(),
    request: jsonb('request').notNull(),
    /** Record cursor the report was frozen at. */
    cutoffSeq: bigint('cutoff_seq', { mode: 'bigint' }).notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    schemaVersion: integer('schema_version').notNull(),
    templateVersion: text('template_version').notNull(),
    data: jsonb('data').notNull(),
    dataSha256: text('data_sha256').notNull(),
    filingDate: date('filing_date'),
    hold: boolean('hold').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('report_snapshots_tenant_id_key').on(t.tenantId, t.id),
    unique('report_snapshots_request_key').on(t.tenantId, t.userId, t.requestKey),
    unique('report_snapshots_revision_key').on(t.tenantId, t.rootId, t.revision),
    check('report_snapshots_type_check', sql`${t.type} in ('employment','weekly','commercial')`),
    index('report_snapshots_owner_idx').on(t.tenantId, t.userId, t.createdAt),
  ],
);

export const reportExports = pgTable(
  'report_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    snapshotId: uuid('snapshot_id').notNull(),
    requestKey: text('request_key').notNull(),
    request: jsonb('request').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.snapshotId],
      foreignColumns: [reportSnapshots.tenantId, reportSnapshots.id],
    }),
    unique('report_exports_tenant_id_key').on(t.tenantId, t.id),
    unique('report_exports_request_key').on(t.tenantId, t.userId, t.requestKey),
  ],
);

export const reportFiles = pgTable(
  'report_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    exportId: uuid('export_id').notNull(),
    snapshotId: uuid('snapshot_id').notNull(),
    format: text('format').notNull(),
    fileName: text('file_name').notNull(),
    blobKey: text('blob_key').notNull(),
    sha256: text('sha256').notNull(),
    byteCount: bigint('byte_count', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.exportId],
      foreignColumns: [reportExports.tenantId, reportExports.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.snapshotId],
      foreignColumns: [reportSnapshots.tenantId, reportSnapshots.id],
    }),
    check('report_files_format_check', sql`${t.format} in ('pdf','csv','json','zip')`),
    check('report_files_sha_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    index('report_files_snapshot_idx').on(t.tenantId, t.snapshotId),
  ],
);

export const reportSelections = pgTable(
  'report_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    weekStart: date('week_start').notNull(),
    activityId: uuid('activity_id').notNull(),
    /** Always employment: the composite key below makes any other domain impossible. */
    domain: ledgerDomain('domain').notNull().default('employment'),
    revision: integer('revision').notNull(),
    reviewedAssisted: boolean('reviewed_assisted').notNull().default(false),
    selectedAt: timestamp('selected_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.activityId, t.domain],
      foreignColumns: [ledgerActivities.tenantId, ledgerActivities.id, ledgerActivities.domain],
    }),
    unique('report_selections_key').on(t.tenantId, t.userId, t.weekStart, t.activityId),
    check('report_selections_domain_check', sql`${t.domain} = 'employment'`),
    check('report_selections_sunday_check', sql`extract(dow from ${t.weekStart}) = 0`),
  ],
);

export const reportRequirements = pgTable(
  'report_requirements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    effectiveSunday: date('effective_sunday').notNull(),
    endSunday: date('end_sunday'),
    status: text('status').notNull(),
    value: integer('value'),
    note: text('note'),
    /** Later entries win where ranges overlap; earlier ones stay as history. */
    ordinal: bigint('ordinal', { mode: 'number' }).generatedAlwaysAsIdentity(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    check('report_requirements_status_check', sql`${t.status} in ('value','unknown','exempt')`),
    check(
      'report_requirements_value_check',
      sql`(${t.status} = 'value') = (${t.value} is not null)`,
    ),
    check('report_requirements_sunday_check', sql`extract(dow from ${t.effectiveSunday}) = 0`),
  ],
);

export const reportReminders = pgTable(
  'report_reminders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    normalizedTitle: text('normalized_title').notNull(),
    dueDate: date('due_date').notNull(),
    note: text('note'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    snoozedUntil: date('snoozed_until'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('report_reminders_dedupe_key').on(
      t.tenantId,
      t.userId,
      t.kind,
      t.dueDate,
      t.normalizedTitle,
    ),
    check(
      'report_reminders_kind_check',
      sql`${t.kind} in ('filing','payment_request','documentation','retention','other')`,
    ),
  ],
);

// ---------------------------------------------------------------------------------------------
// Owner profile (phase 03). Private: nothing here is read by reports or by the ledger.
// ---------------------------------------------------------------------------------------------

/** Text or documents the owner's facts refer to. Never rewritten. */
export const profileSources = pgTable(
  'profile_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    /** The pasted text, when there is one. */
    body: text('body'),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('profile_sources_tenant_id_key').on(t.tenantId, t.id),
    unique('profile_sources_content_key').on(t.tenantId, t.userId, t.kind, t.sha256),
    check('profile_sources_kind_check', sql`${t.kind} in ('resume','document','statement')`),
  ],
);

/** The one editable copy of a section. `version` rejects a save made from an old copy. */
export const profileDrafts = pgTable(
  'profile_drafts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    section: text('section').notNull(),
    version: integer('version').notNull(),
    items: jsonb('items').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    userRef(t),
    primaryKey({ columns: [t.tenantId, t.userId, t.section] }),
    check(
      'profile_drafts_section_check',
      sql`${t.section} in ('facts','preferences','answers','principles','employers','commercial')`,
    ),
  ],
);

/** An approved section, frozen. Only its revocation can be added later. */
export const profileRevisions = pgTable(
  'profile_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    section: text('section').notNull(),
    number: integer('number').notNull(),
    schemaVersion: text('schema_version').notNull(),
    items: jsonb('items').notNull(),
    sha256: text('sha256').notNull(),
    supersedesId: uuid('supersedes_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeReason: text('revoke_reason'),
  },
  (t) => [
    userRef(t),
    unique('profile_revisions_tenant_id_key').on(t.tenantId, t.id),
    unique('profile_revisions_number_key').on(t.tenantId, t.userId, t.section, t.number),
    foreignKey({
      columns: [t.tenantId, t.supersedesId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check(
      'profile_revisions_section_check',
      sql`${t.section} in ('facts','preferences','answers','principles','employers','commercial')`,
    ),
  ],
);

/** Which revision of each section a decision used, and as of which day. Frozen. */
export const profileManifests = pgTable(
  'profile_manifests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    asOf: date('as_of').notNull(),
    factsId: uuid('facts_id'),
    preferencesId: uuid('preferences_id'),
    answersId: uuid('answers_id'),
    principlesId: uuid('principles_id'),
    employersId: uuid('employers_id'),
    commercialId: uuid('commercial_id'),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('profile_manifests_tenant_id_key').on(t.tenantId, t.id),
    unique('profile_manifests_content_key').on(t.tenantId, t.userId, t.sha256),
    ...[t.factsId, t.preferencesId, t.answersId, t.principlesId, t.employersId, t.commercialId].map(
      (column) =>
        foreignKey({
          columns: [t.tenantId, column],
          foreignColumns: [profileRevisions.tenantId, profileRevisions.id],
        }),
    ),
  ],
);

// ---------------------------------------------------------------------------------------------
// Leads (phase 04). Evidence about openings somebody supplied, and what was made of it. Kept apart
// from the ledger: nothing here is an application, an activity or money.
// ---------------------------------------------------------------------------------------------

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    requestKey: text('request_key').notNull(),
    requestSha256: text('request_sha256').notNull(),
    label: text('label').notNull(),
    /** Kind of work, engagement and channel. Each evaluation pins its own copy. */
    context: jsonb('context').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('leads_tenant_id_key').on(t.tenantId, t.id),
    unique('leads_request_key').on(t.tenantId, t.userId, t.requestKey),
  ],
);

/** One place the opening was seen. */
export const leadSources = pgTable(
  'lead_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    role: text('role').notNull(),
    /** `listing`: the opening itself. `evidence`: a page that supports a check about it. */
    purpose: text('purpose').notNull().default('listing'),
    locatorKind: text('locator_kind').notNull(),
    /** Address without credentials, tokens or fragment. */
    locator: text('locator').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('lead_sources_tenant_id_key').on(t.tenantId, t.id),
    unique('lead_sources_locator_key').on(t.tenantId, t.leadId, t.locatorKind, t.locator),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
    check('lead_sources_purpose_check', sql`${t.purpose} in ('listing','evidence')`),
    check('lead_sources_kind_check', sql`${t.locatorKind} in ('url','key')`),
  ],
);

/**
 * One look at a source: its exact text, or that nothing usable came back. Never rewritten, and a
 * failed look is another row, so it cannot replace a good one.
 */
export const leadObservations = pgTable(
  'lead_observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    sequence: integer('sequence').notNull(),
    requestKey: text('request_key').notNull(),
    requestSha256: text('request_sha256').notNull(),
    kind: text('kind').notNull(),
    method: text('method').notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true, precision: 3 }).notNull(),
    body: text('body'),
    /** SHA-256 of the stored text as UTF-8. */
    sha256: text('sha256'),
    /** Credentials taken out of the text before it was stored. */
    removed: integer('removed').notNull().default(0),
    /** Why a look failed. */
    outcome: text('outcome'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('lead_observations_tenant_id_key').on(t.tenantId, t.id),
    unique('lead_observations_sequence_key').on(t.tenantId, t.sourceId, t.sequence),
    unique('lead_observations_request_key').on(t.tenantId, t.userId, t.requestKey),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [leadSources.tenantId, leadSources.id],
    }),
    check('lead_observations_kind_check', sql`${t.kind} in ('capture','failure')`),
    check(
      'lead_observations_body_check',
      sql`(${t.kind} = 'capture') = (${t.body} is not null and ${t.sha256} is not null and ${t.outcome} is null)`,
    ),
  ],
);

/** What was read in one text. A correction is a new revision. */
export const leadExtractions = pgTable(
  'lead_extractions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    observationId: uuid('observation_id').notNull(),
    revision: integer('revision').notNull(),
    body: jsonb('body').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('lead_extractions_tenant_id_key').on(t.tenantId, t.id),
    unique('lead_extractions_revision_key').on(t.tenantId, t.observationId, t.revision),
    foreignKey({
      columns: [t.tenantId, t.observationId],
      foreignColumns: [leadObservations.tenantId, leadObservations.id],
    }),
  ],
);

/** A frozen result with references to everything it was computed from. */
export const leadEvaluations = pgTable(
  'lead_evaluations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    number: integer('number').notNull(),
    manifestId: uuid('manifest_id').notNull(),
    ruleset: text('ruleset').notNull(),
    input: jsonb('input').notNull(),
    inputSha256: text('input_sha256').notNull(),
    result: jsonb('result').notNull(),
    resultSha256: text('result_sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('lead_evaluations_tenant_id_key').on(t.tenantId, t.id),
    unique('lead_evaluations_number_key').on(t.tenantId, t.leadId, t.number),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
    foreignKey({
      columns: [t.tenantId, t.manifestId],
      foreignColumns: [profileManifests.tenantId, profileManifests.id],
    }),
  ],
);

/** The owner's own calls on an evaluation. Added, never edited. */
export const leadDecisions = pgTable(
  'lead_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    evaluationId: uuid('evaluation_id').notNull(),
    body: jsonb('body').notNull(),
    decidedOn: date('decided_on').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    foreignKey({
      columns: [t.tenantId, t.evaluationId],
      foreignColumns: [leadEvaluations.tenantId, leadEvaluations.id],
    }),
  ],
);

// ---------------------------------------------------------------------------------------------
// Verification (phase 05). Who is behind a lead, whether it is open, and where it could go.
// ---------------------------------------------------------------------------------------------

/** One try at reading a source through an injected reader. Kept apart from what it found. */
export const leadAttempts = pgTable(
  'lead_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    requestKey: text('request_key').notNull(),
    status: text('status').notNull().default('started'),
    tries: integer('tries').notNull().default(0),
    outcome: text('outcome'),
    observationId: uuid('observation_id'),
    /** Whoever is reading right now, until when. Anybody else keeps out until it runs out. */
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    /** Requests made in all, redirects and the client's own retries included. */
    requests: integer('requests').notNull().default(0),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('lead_attempts_tenant_id_key').on(t.tenantId, t.id),
    unique('lead_attempts_request_key').on(t.tenantId, t.userId, t.requestKey),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [leadSources.tenantId, leadSources.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.observationId],
      foreignColumns: [leadObservations.tenantId, leadObservations.id],
    }),
    check('lead_attempts_status_check', sql`${t.status} in ('started','succeeded','failed')`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Discovery (phase 06A). Runs that read public sources, and what each source answered.
// ---------------------------------------------------------------------------------------------

/** One run. A scheduled one belongs to a slot, such as `2026-12-26 08:00 America/Chicago`. */
export const discoveryRuns = pgTable(
  'discovery_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    slot: text('slot'),
    status: text('status').notNull().default('running'),
    leaseToken: uuid('lease_token').notNull(),
    leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    userRef(t),
    unique('discovery_runs_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('discovery_runs_one_running')
      .on(t.tenantId, t.userId)
      .where(sql`${t.status} = 'running'`),
    uniqueIndex('discovery_runs_slot_done')
      .on(t.tenantId, t.userId, t.slot)
      .where(sql`${t.status} in ('finished','partial')`),
    check(
      'discovery_runs_status_check',
      sql`${t.status} in ('running','finished','partial','stopped','failed','abandoned')`,
    ),
  ],
);

/** What one source answered in one run. */
export const discoveryOutcomes = pgTable(
  'discovery_outcomes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    runId: uuid('run_id').notNull(),
    source: text('source').notNull(),
    status: text('status').notNull(),
    detail: text('detail'),
    counts: jsonb('counts').notNull(),
    /** Leads that need a look: new, changed, missing or unresolved. */
    items: jsonb('items').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('discovery_outcomes_source_key').on(t.tenantId, t.runId, t.source),
    foreignKey({
      columns: [t.tenantId, t.runId],
      foreignColumns: [discoveryRuns.tenantId, discoveryRuns.id],
    }),
    check(
      'discovery_outcomes_status_check',
      sql`${t.status} in ('ok','partial','failed','stale','missing')`,
    ),
  ],
);

/**
 * The one name of a posting, whatever address led to it: `greenhouse-eu:acme/42`, `linkedin:7`.
 * Points at the lead source that holds its texts.
 */
export const discoveryAliases = pgTable(
  'discovery_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    key: text('key').notNull(),
    /** The board it is on, when one can be read. */
    board: text('board'),
    sourceId: uuid('source_id').notNull(),
    /** Whether the board had it when it was last read. `unresolved`: it was only named so far. */
    state: text('state').notNull(),
    /** Digest of the last text a source gave in full, without credentials. Null before the first. */
    contentSha256: text('content_sha256'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    userRef(t),
    unique('discovery_aliases_key').on(t.tenantId, t.userId, t.key),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [leadSources.tenantId, leadSources.id],
    }),
    check('discovery_aliases_state_check', sql`${t.state} in ('listed','missing','unresolved')`),
  ],
);

/** Alert messages that were read, by digest only. */
export const discoveryReceipts = pgTable(
  'discovery_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    digest: text('digest').notNull(),
    runId: uuid('run_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('discovery_receipts_digest_key').on(t.tenantId, t.userId, t.digest),
    foreignKey({
      columns: [t.tenantId, t.runId],
      foreignColumns: [discoveryRuns.tenantId, discoveryRuns.id],
    }),
  ],
);

/** An employer or client, kept apart from boards and agencies. */
export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    name: text('name').notNull(),
    /** Its own web domain. */
    domain: text('domain'),
    version: integer('version').notNull().default(1),
    /** The fixed rule that made it. Null: the owner did. */
    rule: text('rule'),
    createdAt: createdAt(),
  },
  (t) => [userRef(t), unique('organizations_tenant_id_key').on(t.tenantId, t.id)],
);

/** The order in which relations, checks and answers were recorded. */
export const verificationSeq = pgSequence('verification_seq');
/**
 * Taken on insert, under the owner's lock, so it follows the order of the acts even inside one
 * transaction. Null in rows from before it existed, whose order may not be known.
 */
const recordedSeq = () =>
  bigint('seq', { mode: 'bigint' }).default(sql`nextval('verification_seq')`);

/** How two organizations relate, and when. A correction is a new row. */
export const organizationRelations = pgTable(
  'organization_relations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    fromId: uuid('from_id').notNull(),
    toId: uuid('to_id').notNull(),
    body: jsonb('body').notNull(),
    seq: recordedSeq(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('organization_relations_tenant_id_key').on(t.tenantId, t.id),
    foreignKey({
      columns: [t.tenantId, t.fromId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.toId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    check('organization_relations_two_check', sql`${t.fromId} <> ${t.toId}`),
  ],
);

/** One vacancy or engagement, wherever it is listed. */
export const openings = pgTable(
  'openings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    title: text('title').notNull(),
    requisition: text('requisition'),
    division: text('division'),
    /** The fixed rule that made it. Null: the owner did. */
    rule: text('rule'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('openings_tenant_id_key').on(t.tenantId, t.id),
    unique('openings_requisition_key').on(t.tenantId, t.userId, t.organizationId, t.requisition),
    foreignKey({
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
  ],
);

/** Which opening a source was said to list, and when that was taken back. The newest row stands. */
export const openingLinks = pgTable(
  'opening_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    sequence: integer('sequence').notNull(),
    /** Null: no longer linked. */
    openingId: uuid('opening_id'),
    reason: text('reason').notNull(),
    /** The fixed rule that made it. Null: the owner did. */
    rule: text('rule'),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('opening_links_tenant_id_key').on(t.tenantId, t.id),
    unique('opening_links_sequence_key').on(t.tenantId, t.sourceId, t.sequence),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [leadSources.tenantId, leadSources.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.openingId],
      foreignColumns: [openings.tenantId, openings.id],
    }),
  ],
);

/** One statement the owner recorded, with the words that support it. Never edited. */
export const verificationChecks = pgTable(
  'verification_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    topic: text('topic').notNull(),
    organizationId: uuid('organization_id'),
    openingId: uuid('opening_id'),
    sourceId: uuid('source_id'),
    body: jsonb('body').notNull(),
    seq: recordedSeq(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('verification_checks_tenant_id_key').on(t.tenantId, t.id),
    foreignKey({
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.openingId],
      foreignColumns: [openings.tenantId, openings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [leadSources.tenantId, leadSources.id],
    }),
    check(
      'verification_checks_scope_check',
      sql`num_nonnulls(${t.organizationId}, ${t.openingId}, ${t.sourceId}) = 1`,
    ),
  ],
);

/** The owner's answer to one exact question. New evidence makes a new question. */
export const verificationAnswers = pgTable(
  'verification_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    questionKey: text('question_key').notNull(),
    body: jsonb('body').notNull(),
    decidedOn: date('decided_on').notNull(),
    seq: recordedSeq(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('verification_answers_tenant_id_key').on(t.tenantId, t.id),
    index('verification_answers_question_idx').on(t.tenantId, t.userId, t.questionKey),
  ],
);

/** A frozen combined decision with everything it was computed from. */
export const verificationDecisions = pgTable(
  'verification_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    evaluationId: uuid('evaluation_id').notNull(),
    number: integer('number').notNull(),
    input: jsonb('input').notNull(),
    inputSha256: text('input_sha256').notNull(),
    result: jsonb('result').notNull(),
    resultSha256: text('result_sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('verification_decisions_tenant_id_key').on(t.tenantId, t.id),
    unique('verification_decisions_number_key').on(t.tenantId, t.leadId, t.number),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
    foreignKey({
      columns: [t.tenantId, t.evaluationId],
      foreignColumns: [leadEvaluations.tenantId, leadEvaluations.id],
    }),
  ],
);

const ownedBy = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
});

/** What one application would contain, exactly. Never changed: another version is another row. */
export const applicationPackets = pgTable(
  'application_packets',
  {
    ...ownedBy(),
    leadId: uuid('lead_id').notNull(),
    openingId: uuid('opening_id').notNull(),
    decisionId: uuid('decision_id').notNull(),
    manifestId: uuid('manifest_id').notNull(),
    revision: integer('revision').notNull(),
    /** Destination, form as it was read, entries with their authority, resume and blocks. */
    body: jsonb('body').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('application_packets_tenant_id_key').on(t.tenantId, t.id),
    unique('application_packets_revision_key').on(t.tenantId, t.openingId, t.revision),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
    foreignKey({
      columns: [t.tenantId, t.openingId],
      foreignColumns: [openings.tenantId, openings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.decisionId],
      foreignColumns: [verificationDecisions.tenantId, verificationDecisions.id],
    }),
  ],
);

/** The owner's standing permission. None exists until the owner gives it. */
export const applicationGrants = pgTable(
  'application_grants',
  {
    ...ownedBy(),
    /** Employers, forms, items, resume, profile versions and rules it covers. */
    body: jsonb('body').notNull(),
    perDay: integer('per_day').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [userRef(t), unique('application_grants_tenant_id_key').on(t.tenantId, t.id)],
);

/** One pass without the owner, after one discovery run, and what it came to. */
export const applicationRuns = pgTable(
  'application_runs',
  {
    ...ownedBy(),
    discoveryRunId: uuid('discovery_run_id').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    counts: jsonb('counts').notNull().default({}),
    /** Forms opened so far, whoever opened them. A takeover goes on counting. */
    formsOpened: integer('forms_opened').notNull().default(0),
    /** Whoever has it does the pass. A takeover gives it another one. */
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
  },
  (t) => [
    userRef(t),
    unique('application_runs_tenant_id_key').on(t.tenantId, t.id),
    unique('application_runs_once').on(t.tenantId, t.userId, t.discoveryRunId),
    foreignKey({
      columns: [t.tenantId, t.discoveryRunId],
      foreignColumns: [discoveryRuns.tenantId, discoveryRuns.id],
    }),
  ],
);

/** What became of one opening in one pass. Only added to, never changed. */
export const applicationVisits = pgTable(
  'application_visits',
  {
    ...ownedBy(),
    runId: uuid('run_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    openingId: uuid('opening_id'),
    packetId: uuid('packet_id'),
    result: text('result').notNull(),
    why: text('why'),
    /** The questions it is about, never what would be answered. */
    asks: jsonb('asks').notNull().default([]),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [
    userRef(t),
    index('application_visits_by_time').on(t.tenantId, t.userId, t.at),
    foreignKey({
      columns: [t.tenantId, t.runId],
      foreignColumns: [applicationRuns.tenantId, applicationRuns.id],
    }),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
    foreignKey({
      columns: [t.tenantId, t.openingId],
      foreignColumns: [openings.tenantId, openings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.packetId],
      foreignColumns: [applicationPackets.tenantId, applicationPackets.id],
    }),
  ],
);

/** The owner's word that one packet may be sent once. It ends by itself, and can be taken back. */
export const applicationAuthorizations = pgTable(
  'application_authorizations',
  {
    ...ownedBy(),
    packetId: uuid('packet_id').notNull(),
    /** The standing permission it was given under. Null: the owner approved this very packet. */
    grantId: uuid('grant_id'),
    /** With a grant: the pass that asked, and its token then. It ends when another worker takes over. */
    runId: uuid('run_id'),
    runToken: uuid('run_token'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('application_authorizations_tenant_id_key').on(t.tenantId, t.id),
    foreignKey({
      columns: [t.tenantId, t.grantId],
      foreignColumns: [applicationGrants.tenantId, applicationGrants.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.runId],
      foreignColumns: [applicationRuns.tenantId, applicationRuns.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.packetId],
      foreignColumns: [applicationPackets.tenantId, applicationPackets.id],
    }),
  ],
);

/**
 * One try at sending one packet. `reserved`: nothing about the owner has left. `sending`: it may
 * have. Then `acknowledged`, `refused` or `unknown`; or `not_sent`, only where that is certain.
 * Everything but `not_sent` keeps its posting taken for good.
 */
export const applicationAttempts = pgTable(
  'application_attempts',
  {
    ...ownedBy(),
    packetId: uuid('packet_id').notNull(),
    authorizationId: uuid('authorization_id').notNull(),
    openingId: uuid('opening_id').notNull(),
    postingKey: text('posting_key').notNull(),
    state: text('state').notNull(),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull(),
    /** Written before anything about the owner is typed. */
    sendingAt: timestamp('sending_at', { withTimezone: true }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    receipt: jsonb('receipt'),
    activityId: uuid('activity_id'),
  },
  (t) => [
    userRef(t),
    unique('application_attempts_tenant_id_key').on(t.tenantId, t.id),
    // The owner's word is used up by the attempt it was given for, also when nothing was sent.
    uniqueIndex('application_attempts_one_per_word').on(t.tenantId, t.authorizationId),
    uniqueIndex('application_attempts_one_per_posting')
      .on(t.tenantId, t.userId, t.postingKey)
      .where(sql`${t.state} <> 'not_sent'`),
    uniqueIndex('application_attempts_one_per_opening')
      .on(t.tenantId, t.userId, t.openingId)
      .where(sql`${t.state} <> 'not_sent'`),
    check(
      'application_attempts_state_check',
      sql`${t.state} in ('reserved', 'sending', 'acknowledged', 'refused', 'unknown', 'not_sent')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.packetId],
      foreignColumns: [applicationPackets.tenantId, applicationPackets.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.authorizationId],
      foreignColumns: [applicationAuthorizations.tenantId, applicationAuthorizations.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.openingId],
      foreignColumns: [openings.tenantId, openings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.activityId],
      foreignColumns: [ledgerActivities.tenantId, ledgerActivities.id],
    }),
  ],
);

/** Every state an attempt went through, in order. Only ever added to. */
export const applicationEvents = pgTable(
  'application_events',
  {
    ...ownedBy(),
    attemptId: uuid('attempt_id').notNull(),
    sequence: integer('sequence').notNull(),
    state: text('state').notNull(),
    detail: text('detail'),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [
    userRef(t),
    unique('application_events_sequence_key').on(t.tenantId, t.attemptId, t.sequence),
    foreignKey({
      columns: [t.tenantId, t.attemptId],
      foreignColumns: [applicationAttempts.tenantId, applicationAttempts.id],
    }),
  ],
);

/**
 * What public pages say about an employer, with their words. Every reading is a new row, and the
 * newest counts. It names no principle: what follows from it is worked out when a lead is verified.
 */
export const employerDossiers = pgTable(
  'employer_dossiers',
  {
    ...ownedBy(),
    organizationId: uuid('organization_id').notNull(),
    /** Who read the pages. `collected/1`: nobody yet. */
    reader: text('reader').notNull(),
    body: jsonb('body').notNull(),
    /** The stored words of each page, by its place in the dossier. */
    texts: jsonb('texts').notNull(),
    sha256: text('sha256').notNull(),
    seq: recordedSeq(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('employer_dossiers_tenant_id_key').on(t.tenantId, t.id),
    index('employer_dossiers_newest').on(t.tenantId, t.userId, t.organizationId, t.seq),
    foreignKey({
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
  ],
);

/**
 * The owner's standard for how much research is enough. The newest row counts. No row, or one
 * without a body: research is shown and decides nothing.
 */
export const researchStandards = pgTable(
  'research_standards',
  {
    ...ownedBy(),
    body: jsonb('body'),
    sha256: text('sha256'),
    seq: recordedSeq(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('research_standards_tenant_id_key').on(t.tenantId, t.id),
    check('research_standards_whole_check', sql`(${t.body} is null) = (${t.sha256} is null)`),
  ],
);

/**
 * What the owner said about their ChatGPT account: no credits, and automatic reload off. It is a
 * statement of its own and outlives any permission: it holds until it is too old, the account is
 * another one, or something speaks against it.
 */
export const inferenceConfirmations = pgTable(
  'inference_confirmations',
  {
    ...ownedBy(),
    saidAt: timestamp('said_at', { withTimezone: true }).notNull(),
    /** Digest of the account it was first used with, set once. */
    account: text('account'),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBecause: text('withdrawn_because'),
  },
  (t) => [
    userRef(t),
    uniqueIndex('inference_confirmations_one_held')
      .on(t.tenantId, t.userId)
      .where(sql`${t.withdrawnAt} is null`),
  ],
);

/**
 * The owner's permission to have a model read public postings: how much and how long. Only ever
 * ended, never changed.
 */
export const inferencePermissions = pgTable(
  'inference_permissions',
  {
    ...ownedBy(),
    /** When the owner's word on their account was given that it rests on. */
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull(),
    model: text('model').notNull(),
    maxCalls: integer('max_calls').notNull(),
    maxPerDay: integer('max_per_day').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBecause: text('ended_because'),
  },
  (t) => [
    userRef(t),
    unique('inference_permissions_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('inference_permissions_one_open')
      .on(t.tenantId, t.userId)
      .where(sql`${t.endedAt} is null`),
    check('inference_permissions_limits_check', sql`${t.maxCalls} > 0 and ${t.maxPerDay} > 0`),
  ],
);

/** Every call to the model, written before it is made, so that one that broke off counts too. */
export const inferenceCalls = pgTable(
  'inference_calls',
  {
    ...ownedBy(),
    permissionId: uuid('permission_id').notNull(),
    /** Which operation, see `inference_operations`. */
    key: text('key').notNull(),
    prompt: text('prompt').notNull(),
    /** What was read: the text of a posting, or the pages about an employer. */
    observationId: uuid('observation_id'),
    dossierId: uuid('dossier_id'),
    /** Or what was looked for on the web, such as `search linkedin` or `listing indeed:0a1b`. */
    subject: text('subject'),
    model: text('model').notNull(),
    /** Digests of the image that asked and of the CLI that answered. See `liveProof`. */
    build: text('build').notNull(),
    cli: text('cli').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    elapsedMs: integer('elapsed_ms'),
    /** `done`, or a reason. Null while it runs, and for one that broke off. */
    outcome: text('outcome'),
    /** What was wrong with the reply: codes, field names and limits, none of its words. */
    issues: jsonb('issues'),
  },
  (t) => [
    userRef(t),
    index('inference_calls_when').on(t.tenantId, t.userId, t.startedAt),
    foreignKey({
      columns: [t.tenantId, t.permissionId],
      foreignColumns: [inferencePermissions.tenantId, inferencePermissions.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.observationId],
      foreignColumns: [leadObservations.tenantId, leadObservations.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.dossierId],
      foreignColumns: [employerDossiers.tenantId, employerDossiers.id],
    }),
    check(
      'inference_calls_issues_check',
      sql`${t.issues} is null or (jsonb_typeof(${t.issues}) = 'array' and length(${t.issues}::text) <= 20000)`,
    ),
    check(
      'inference_calls_about_check',
      sql`num_nonnulls(${t.observationId}, ${t.dossierId}, ${t.subject}) = 1`,
    ),
  ],
);

// ---------------------------------------------------------------------------------------------
// Unattended work: what web searches found, what a model made of each posting, and every pass.
// ---------------------------------------------------------------------------------------------

/** A posting on LinkedIn or Indeed that a web search returned. It becomes a lead once it was read. */
export const webListings = pgTable(
  'web_listings',
  {
    ...ownedBy(),
    /** `linkedin:7`, `indeed:0123456789abcdef`. */
    key: text('key').notNull(),
    site: text('site').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    snippet: text('snippet').notNull(),
    state: text('state').notNull().default('found'),
    tries: integer('tries').notNull().default(0),
    /** Not before this moment. */
    nextAt: timestamp('next_at', { withTimezone: true }).notNull(),
    /** What was read, as its reader gave it. */
    listing: jsonb('listing'),
    /** The posting it counts as: its own key, or that of the same one on the employer's board. */
    sameAs: text('same_as'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (t) => [
    userRef(t),
    unique('web_listings_key').on(t.tenantId, t.userId, t.key),
    index('web_listings_due').on(t.tenantId, t.userId, t.state, t.nextAt),
    check('web_listings_site_check', sql`${t.site} in ('linkedin','indeed')`),
    check(
      'web_listings_state_check',
      sql`${t.state} in ('found','read','closed','not_readable','passed_over')`,
    ),
  ],
);

/** One text of a posting held against the owner's background and policy. Advice: it permits nothing. */
export const postingAssessments = pgTable(
  'posting_assessments',
  {
    ...ownedBy(),
    leadId: uuid('lead_id').notNull(),
    observationId: uuid('observation_id').notNull(),
    prompt: text('prompt').notNull(),
    /** Digest of the background and the policy it was held against. */
    basis: text('basis').notNull(),
    /** After the checks. Null when nothing of the reply could be used. */
    recommendation: text('recommendation'),
    score: integer('score').notNull(),
    body: jsonb('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('posting_assessments_once').on(t.tenantId, t.observationId, t.prompt, t.basis),
    index('posting_assessments_lead').on(t.tenantId, t.userId, t.leadId),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
    foreignKey({
      columns: [t.tenantId, t.observationId],
      foreignColumns: [leadObservations.tenantId, leadObservations.id],
    }),
    check(
      'posting_assessments_recommendation_check',
      sql`${t.recommendation} in ('pursue','investigate','deprioritize','reject')`,
    ),
  ],
);

/** The owner turned an opening down. Taking it back ends the row and keeps it. */
export const postingRejections = pgTable(
  'posting_rejections',
  {
    ...ownedBy(),
    leadId: uuid('lead_id').notNull(),
    /** In the owner's own words. */
    reason: text('reason').notNull(),
    createdAt: createdAt(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  },
  (t) => [
    userRef(t),
    uniqueIndex('posting_rejections_one_held')
      .on(t.tenantId, t.userId, t.leadId)
      .where(sql`${t.withdrawnAt} is null`),
    foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [leads.tenantId, leads.id] }),
  ],
);

/** Where the public pages of an employer are, looked up once for all of its postings. */
export const employerSources = pgTable(
  'employer_sources',
  {
    ...ownedBy(),
    /** Its name without case and legal form, or the board that a posting is on. */
    nameKey: text('name_key').notNull(),
    name: text('name').notNull(),
    state: text('state').notNull().default('wanted'),
    tries: integer('tries').notNull().default(0),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull(),
    /** What the search was given to tell it from others of the same name. */
    posting: text('posting').notNull(),
    site: text('site'),
    domain: text('domain'),
    body: jsonb('body'),
    lookedAt: timestamp('looked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    userRef(t),
    unique('employer_sources_name').on(t.tenantId, t.userId, t.nameKey),
    check('employer_sources_state_check', sql`${t.state} in ('wanted','found','not_found')`),
  ],
);

/** One pass of the unattended work, with what each step came to. */
export const workPasses = pgTable(
  'work_passes',
  {
    ...ownedBy(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: text('status').notNull().default('running'),
    /** Whether the clock started it, and not a person. */
    scheduled: boolean('scheduled').notNull(),
    steps: jsonb('steps').notNull(),
  },
  (t) => [
    userRef(t),
    index('work_passes_when').on(t.tenantId, t.userId, t.startedAt),
    check(
      'work_passes_status_check',
      sql`${t.status} in ('running','finished','partial','stopped','failed','abandoned')`,
    ),
  ],
);
