import 'server-only';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkIdleConnectionsOnly, mssqlDb, sqliteDb, type Db } from '../db/client';
import { setErrorSink } from './server-log';
import { errorEventSink } from './error-events';

export function openPlatformDatabase(file = process.env.PLATFORM_DATABASE_PATH || join(process.cwd(), 'data', 'platform.sqlite')) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS platform_users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT, active INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS platform_projects (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES platform_organizations(id),
      name TEXT NOT NULL, website TEXT NOT NULL, timezone TEXT NOT NULL, product_pack TEXT NOT NULL,
      enabled_modules TEXT NOT NULL, UNIQUE(id, organization_id)
    );
    CREATE TABLE IF NOT EXISTS platform_memberships (
      user_id TEXT NOT NULL REFERENCES platform_users(id), organization_id TEXT NOT NULL,
      project_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','editor','analyst','viewer')),
      active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(user_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE IF NOT EXISTS platform_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL,
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, operation TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(1,datetime('now'));
  `);
  const hasMarketingMigration = Boolean(db.prepare('SELECT version FROM platform_migrations WHERE version=2').get());
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS platform_campaigns (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        payload TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE INDEX IF NOT EXISTS platform_campaign_scope ON platform_campaigns(organization_id,project_id,updated_at);
      CREATE TABLE IF NOT EXISTS platform_content_history (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        payload TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE INDEX IF NOT EXISTS platform_content_scope ON platform_content_history(organization_id,project_id,updated_at);
      CREATE TABLE IF NOT EXISTS platform_connections (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        provider TEXT NOT NULL, integration_id TEXT NOT NULL, account_name TEXT NOT NULL,
        encrypted_credentials TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id),
        UNIQUE(organization_id,project_id,provider,integration_id)
      );
      INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(2,datetime('now'));
    `);
    // Upgrade only the known initial standard profile; preserve future custom module sets.
    if (!hasMarketingMigration) db.prepare("UPDATE platform_projects SET enabled_modules=? WHERE product_pack='standard' AND enabled_modules=?")
      .run(JSON.stringify(['campaigns', 'library', 'project']), JSON.stringify(['project']));
  })();
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS platform_project_settings (
        project_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL,
        language TEXT NOT NULL, brand_voice TEXT NOT NULL, goals TEXT NOT NULL,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(3,datetime('now'));
    `);
  })();
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS platform_connection_checks (
        connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id),
        revision TEXT NOT NULL, status TEXT NOT NULL, checked_at TEXT NOT NULL, message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS platform_jobs (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_users(id), connection_id TEXT NOT NULL REFERENCES platform_connections(id),
        revision TEXT NOT NULL, idempotency_key TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id),
        UNIQUE(organization_id,project_id,idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS platform_job_scope ON platform_jobs(organization_id,project_id,created_at);
      INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(4,datetime('now'));
    `);
  })();
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_oauth_requests (
      state_hash TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      actor_id TEXT NOT NULL REFERENCES platform_users(id), browser_hash TEXT NOT NULL,
      provider TEXT NOT NULL, resource TEXT NOT NULL, account_name TEXT NOT NULL,
      encrypted_verifier TEXT NOT NULL, expires_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(5,datetime('now'));
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_social_accounts (
      connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id),
      platform TEXT NOT NULL CHECK(platform IN ('linkedin','twitter')), account_id TEXT NOT NULL, expires_at INTEGER
    );
    INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(6,datetime('now'));
  `);
  if (!(db.prepare('PRAGMA table_info(platform_social_accounts)').all() as { name: string }[]).some(column => column.name === 'expires_at')) db.exec('ALTER TABLE platform_social_accounts ADD COLUMN expires_at INTEGER');
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=7').get()) db.transaction(() => {
    db.exec(`
      CREATE TABLE platform_social_accounts_v7 (
        connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id),
        platform TEXT NOT NULL CHECK(platform IN ('linkedin','twitter','facebook','instagram')),
        account_id TEXT NOT NULL, expires_at INTEGER, page_id TEXT, graph_version TEXT
      );
      INSERT INTO platform_social_accounts_v7(connection_id,platform,account_id,expires_at) SELECT connection_id,platform,account_id,expires_at FROM platform_social_accounts;
      DROP TABLE platform_social_accounts;
      ALTER TABLE platform_social_accounts_v7 RENAME TO platform_social_accounts;
      INSERT INTO platform_migrations(version,applied_at) VALUES(7,datetime('now'));
    `);
  })();
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_usage (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, period TEXT NOT NULL, resource TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(organization_id,project_id,period,resource),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE IF NOT EXISTS platform_work_items (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      title TEXT NOT NULL, campaign_id TEXT, due_at TEXT NOT NULL, status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX IF NOT EXISTS platform_work_scope ON platform_work_items(organization_id,project_id,due_at);
    CREATE TABLE IF NOT EXISTS platform_metric_entries (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      goal_id TEXT NOT NULL, stage_index INTEGER NOT NULL, value REAL NOT NULL,
      observed_at TEXT NOT NULL, source TEXT NOT NULL, note TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE IF NOT EXISTS platform_enrollments (
      token_hash TEXT PRIMARY KEY, issuer_id TEXT NOT NULL, organization_id TEXT, project_id TEXT,
      username TEXT NOT NULL, role TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS platform_login_limits (
      key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_user_security (
      user_id TEXT PRIMARY KEY REFERENCES platform_users(id), version INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO platform_migrations(version,applied_at) VALUES(8,datetime('now'));
  `);
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=9').get()) db.transaction(() => {
    db.prepare("UPDATE platform_projects SET enabled_modules=? WHERE product_pack='standard' AND enabled_modules=?")
      .run(JSON.stringify(['dashboard','campaigns','library','calendar','analytics','project']), JSON.stringify(['campaigns','library','project']));
    db.prepare("INSERT INTO platform_migrations(version,applied_at) VALUES(9,datetime('now'))").run();
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=10').get()) db.transaction(()=>{
    db.prepare("UPDATE platform_projects SET enabled_modules=? WHERE product_pack='standard' AND enabled_modules=?").run(JSON.stringify(['dashboard','campaigns','library','seo','calendar','analytics','project']),JSON.stringify(['dashboard','campaigns','library','calendar','analytics','project']));
    db.prepare("INSERT INTO platform_migrations(version,applied_at) VALUES(10,datetime('now'))").run();
  })();
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=11').get()) db.transaction(() => {
    db.exec(`
      CREATE UNIQUE INDEX platform_connection_scope_id ON platform_connections(id,organization_id,project_id);
      CREATE TABLE platform_product_sources (
        connection_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        version INTEGER NOT NULL, config_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0,
        preview_at TEXT, preview_revision TEXT, last_synced_at TEXT,
        encrypted_checkpoint TEXT NOT NULL DEFAULT '',
        UNIQUE(connection_id,organization_id,project_id),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      CREATE TABLE platform_product_source_versions (
        connection_id TEXT NOT NULL, version INTEGER NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        config_json TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(connection_id,version), UNIQUE(connection_id,version,organization_id,project_id),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_product_sources(connection_id,organization_id,project_id)
      );
      CREATE TABLE platform_product_records (
        connection_id TEXT NOT NULL, version INTEGER NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        external_id TEXT NOT NULL, entity_type TEXT NOT NULL, attributes_json TEXT NOT NULL,
        observed_at TEXT NOT NULL, received_at TEXT NOT NULL,
        PRIMARY KEY(connection_id,version,external_id),
        FOREIGN KEY(connection_id,version,organization_id,project_id) REFERENCES platform_product_source_versions(connection_id,version,organization_id,project_id)
      );
      CREATE INDEX platform_product_record_scope ON platform_product_records(organization_id,project_id,connection_id,version);
      ALTER TABLE platform_jobs ADD COLUMN job_type TEXT NOT NULL DEFAULT 'connection.verify';
      INSERT INTO platform_migrations(version,applied_at) VALUES(11,datetime('now'));
    `);
  })();
  if (!(db.prepare('PRAGMA table_info(platform_product_sources)').all() as {name:string}[]).some(column=>column.name==='paused')) db.exec('ALTER TABLE platform_product_sources ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=12').get()) db.transaction(()=>{
    db.exec(`
      ALTER TABLE platform_product_sources ADD COLUMN webhook_actor_id TEXT REFERENCES platform_users(id);
      CREATE TABLE platform_product_events (
        connection_id TEXT NOT NULL, event_id TEXT NOT NULL, version INTEGER NOT NULL,
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, entity_id TEXT NOT NULL,
        event_name TEXT NOT NULL, attributes_json TEXT NOT NULL, consent_json TEXT,
        occurred_at TEXT NOT NULL, received_at TEXT NOT NULL,
        PRIMARY KEY(connection_id,event_id),
        FOREIGN KEY(connection_id,version,organization_id,project_id) REFERENCES platform_product_source_versions(connection_id,version,organization_id,project_id)
      );
      CREATE INDEX platform_product_event_scope ON platform_product_events(organization_id,project_id,received_at);
      CREATE INDEX platform_product_event_age ON platform_product_events(received_at);
      CREATE INDEX platform_product_record_age ON platform_product_records(received_at);
      CREATE TABLE platform_product_event_receipts (
        connection_id TEXT NOT NULL, event_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        digest TEXT NOT NULL, received_at TEXT NOT NULL, PRIMARY KEY(connection_id,event_id),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_product_sources(connection_id,organization_id,project_id)
      );
      CREATE INDEX platform_product_receipt_age ON platform_product_event_receipts(received_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(12,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=13').get())db.transaction(()=>{
    db.exec(`
      ALTER TABLE platform_product_sources ADD COLUMN event_coverage_from TEXT;
      UPDATE platform_product_sources SET event_coverage_from=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE enabled=1 AND connection_id IN (SELECT id FROM platform_connections WHERE provider='product_webhook' AND active=1);
      CREATE TABLE platform_segments (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        name TEXT NOT NULL, version INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(id,organization_id,project_id),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE TABLE platform_segment_versions (
        segment_id TEXT NOT NULL, version INTEGER NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        source_id TEXT NOT NULL, source_version INTEGER NOT NULL, definition_json TEXT NOT NULL,
        created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES platform_users(id),
        PRIMARY KEY(segment_id,version), UNIQUE(segment_id,version,organization_id,project_id),
        FOREIGN KEY(segment_id,organization_id,project_id) REFERENCES platform_segments(id,organization_id,project_id),
        FOREIGN KEY(source_id,source_version,organization_id,project_id) REFERENCES platform_product_source_versions(connection_id,version,organization_id,project_id)
      );
      CREATE TABLE platform_segment_previews (
        segment_id TEXT NOT NULL, version INTEGER NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        rule_digest TEXT NOT NULL, data_revision TEXT NOT NULL, counts_json TEXT NOT NULL, computed_at TEXT NOT NULL,
        PRIMARY KEY(segment_id,version),
        FOREIGN KEY(segment_id,version,organization_id,project_id) REFERENCES platform_segment_versions(segment_id,version,organization_id,project_id)
      );
      CREATE INDEX platform_segment_scope ON platform_segments(organization_id,project_id,updated_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(13,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=14').get())db.transaction(()=>{
    db.exec(`
      CREATE UNIQUE INDEX platform_campaign_scoped_identity ON platform_campaigns(id,organization_id,project_id);
      CREATE TABLE platform_campaign_preflights (
        campaign_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        content_digest TEXT NOT NULL, data_revision TEXT NOT NULL, counts_json TEXT NOT NULL,
        checked_at TEXT NOT NULL, checked_by TEXT NOT NULL REFERENCES platform_users(id),
        FOREIGN KEY(campaign_id,organization_id,project_id) REFERENCES platform_campaigns(id,organization_id,project_id) ON DELETE CASCADE
      );
      CREATE TABLE platform_campaign_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL, content_digest TEXT NOT NULL, data_revision TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('approved','rejected','revoked')),
        note TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES platform_users(id), created_at TEXT NOT NULL,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE INDEX platform_campaign_review_scope ON platform_campaign_reviews(organization_id,project_id,campaign_id,id);
      INSERT INTO platform_migrations(version,applied_at) VALUES(14,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=15').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_email_state (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(organization_id,project_id),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE TABLE platform_email_mappings (
        source_id TEXT PRIMARY KEY, source_version INTEGER NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        field TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(source_id,source_version,organization_id,project_id) REFERENCES platform_product_source_versions(connection_id,version,organization_id,project_id)
      );
      CREATE TABLE platform_email_consents (
        id INTEGER PRIMARY KEY AUTOINCREMENT, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        contact_key TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('reviewed','withdrawn','revoked')),
        encrypted_evidence TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES platform_users(id), created_at TEXT NOT NULL,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE INDEX platform_email_consent_contact ON platform_email_consents(organization_id,project_id,contact_key,id);
      CREATE TABLE platform_email_blocks (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, email_key TEXT NOT NULL,
        masked_email TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(organization_id,project_id,email_key),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE TABLE platform_email_entity_blocks (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, source_id TEXT NOT NULL, entity_key TEXT NOT NULL,
        created_at TEXT NOT NULL, PRIMARY KEY(organization_id,project_id,source_id,entity_key),
        FOREIGN KEY(source_id,organization_id,project_id) REFERENCES platform_product_sources(connection_id,organization_id,project_id)
      );
      CREATE TABLE platform_email_unsubscribe (
        token_hash TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        source_id TEXT NOT NULL, entity_key TEXT NOT NULL, email_key TEXT NOT NULL, masked_email TEXT NOT NULL,
        expires_at TEXT NOT NULL, used_at TEXT,
        FOREIGN KEY(source_id,organization_id,project_id) REFERENCES platform_product_sources(connection_id,organization_id,project_id)
      );
      CREATE INDEX platform_email_unsubscribe_expiry ON platform_email_unsubscribe(expires_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(15,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=16').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_email_sender (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
        connection_revision TEXT NOT NULL, domain TEXT NOT NULL, masked_sender TEXT NOT NULL,
        max_recipients INTEGER NOT NULL CHECK(max_recipients BETWEEN 1 AND 5), revision INTEGER NOT NULL,
        manager_id TEXT NOT NULL REFERENCES platform_users(id), challenge_hash TEXT NOT NULL,
        encrypted_challenge TEXT NOT NULL, challenge_expires_at TEXT NOT NULL,
        verified_at TEXT, checked_at TEXT, last_error TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
        PRIMARY KEY(organization_id,project_id),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      CREATE TABLE platform_email_pilot_allowlist (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, email_key TEXT NOT NULL,
        masked_email TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        granted_by TEXT NOT NULL REFERENCES platform_users(id), updated_at TEXT NOT NULL,
        PRIMARY KEY(organization_id,project_id,email_key),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      INSERT INTO platform_migrations(version,applied_at) VALUES(16,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=17').get())db.transaction(()=>{
    db.exec(`
      CREATE UNIQUE INDEX platform_job_scoped_identity ON platform_jobs(id,organization_id,project_id);
      CREATE TABLE platform_email_pilots (
        job_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL, campaign_name TEXT NOT NULL, review_id INTEGER NOT NULL,
        encrypted_snapshot TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'pending',
        UNIQUE(job_id,organization_id,project_id),
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_jobs(id,organization_id,project_id)
      );
      CREATE INDEX platform_email_pilot_campaign ON platform_email_pilots(organization_id,project_id,campaign_id);
      CREATE TABLE platform_email_pilot_recipients (
        job_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 5), email_key TEXT NOT NULL,
        masked_email TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','checking','validated','skipped','uncertain','cancelled')),
        reason TEXT, updated_at TEXT NOT NULL,
        PRIMARY KEY(job_id,position), UNIQUE(job_id,email_key),
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_email_pilots(job_id,organization_id,project_id)
      );
      INSERT INTO platform_migrations(version,applied_at) VALUES(17,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=18').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_email_ses (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
        binding_revision TEXT NOT NULL, revision INTEGER NOT NULL, manager_id TEXT NOT NULL REFERENCES platform_users(id),
        region TEXT NOT NULL, configuration_set TEXT NOT NULL, topic_arn TEXT NOT NULL UNIQUE,
        encrypted_credentials TEXT NOT NULL, checked_at TEXT, proof_json TEXT, last_error TEXT NOT NULL DEFAULT '',
        feedback_observed_at TEXT, last_submit_at TEXT,
        PRIMARY KEY(organization_id,project_id),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      ALTER TABLE platform_email_pilots ADD COLUMN mode TEXT NOT NULL DEFAULT 'rehearsal' CHECK(mode IN ('rehearsal','send'));
      CREATE TABLE platform_email_pilot_recipients_v18 (
        job_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 5), email_key TEXT NOT NULL, masked_email TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','checking','validated','skipped','uncertain','cancelled','submitting','accepted','rejected','delivered','bounced','complained')),
        reason TEXT, updated_at TEXT NOT NULL, encrypted_message TEXT, provider_message_id TEXT,
        PRIMARY KEY(job_id,position), UNIQUE(job_id,email_key), UNIQUE(job_id,position,organization_id,project_id),
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_email_pilots(job_id,organization_id,project_id)
      );
      INSERT INTO platform_email_pilot_recipients_v18(job_id,organization_id,project_id,position,email_key,masked_email,state,reason,updated_at)
        SELECT job_id,organization_id,project_id,position,email_key,masked_email,state,reason,updated_at FROM platform_email_pilot_recipients;
      DROP TABLE platform_email_pilot_recipients;
      ALTER TABLE platform_email_pilot_recipients_v18 RENAME TO platform_email_pilot_recipients;
      CREATE TABLE platform_email_send_reservations (
        job_id TEXT NOT NULL, position INTEGER NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL, content_digest TEXT NOT NULL, email_key TEXT NOT NULL, day TEXT NOT NULL,
        attempt_id TEXT NOT NULL UNIQUE, submitted_at TEXT,
        PRIMARY KEY(job_id,position), UNIQUE(organization_id,project_id,campaign_id,content_digest,email_key),
        UNIQUE(organization_id,project_id,day,email_key),
        FOREIGN KEY(job_id,position,organization_id,project_id) REFERENCES platform_email_pilot_recipients(job_id,position,organization_id,project_id)
      );
      CREATE TABLE platform_email_ses_receipts (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, message_id TEXT NOT NULL,
        digest TEXT NOT NULL, event_type TEXT NOT NULL, received_at TEXT NOT NULL,
        PRIMARY KEY(organization_id,project_id,message_id),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE TABLE platform_email_ses_topics (
        topic_arn TEXT NOT NULL, connection_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        manager_id TEXT NOT NULL REFERENCES platform_users(id), created_at TEXT NOT NULL,
        PRIMARY KEY(topic_arn,connection_id),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      INSERT INTO platform_migrations(version,applied_at) VALUES(18,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=19').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_measurement_bindings (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        goal_id TEXT NOT NULL, stage_index INTEGER NOT NULL, goal_signature TEXT NOT NULL,
        connection_id TEXT NOT NULL, provider TEXT NOT NULL, source_version INTEGER,
        definition_json TEXT NOT NULL, version INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
        manager_id TEXT NOT NULL REFERENCES platform_users(id), next_sync_at TEXT, updated_at TEXT NOT NULL,
        UNIQUE(id,organization_id,project_id), UNIQUE(organization_id,project_id,goal_id,stage_index),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      CREATE INDEX platform_measurement_due ON platform_measurement_bindings(enabled,next_sync_at);
      ALTER TABLE platform_metric_entries ADD COLUMN binding_id TEXT REFERENCES platform_measurement_bindings(id);
      ALTER TABLE platform_metric_entries ADD COLUMN binding_version INTEGER;
      ALTER TABLE platform_metric_entries ADD COLUMN period_from TEXT;
      ALTER TABLE platform_metric_entries ADD COLUMN period_to TEXT;
      ALTER TABLE platform_metric_entries ADD COLUMN provenance_json TEXT;
      CREATE UNIQUE INDEX platform_metric_automatic_identity ON platform_metric_entries(organization_id,project_id,binding_id,binding_version,period_from,period_to);
      CREATE TABLE platform_measurement_syncs (
        job_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        binding_id TEXT NOT NULL, binding_version INTEGER NOT NULL,
        date_from TEXT NOT NULL, date_to TEXT NOT NULL, snapshot_json TEXT NOT NULL,
        result_status TEXT NOT NULL DEFAULT 'pending', reason TEXT, timezone TEXT NOT NULL DEFAULT '',
        row_count INTEGER NOT NULL DEFAULT 0, checked_at TEXT, result_value REAL,
        metric_entry_id TEXT REFERENCES platform_metric_entries(id) ON DELETE SET NULL,
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_jobs(id,organization_id,project_id),
        FOREIGN KEY(binding_id,organization_id,project_id) REFERENCES platform_measurement_bindings(id,organization_id,project_id)
      );
      CREATE INDEX platform_measurement_scope ON platform_measurement_syncs(organization_id,project_id,binding_id,date_from,date_to);
      INSERT INTO platform_migrations(version,applied_at) VALUES(19,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=20').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_social_publish_checks (
        connection_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        revision TEXT NOT NULL, configuration_revision TEXT NOT NULL, manager_id TEXT NOT NULL REFERENCES platform_users(id),
        checked_at TEXT NOT NULL, expires_at TEXT NOT NULL,
        check_id TEXT NOT NULL,
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      CREATE TABLE platform_social_publications (
        job_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('content','campaign')), source_id TEXT NOT NULL,
        source_digest TEXT NOT NULL, body_digest TEXT NOT NULL, encrypted_snapshot TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('rehearsal','publish')), state TEXT NOT NULL DEFAULT 'pending',
        scheduled_at TEXT NOT NULL, timezone TEXT NOT NULL, configuration_revision TEXT NOT NULL,
        submitted_at TEXT, provider_post_id TEXT, provider_url TEXT, reason TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_jobs(id,organization_id,project_id)
      );
      CREATE INDEX platform_social_publication_scope ON platform_social_publications(organization_id,project_id,scheduled_at);
      CREATE INDEX platform_social_publication_due ON platform_social_publications(state,scheduled_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(20,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=21').get())db.transaction(()=>{
    db.exec(`
      ALTER TABLE platform_social_publications ADD COLUMN preparation_started_at TEXT;
      ALTER TABLE platform_social_publications ADD COLUMN provider_container_id TEXT;
      ALTER TABLE platform_social_publications ADD COLUMN next_check_at TEXT;
      ALTER TABLE platform_social_publications ADD COLUMN image_bytes INTEGER NOT NULL DEFAULT 0;
      INSERT INTO platform_migrations(version,applied_at) VALUES(21,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=22').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_account_emails (
        user_id TEXT PRIMARY KEY REFERENCES platform_users(id),
        email TEXT NOT NULL UNIQUE COLLATE NOCASE, verified_at TEXT NOT NULL
      );
      CREATE TABLE platform_identity_challenges (
        token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('verify','reset','signup')),
        user_id TEXT REFERENCES platform_users(id), email TEXT NOT NULL COLLATE NOCASE,
        security_version INTEGER NOT NULL, configuration_revision TEXT NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER,
        encrypted_delivery TEXT NOT NULL,
        delivery_state TEXT NOT NULL CHECK(delivery_state IN ('queued','submitted','sent','uncertain','blocked'))
      );
      CREATE INDEX platform_identity_due ON platform_identity_challenges(delivery_state,expires_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(22,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=23').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_usage_reservations (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_users(id),
        resource TEXT NOT NULL CHECK(resource IN ('ai','audits')), period TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('reserved','committed','released')),
        created_at TEXT NOT NULL, settled_at TEXT,
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE INDEX platform_usage_reservation_scope ON platform_usage_reservations(organization_id,project_id,period,created_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(23,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=24').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_billing_orders (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_users(id),
        idempotency_key TEXT NOT NULL, request_digest TEXT NOT NULL,
        configuration_revision TEXT NOT NULL, merchant_revision TEXT NOT NULL, plan_id TEXT NOT NULL, plan_name TEXT NOT NULL,
        cadence TEXT NOT NULL CHECK(cadence IN ('monthly','yearly')),
        amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 100 AND 1000000),
        currency TEXT NOT NULL CHECK(currency='USD'), test_mode INTEGER NOT NULL CHECK(test_mode=1),
        state TEXT NOT NULL CHECK(state IN ('preparing','pending','test_paid','test_failed','rejected','uncertain','review')),
        encrypted_token TEXT NOT NULL DEFAULT '', notification_digest TEXT,
        created_at TEXT NOT NULL, expires_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(organization_id,project_id,idempotency_key),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      CREATE INDEX platform_billing_order_scope ON platform_billing_orders(organization_id,project_id,created_at);
      CREATE UNIQUE INDEX platform_billing_order_active ON platform_billing_orders(organization_id,project_id)
        WHERE state IN ('preparing','pending','uncertain');
      INSERT INTO platform_migrations(version,applied_at) VALUES(24,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=25').get())db.transaction(()=>{
    db.exec(`
      CREATE TABLE platform_project_entitlements (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('pilot','trial')),
        trial_owner_id TEXT UNIQUE REFERENCES platform_users(id),
        started_at TEXT NOT NULL, ends_at TEXT,
        CHECK((mode='pilot' AND ends_at IS NULL AND trial_owner_id IS NULL) OR (mode='trial' AND ends_at IS NOT NULL AND trial_owner_id IS NOT NULL)),
        PRIMARY KEY(organization_id,project_id),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      INSERT INTO platform_project_entitlements(organization_id,project_id,mode,started_at)
        SELECT organization_id,id,'pilot',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM platform_projects WHERE product_pack='standard';
      CREATE TABLE platform_plan_preferences (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        plan_id TEXT NOT NULL CHECK(plan_id IN ('launch','growth')), catalog_version TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_users(id), updated_at TEXT NOT NULL,
        PRIMARY KEY(organization_id,project_id),
        FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
      );
      INSERT INTO platform_migrations(version,applied_at) VALUES(25,datetime('now'));
    `);
  })();
  if(!db.prepare('SELECT version FROM platform_migrations WHERE version=26').get())db.transaction(()=>{
    db.exec(`
      ALTER TABLE platform_billing_orders ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE platform_billing_orders ADD COLUMN settlement_source TEXT CHECK(settlement_source IN ('notification','status_inquiry'));
      UPDATE platform_billing_orders SET settlement_source='notification' WHERE notification_digest IS NOT NULL AND state IN ('test_paid','test_failed');
      CREATE UNIQUE INDEX platform_billing_order_identity ON platform_billing_orders(id,organization_id,project_id);
      CREATE TABLE platform_billing_checks (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, order_id TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_users(id), idempotency_key TEXT NOT NULL, request_digest TEXT NOT NULL,
        expected_revision INTEGER NOT NULL, merchant_revision TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK(outcome IN ('checking','confirmed','not_confirmed','mismatch','unavailable','changed')),
        reason TEXT CHECK(reason IN ('matched','no_confirmed_payment','provider_unavailable','invalid_response','details_mismatch','refund_observed','configuration_changed','authority_lost','order_changed','interrupted','review_required','contradicting_result')),
        created_at TEXT NOT NULL, completed_at TEXT,
        UNIQUE(organization_id,project_id,idempotency_key),
        FOREIGN KEY(order_id,organization_id,project_id) REFERENCES platform_billing_orders(id,organization_id,project_id)
      );
      CREATE INDEX platform_billing_check_scope ON platform_billing_checks(organization_id,project_id,created_at);
      CREATE INDEX platform_billing_check_order ON platform_billing_checks(order_id,created_at);
      CREATE UNIQUE INDEX platform_billing_check_active ON platform_billing_checks(order_id) WHERE outcome='checking';
      INSERT INTO platform_migrations(version,applied_at) VALUES(26,datetime('now'));
    `);
  })();
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=27').get()) db.transaction(() => {
    db.exec(`
      CREATE TABLE platform_operation_metadata (
        key TEXT PRIMARY KEY CHECK(key='database_id'), value TEXT NOT NULL CHECK(length(value)=36)
      );
      CREATE TABLE platform_worker_observations (
        component TEXT PRIMARY KEY CHECK(component='platform-worker'),
        run_id TEXT NOT NULL, first_observed_at TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
        outcome TEXT NOT NULL CHECK(outcome IN ('running','completed','partial','failed')),
        last_success_at TEXT, checked INTEGER NOT NULL DEFAULT 0 CHECK(checked BETWEEN 0 AND 3),
        failed INTEGER NOT NULL DEFAULT 0 CHECK(failed BETWEEN 0 AND 3),
        consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_failures BETWEEN 0 AND 1000000)
      );
      INSERT INTO platform_migrations(version,applied_at) VALUES(27,datetime('now'));
    `);
    db.prepare("INSERT INTO platform_operation_metadata(key,value) VALUES('database_id',?)").run(randomUUID());
  })();
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=28').get()) db.transaction(() => {
    db.exec(`
      CREATE TABLE platform_social_engagement (
        job_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        counts_json TEXT NOT NULL DEFAULT '{}', observed_at TEXT, attempted_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('refreshing','ready','unavailable')),
        lease_token TEXT, lease_until TEXT,
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_jobs(id,organization_id,project_id)
      );
      CREATE INDEX platform_social_engagement_scope ON platform_social_engagement(organization_id,project_id);
      INSERT INTO platform_migrations(version,applied_at) VALUES(28,datetime('now'));
    `);
  })();
  if (!db.prepare('SELECT version FROM platform_migrations WHERE version=29').get()) db.transaction(() => {
    db.exec(`
      CREATE TABLE platform_mobile_apps (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        source_id TEXT NOT NULL, source_version INTEGER NOT NULL, config_json TEXT NOT NULL,
        coverage_through TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(id,organization_id,project_id), UNIQUE(source_id),
        FOREIGN KEY(source_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
      );
      CREATE TABLE platform_mobile_integrations (
        connection_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        app_id TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_users(id), status TEXT NOT NULL DEFAULT 'configured',
        checked_at TEXT, checked_revision TEXT, last_event_at TEXT,
        UNIQUE(app_id,kind),
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id),
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE TABLE platform_mobile_store_snapshots (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        app_id TEXT NOT NULL, payload TEXT NOT NULL, checked_at TEXT NOT NULL,
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE UNIQUE INDEX platform_mobile_event_identity ON platform_product_events(connection_id,event_id,organization_id,project_id);
      CREATE TABLE platform_mobile_event_details (
        source_id TEXT NOT NULL, event_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
        app_id TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL, digest TEXT NOT NULL, details_json TEXT NOT NULL,
        PRIMARY KEY(source_id,event_id),
        FOREIGN KEY(source_id,event_id,organization_id,project_id) REFERENCES platform_product_events(connection_id,event_id,organization_id,project_id) ON DELETE CASCADE,
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE TABLE platform_mobile_contacts (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
        entity_key TEXT NOT NULL, provider TEXT NOT NULL, encrypted_destination TEXT NOT NULL,
        push_consent INTEGER NOT NULL DEFAULT 0, in_app_consent INTEGER NOT NULL DEFAULT 0,
        allow_pilot INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
        UNIQUE(app_id,entity_key,provider), UNIQUE(id,organization_id,project_id),
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE TABLE platform_mobile_messages (
        job_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('push','in_app')),
        mode TEXT NOT NULL CHECK(mode IN ('rehearsal','live')), state TEXT NOT NULL DEFAULT 'pending',
        scheduled_at TEXT NOT NULL, expires_at TEXT NOT NULL, source_digest TEXT NOT NULL,
        encrypted_snapshot TEXT NOT NULL, reason TEXT, task_id TEXT REFERENCES platform_work_items(id),
        FOREIGN KEY(job_id,organization_id,project_id) REFERENCES platform_jobs(id,organization_id,project_id),
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE TABLE platform_mobile_deliveries (
        job_id TEXT NOT NULL REFERENCES platform_mobile_messages(job_id),
        contact_id TEXT NOT NULL REFERENCES platform_mobile_contacts(id),
        state TEXT NOT NULL DEFAULT 'pending', submitted_at TEXT, provider_id TEXT,
        PRIMARY KEY(job_id,contact_id)
      );
      CREATE TABLE platform_mobile_links (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
        connection_id TEXT NOT NULL, campaign_id TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL,
        request_digest TEXT NOT NULL, status TEXT NOT NULL, url TEXT, created_at TEXT NOT NULL,
        FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id),
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE TABLE platform_mobile_costs (
        organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL, attribution_campaign TEXT NOT NULL, day TEXT NOT NULL,
        currency TEXT NOT NULL, amount REAL NOT NULL CHECK(amount>=0), actor_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(app_id,campaign_id,day,currency),
        FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
      );
      CREATE INDEX platform_mobile_app_scope ON platform_mobile_apps(organization_id,project_id);
      CREATE INDEX platform_mobile_message_due ON platform_mobile_messages(state,scheduled_at);
      INSERT INTO platform_migrations(version,applied_at) VALUES(29,datetime('now'));
    `);
    const stock=JSON.stringify(['dashboard','campaigns','library','seo','calendar','analytics','project']);
    db.prepare("UPDATE platform_projects SET enabled_modules=? WHERE product_pack='standard' AND enabled_modules=?").run(JSON.stringify(['dashboard','campaigns','library','mobile','seo','calendar','analytics','project']),stock);
  })();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=30').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_compass_preferences (
      user_id TEXT NOT NULL REFERENCES platform_users(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1, preferences_json TEXT NOT NULL,
      deferred INTEGER NOT NULL DEFAULT 0 CHECK(deferred IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(user_id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(30,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=31').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_growth_coach (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      answers_json TEXT NOT NULL, draft_json TEXT, draft_source TEXT CHECK(draft_source IN ('ai','template')), draft_at TEXT,
      brief_json TEXT, approved_by TEXT, approved_at TEXT, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_growth_coach_actions (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, action_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('open','done','skipped')), week TEXT NOT NULL, task_id TEXT,
      actor_id TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,action_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(31,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=32').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_content_items (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, month TEXT NOT NULL,
      channel TEXT NOT NULL, theme TEXT NOT NULL, title TEXT NOT NULL, angle TEXT NOT NULL, goal_id TEXT, planned_for TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('suggested','approved','dismissed')), source TEXT NOT NULL CHECK(source IN ('ai','template','human')),
      revision INTEGER NOT NULL DEFAULT 1, task_id TEXT, approved_by TEXT, approved_at TEXT, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_coach_content_scope ON platform_coach_content_items(organization_id,project_id,month);
    INSERT INTO platform_migrations(version,applied_at) VALUES(32,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=33').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_seo_topics (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, cluster TEXT NOT NULL,
      intent TEXT NOT NULL CHECK(intent IN ('informational','commercial','transactional','navigational')), keywords_json TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('ai','template')), brief_json TEXT, brief_source TEXT CHECK(brief_source IN ('ai','template','human')),
      brief_state TEXT CHECK(brief_state IN ('draft','approved')), revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_coach_seo_topic_scope ON platform_coach_seo_topics(organization_id,project_id);
    CREATE TABLE platform_coach_seo_queries (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ready','no_data','unavailable')), date_from TEXT NOT NULL, date_to TEXT NOT NULL,
      rows_json TEXT NOT NULL, checked_at TEXT NOT NULL, PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(33,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=34').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_reviews (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, week TEXT NOT NULL,
      facts_json TEXT NOT NULL, adjustments_json TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,week),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(34,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=35').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_growth_coach_briefs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, coach_revision INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('approve','adjust','positioning')), brief_json TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_growth_coach_brief_scope ON platform_growth_coach_briefs(organization_id,project_id,id);
    INSERT INTO platform_growth_coach_briefs(organization_id,project_id,coach_revision,kind,brief_json,approved_by,approved_at)
      SELECT organization_id,project_id,revision,'approve',brief_json,COALESCE(approved_by,updated_by),COALESCE(approved_at,updated_at) FROM platform_growth_coach WHERE brief_json IS NOT NULL;
    INSERT INTO platform_migrations(version,applied_at) VALUES(35,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=36').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_digest_subscriptions (
      user_id TEXT NOT NULL REFERENCES platform_users(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      language TEXT NOT NULL CHECK(language IN ('tr','en')), created_at TEXT NOT NULL,
      PRIMARY KEY(user_id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_coach_digest_deliveries (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, review_id TEXT NOT NULL REFERENCES platform_coach_reviews(id),
      user_id TEXT NOT NULL REFERENCES platform_users(id), state TEXT NOT NULL CHECK(state IN ('queued','submitted','sent','uncertain','skipped')),
      reason TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(review_id,user_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_coach_digest_queue ON platform_coach_digest_deliveries(state,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(36,datetime('now'));
  `))();
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=37').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_brand (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      voice_answers_json TEXT, voice_draft TEXT, voice_source TEXT CHECK(voice_source IN ('ai','template','human')), voice_applied_at TEXT,
      competitors_json TEXT, difference TEXT, analysis_json TEXT, analysis_source TEXT CHECK(analysis_source IN ('ai','template')),
      updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(37,datetime('now'));
  `))();
  // Phase 4 · monthly renewal: proposed briefs from the past month's records; brief history gains the 'refresh' kind.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=38').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_growth_coach_briefs_v38 (
      id INTEGER PRIMARY KEY AUTOINCREMENT, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, coach_revision INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('approve','adjust','positioning','refresh')), brief_json TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_growth_coach_briefs_v38(id,organization_id,project_id,coach_revision,kind,brief_json,approved_by,approved_at)
      SELECT id,organization_id,project_id,coach_revision,kind,brief_json,approved_by,approved_at FROM platform_growth_coach_briefs;
    DROP TABLE platform_growth_coach_briefs;
    ALTER TABLE platform_growth_coach_briefs_v38 RENAME TO platform_growth_coach_briefs;
    CREATE INDEX platform_growth_coach_brief_scope ON platform_growth_coach_briefs(organization_id,project_id,id);
    CREATE TABLE platform_coach_refreshes (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, month TEXT NOT NULL, base_revision INTEGER NOT NULL,
      facts_json TEXT NOT NULL, brief_json TEXT NOT NULL, reasons_json TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('ai','template')),
      state TEXT NOT NULL CHECK(state IN ('proposed','approved','dismissed')), revision INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL, updated_by TEXT NOT NULL, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,month),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(38,datetime('now'));
  `))();
  // Phase 4 · who looks after a weekly action or a content plan item, and by when. Internal only; nothing is sent.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=39').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_assignments (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, item_kind TEXT NOT NULL CHECK(item_kind IN ('action','content')), item_id TEXT NOT NULL,
      assignee_id TEXT NOT NULL REFERENCES platform_users(id), due_on TEXT, revision INTEGER NOT NULL DEFAULT 1,
      assigned_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,item_kind,item_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_coach_assignment_assignee ON platform_coach_assignments(organization_id,project_id,assignee_id);
    INSERT INTO platform_migrations(version,applied_at) VALUES(39,datetime('now'));
  `))();
  // Faz 5 · SEO operations: multi-page scans of the project's own site, persistent findings with history.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=40').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_seo_scans (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, origin TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('sitemap','homepage_links')), discovered INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK(state IN ('running','completed','cancelled')), started_by TEXT NOT NULL REFERENCES platform_users(id),
      started_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT,
      UNIQUE(id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_seo_scan_scope ON platform_seo_scans(organization_id,project_id,started_at);
    CREATE TABLE platform_seo_scan_pages (
      scan_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, position INTEGER NOT NULL, url TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','running','done','failed','skipped')), lease_token TEXT, lease_until TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      http_status INTEGER, findings INTEGER NOT NULL DEFAULT 0, error TEXT, checked_at TEXT,
      PRIMARY KEY(scan_id,url),
      FOREIGN KEY(scan_id,organization_id,project_id) REFERENCES platform_seo_scans(id,organization_id,project_id)
    );
    CREATE TABLE platform_seo_findings (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, finding_key TEXT NOT NULL, url TEXT NOT NULL,
      category TEXT NOT NULL, title TEXT NOT NULL, priority TEXT NOT NULL CHECK(priority IN ('high','medium','low')),
      detail TEXT NOT NULL, recommendation TEXT NOT NULL, evidence TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('open','fixed','ignored')), first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
      last_scan_id TEXT NOT NULL, fixed_at TEXT, task_id TEXT, revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(organization_id,project_id,finding_key), UNIQUE(id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_seo_finding_state ON platform_seo_findings(organization_id,project_id,state);
    CREATE TABLE platform_seo_finding_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, finding_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('detected','fixed','reopened','ignored','restored','planned')),
      scan_id TEXT, actor_id TEXT, at TEXT NOT NULL,
      FOREIGN KEY(finding_id,organization_id,project_id) REFERENCES platform_seo_findings(id,organization_id,project_id)
    );
    CREATE INDEX platform_seo_finding_history ON platform_seo_finding_events(finding_id,id);
    INSERT INTO platform_migrations(version,applied_at) VALUES(40,datetime('now'));
  `))();
  // Faz 5 · lifecycle automation: rules, one enrollment per contact per rule, and evaluation/approval runs.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=41').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_automations (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','active','paused')), definition_json TEXT NOT NULL, source_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, updated_by TEXT NOT NULL, activated_by TEXT, activated_at TEXT,
      last_evaluated_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_automation_enrollments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, automation_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      source_id TEXT NOT NULL, entity_id TEXT NOT NULL, entered_at TEXT NOT NULL, due_at TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('waiting','ready','sent','exited')), reason TEXT, job_id TEXT, updated_at TEXT NOT NULL,
      UNIQUE(automation_id,entity_id),
      FOREIGN KEY(automation_id,organization_id,project_id) REFERENCES platform_automations(id,organization_id,project_id)
    );
    CREATE INDEX platform_automation_due ON platform_automation_enrollments(automation_id,state,due_at);
    CREATE INDEX platform_automation_contact ON platform_automation_enrollments(organization_id,project_id,source_id,entity_id,state);
    CREATE TABLE platform_automation_runs (
      id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('evaluate','approve')), mode TEXT CHECK(mode IN ('rehearsal','send')), actor_id TEXT NOT NULL,
      job_id TEXT, counts_json TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(automation_id,organization_id,project_id) REFERENCES platform_automations(id,organization_id,project_id)
    );
    CREATE INDEX platform_automation_run_scope ON platform_automation_runs(automation_id,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(41,datetime('now'));
  `))();
  // Faz 5 · B2B prospects: companies the team enters, checked against their own public page. No people, no emails.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=42').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_prospects (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, company TEXT NOT NULL, website TEXT NOT NULL,
      sector TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', contact_role TEXT NOT NULL DEFAULT '',
      check_status TEXT NOT NULL DEFAULT 'not_checked' CHECK(check_status IN ('not_checked','ok','unreachable')),
      source_url TEXT, page_title TEXT, page_summary TEXT, evidence TEXT, checked_at TEXT, reason_source TEXT CHECK(reason_source IN ('human','ai')),
      state TEXT NOT NULL DEFAULT 'candidate' CHECK(state IN ('candidate','approved','rejected')), decided_by TEXT, decided_at TEXT, note TEXT NOT NULL DEFAULT '',
      task_id TEXT, revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,website),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_scope ON platform_prospects(organization_id,project_id,state,updated_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(42,datetime('now'));
  `))();
  // Faz 5 · Telegram channel publishing: social accounts accept the 'telegram' platform. Same columns, rows kept.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=43').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_social_accounts_v43 (
      connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id),
      platform TEXT NOT NULL CHECK(platform IN ('linkedin','twitter','facebook','instagram','telegram')),
      account_id TEXT NOT NULL, expires_at INTEGER, page_id TEXT, graph_version TEXT
    );
    INSERT INTO platform_social_accounts_v43(connection_id,platform,account_id,expires_at,page_id,graph_version) SELECT connection_id,platform,account_id,expires_at,page_id,graph_version FROM platform_social_accounts;
    DROP TABLE platform_social_accounts;
    ALTER TABLE platform_social_accounts_v43 RENAME TO platform_social_accounts;
    INSERT INTO platform_migrations(version,applied_at) VALUES(43,datetime('now'));
  `))();
  // Faz 5 · ad management: per-project budget policy and approved ad plans. Provider objects start paused.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=44').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_policies (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL, currency TEXT NOT NULL,
      daily_cap_minor INTEGER NOT NULL CHECK(daily_cap_minor>0), monthly_cap_minor INTEGER NOT NULL CHECK(monthly_cap_minor>0),
      revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE TABLE platform_ad_plans (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      name TEXT NOT NULL, objective TEXT NOT NULL CHECK(objective IN ('OUTCOME_AWARENESS','OUTCOME_TRAFFIC')),
      special_category TEXT NOT NULL DEFAULT 'NONE', daily_budget_minor INTEGER NOT NULL CHECK(daily_budget_minor>0), currency TEXT NOT NULL,
      start_date TEXT NOT NULL, end_date TEXT NOT NULL, countries_json TEXT NOT NULL, link_url TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','approved','created','active','paused','failed')),
      digest TEXT NOT NULL, approved_by TEXT, approved_digest TEXT, approved_at TEXT,
      provider_campaign_id TEXT, provider_adset_id TEXT, last_error TEXT, spend_minor INTEGER, spend_checked_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE INDEX platform_ad_plan_scope ON platform_ad_plans(organization_id,project_id,state);
    INSERT INTO platform_migrations(version,applied_at) VALUES(44,datetime('now'));
  `))();
  // Budget and goal planner: saved scenarios, and Meta-reported impressions/clicks next to spend for calibration.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=45').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_ad_plans ADD COLUMN impressions INTEGER;
    ALTER TABLE platform_ad_plans ADD COLUMN clicks INTEGER;
    CREATE TABLE platform_budget_scenarios (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('paid','seo')), currency TEXT NOT NULL, inputs_json TEXT NOT NULL, sources_json TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_budget_scenario_scope ON platform_budget_scenarios(organization_id,project_id,updated_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(45,datetime('now'));
  `))();
  // Messaging sources: separate per-person duties (read sources, suggest content, publish), Telegram channels the project's
  // own bot was added to, the posts read from them (personal contact details masked) and a sector dictionary.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=46').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_messaging_duties (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, user_id TEXT NOT NULL,
      duty TEXT NOT NULL CHECK(duty IN ('source.read','suggest','publish')), granted_by TEXT NOT NULL, granted_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,user_id,duty),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_messaging_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, dictionary_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_messaging_sources (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      chat_id TEXT NOT NULL, title TEXT NOT NULL, username TEXT, auto_read INTEGER NOT NULL DEFAULT 0, manager_id TEXT NOT NULL,
      last_read_at TEXT, attempted_at TEXT, last_error TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,chat_id),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE TABLE platform_messaging_offsets (
      connection_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, next_offset INTEGER NOT NULL DEFAULT 0, read_at TEXT,
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE TABLE platform_messaging_posts (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, source_id TEXT NOT NULL REFERENCES platform_messaging_sources(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL, posted_at TEXT NOT NULL, text TEXT NOT NULL, topics_json TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','suggested','dismissed')), suggestion TEXT NOT NULL DEFAULT '', content_id TEXT,
      decided_by TEXT, decided_at TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      UNIQUE(source_id,message_id)
    );
    CREATE INDEX platform_messaging_post_scope ON platform_messaging_posts(organization_id,project_id,state,posted_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(46,datetime('now'));
  `))();
  // WhatsApp template sending: the project's own WhatsApp Business number, Meta-approved templates, contacts with their own
  // WhatsApp consent (phone numbers encrypted), and approved batches sent one message at a time behind a server switch.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=47').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_whatsapp_templates (
      connection_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, language TEXT NOT NULL,
      category TEXT NOT NULL, body TEXT NOT NULL, params INTEGER NOT NULL, fetched_at TEXT NOT NULL,
      PRIMARY KEY(connection_id,name,language),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE TABLE platform_whatsapp_contacts (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, phone_hash TEXT NOT NULL, phone_encrypted TEXT NOT NULL, phone_hint TEXT NOT NULL,
      consent_evidence TEXT NOT NULL, consent_at TEXT NOT NULL, consent_by TEXT NOT NULL, opted_out_at TEXT, created_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,phone_hash),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_whatsapp_batches (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL, name TEXT NOT NULL,
      template_name TEXT NOT NULL, template_language TEXT NOT NULL, params_json TEXT NOT NULL, contacts_json TEXT NOT NULL, digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','approved','queued','done','cancelled')), mode TEXT CHECK(mode IN ('rehearsal','send')),
      approved_by TEXT, approved_digest TEXT, approved_at TEXT, queued_by TEXT, queued_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE INDEX platform_whatsapp_batch_scope ON platform_whatsapp_batches(organization_id,project_id,state,updated_at);
    CREATE TABLE platform_whatsapp_messages (
      batch_id TEXT NOT NULL REFERENCES platform_whatsapp_batches(id) ON DELETE CASCADE, contact_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','submitting','accepted','rejected','uncertain','skipped','rehearsed')),
      reason TEXT, provider_message_id TEXT, submitted_at TEXT, finished_at TEXT,
      PRIMARY KEY(batch_id,contact_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(47,datetime('now'));
  `))();
  // WhatsApp receipts and replies: a signed Meta webhook per number, delivery state per message, opt-outs from STOP replies,
  // and per-recipient template values on a batch.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=48').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_whatsapp_hooks (
      hook_id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      verify_hash TEXT NOT NULL, secret_encrypted TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_event_at TEXT,
      UNIQUE(connection_id),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    ALTER TABLE platform_whatsapp_messages ADD COLUMN delivery TEXT CHECK(delivery IN ('sent','delivered','read','failed'));
    ALTER TABLE platform_whatsapp_messages ADD COLUMN delivery_at TEXT;
    ALTER TABLE platform_whatsapp_contacts ADD COLUMN opt_out_source TEXT CHECK(opt_out_source IN ('team','reply'));
    ALTER TABLE platform_whatsapp_batches ADD COLUMN overrides_json TEXT NOT NULL DEFAULT '{}';
    CREATE INDEX platform_whatsapp_message_provider ON platform_whatsapp_messages(provider_message_id);
    INSERT INTO platform_migrations(version,applied_at) VALUES(48,datetime('now'));
  `))();
  // Google Ads and LinkedIn ads next to Meta: budget caps and plans are kept per ad provider. Existing rows stay Meta.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=49').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_policies_v49 (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'meta' CHECK(provider IN ('meta','google','linkedin')),
      connection_id TEXT NOT NULL, currency TEXT NOT NULL,
      daily_cap_minor INTEGER NOT NULL CHECK(daily_cap_minor>0), monthly_cap_minor INTEGER NOT NULL CHECK(monthly_cap_minor>0),
      revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,provider),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    INSERT INTO platform_ad_policies_v49(organization_id,project_id,provider,connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at)
      SELECT organization_id,project_id,'meta',connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at FROM platform_ad_policies;
    DROP TABLE platform_ad_policies;
    ALTER TABLE platform_ad_policies_v49 RENAME TO platform_ad_policies;
    ALTER TABLE platform_ad_plans ADD COLUMN provider TEXT NOT NULL DEFAULT 'meta' CHECK(provider IN ('meta','google','linkedin'));
    INSERT INTO platform_migrations(version,applied_at) VALUES(49,datetime('now'));
  `))();
  // Provider-reported AI usage (token counts as the model returned them), kept next to the quota reservation.
  // It is usage, not a bill: no price is stored here.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=50').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ai_provider_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, period TEXT NOT NULL, reservation_id TEXT,
      provider TEXT NOT NULL, model TEXT NOT NULL, prompt_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, thinking_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_ai_provider_usage_scope ON platform_ai_provider_usage(organization_id,project_id,period);
    INSERT INTO platform_migrations(version,applied_at) VALUES(50,datetime('now'));
  `))();
  // Social inbox: comments on the project's own published posts and Page/Instagram messages, with the team's replies.
  // Text is stored with contact details masked; authors only as a keyed hash; a message sender id only encrypted.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=51').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_social_inbox (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('facebook','instagram','linkedin')), kind TEXT NOT NULL CHECK(kind IN ('comment','message')),
      thread_id TEXT NOT NULL, item_id TEXT NOT NULL, publication_id TEXT, author_hash TEXT NOT NULL, recipient_encrypted TEXT,
      text TEXT NOT NULL, received_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','replied','dismissed')),
      reply_text TEXT NOT NULL DEFAULT '', reply_state TEXT CHECK(reply_state IN ('draft','sending','sent','rejected','uncertain')),
      reply_id TEXT, reply_by TEXT, replied_at TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      UNIQUE(connection_id,item_id),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    CREATE INDEX platform_social_inbox_scope ON platform_social_inbox(organization_id,project_id,state,received_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(51,datetime('now'));
  `))();
  // Ad plans gain two claim states, 'creating' and 'starting', so a plan is claimed before any provider call:
  // two clicks or two tabs can never create duplicate campaigns or start plans past the monthly cap together.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=52').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_plans_v52 (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      name TEXT NOT NULL, objective TEXT NOT NULL CHECK(objective IN ('OUTCOME_AWARENESS','OUTCOME_TRAFFIC')),
      special_category TEXT NOT NULL DEFAULT 'NONE', daily_budget_minor INTEGER NOT NULL CHECK(daily_budget_minor>0), currency TEXT NOT NULL,
      start_date TEXT NOT NULL, end_date TEXT NOT NULL, countries_json TEXT NOT NULL, link_url TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','approved','creating','created','starting','active','paused','failed')),
      digest TEXT NOT NULL, approved_by TEXT, approved_digest TEXT, approved_at TEXT,
      provider_campaign_id TEXT, provider_adset_id TEXT, last_error TEXT, spend_minor INTEGER, spend_checked_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      impressions INTEGER, clicks INTEGER, provider TEXT NOT NULL DEFAULT 'meta' CHECK(provider IN ('meta','google','linkedin')),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    INSERT INTO platform_ad_plans_v52(id,organization_id,project_id,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,approved_by,approved_digest,approved_at,provider_campaign_id,provider_adset_id,last_error,spend_minor,spend_checked_at,revision,created_by,created_at,updated_at,impressions,clicks,provider)
      SELECT id,organization_id,project_id,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,approved_by,approved_digest,approved_at,provider_campaign_id,provider_adset_id,last_error,spend_minor,spend_checked_at,revision,created_by,created_at,updated_at,impressions,clicks,provider FROM platform_ad_plans;
    DROP TABLE platform_ad_plans;
    ALTER TABLE platform_ad_plans_v52 RENAME TO platform_ad_plans;
    CREATE INDEX platform_ad_plan_scope ON platform_ad_plans(organization_id,project_id,state);
    INSERT INTO platform_migrations(version,applied_at) VALUES(52,datetime('now'));
  `))();
  // Inbox: X replies (behind a server switch), automatic refresh per account; WhatsApp media headers and URL buttons.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=53').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_social_inbox_v53 (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('facebook','instagram','linkedin','twitter')), kind TEXT NOT NULL CHECK(kind IN ('comment','message')),
      thread_id TEXT NOT NULL, item_id TEXT NOT NULL, publication_id TEXT, author_hash TEXT NOT NULL, recipient_encrypted TEXT,
      text TEXT NOT NULL, received_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','replied','dismissed')),
      reply_text TEXT NOT NULL DEFAULT '', reply_state TEXT CHECK(reply_state IN ('draft','sending','sent','rejected','uncertain')),
      reply_id TEXT, reply_by TEXT, replied_at TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      UNIQUE(connection_id,item_id),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    INSERT INTO platform_social_inbox_v53 SELECT id,organization_id,project_id,connection_id,platform,kind,thread_id,item_id,publication_id,author_hash,recipient_encrypted,text,received_at,state,reply_text,reply_state,reply_id,reply_by,replied_at,revision,created_at FROM platform_social_inbox;
    DROP TABLE platform_social_inbox;
    ALTER TABLE platform_social_inbox_v53 RENAME TO platform_social_inbox;
    CREATE INDEX platform_social_inbox_scope ON platform_social_inbox(organization_id,project_id,state,received_at);
    CREATE TABLE platform_social_inbox_accounts (
      connection_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      auto_read INTEGER NOT NULL DEFAULT 0, manager_id TEXT, attempted_at TEXT, hook_event_at TEXT, updated_at TEXT NOT NULL,
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    ALTER TABLE platform_whatsapp_templates ADD COLUMN header_format TEXT NOT NULL DEFAULT 'NONE' CHECK(header_format IN ('NONE','TEXT','IMAGE','VIDEO','DOCUMENT'));
    ALTER TABLE platform_whatsapp_templates ADD COLUMN button_url TEXT;
    ALTER TABLE platform_whatsapp_templates ADD COLUMN button_index INTEGER;
    ALTER TABLE platform_whatsapp_batches ADD COLUMN extras_json TEXT NOT NULL DEFAULT '{}';
    INSERT INTO platform_migrations(version,applied_at) VALUES(53,datetime('now'));
  `))();
  // Live PayTR billing (behind PLATFORM_PAYTR_LIVE_ENABLED): prepaid monthly or yearly periods, no stored cards.
  // A period exists only after a signed, amount-matching success notification; grace is 7 days after the period.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=54').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_billing_live_orders (
      id TEXT PRIMARY KEY CHECK(id GLOB 'RZLIVE*'), organization_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL, request_digest TEXT NOT NULL, merchant_revision TEXT NOT NULL, catalog_version TEXT NOT NULL,
      plan_id TEXT NOT NULL CHECK(plan_id IN ('launch','growth')), cadence TEXT NOT NULL CHECK(cadence IN ('monthly','yearly')),
      amount_minor INTEGER NOT NULL CHECK(amount_minor>0), currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
      state TEXT NOT NULL CHECK(state IN ('preparing','pending','paid','failed','rejected','uncertain','review')),
      encrypted_token TEXT NOT NULL DEFAULT '', notification_digest TEXT, terms_url TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, updated_at TEXT NOT NULL, paid_at TEXT, revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(organization_id,project_id,idempotency_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_billing_live_orders_scope ON platform_billing_live_orders(organization_id,project_id,created_at);
    CREATE TABLE platform_project_subscriptions (
      order_id TEXT PRIMARY KEY REFERENCES platform_billing_live_orders(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      plan_id TEXT NOT NULL CHECK(plan_id IN ('launch','growth')), cadence TEXT NOT NULL CHECK(cadence IN ('monthly','yearly')),
      starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, grace_ends_at TEXT NOT NULL, created_at TEXT NOT NULL,
      CHECK(starts_at<ends_at AND ends_at<grace_ends_at),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_project_subscriptions_scope ON platform_project_subscriptions(organization_id,project_id,ends_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(54,datetime('now'));
  `))();
  // Inbox: inbound WhatsApp messages (from the number's signed webhook), answered only inside the 24-hour window.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=55').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_social_inbox_v55 (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('facebook','instagram','linkedin','twitter','whatsapp')), kind TEXT NOT NULL CHECK(kind IN ('comment','message')),
      thread_id TEXT NOT NULL, item_id TEXT NOT NULL, publication_id TEXT, author_hash TEXT NOT NULL, recipient_encrypted TEXT,
      text TEXT NOT NULL, received_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','replied','dismissed')),
      reply_text TEXT NOT NULL DEFAULT '', reply_state TEXT CHECK(reply_state IN ('draft','sending','sent','rejected','uncertain')),
      reply_id TEXT, reply_by TEXT, replied_at TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      UNIQUE(connection_id,item_id),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    INSERT INTO platform_social_inbox_v55 SELECT id,organization_id,project_id,connection_id,platform,kind,thread_id,item_id,publication_id,author_hash,recipient_encrypted,text,received_at,state,reply_text,reply_state,reply_id,reply_by,replied_at,revision,created_at FROM platform_social_inbox;
    DROP TABLE platform_social_inbox;
    ALTER TABLE platform_social_inbox_v55 RENAME TO platform_social_inbox;
    CREATE INDEX platform_social_inbox_scope ON platform_social_inbox(organization_id,project_id,state,received_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(55,datetime('now'));
  `))();
  // Live billing: the accepted terms text is kept with each order, and a copy is emailed to the buyer once the payment
  // is confirmed (durable medium). The email is sent once; an unclear outcome is recorded as uncertain, never resent.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=56').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_billing_live_orders ADD COLUMN terms_version TEXT;
    ALTER TABLE platform_billing_live_orders ADD COLUMN terms_language TEXT CHECK(terms_language IN ('tr','en'));
    ALTER TABLE platform_billing_live_orders ADD COLUMN terms_text TEXT;
    ALTER TABLE platform_billing_live_orders ADD COLUMN terms_digest TEXT;
    CREATE TABLE platform_billing_contract_emails (
      order_id TEXT PRIMARY KEY REFERENCES platform_billing_live_orders(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      user_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('queued','submitted','sent','uncertain','skipped')), reason TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_billing_contract_emails_state ON platform_billing_contract_emails(state,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(56,datetime('now'));
  `))();
  // Own-site link tags on approved social posts and the GA4 sessions/key events reported for each tag. A missing settings
  // row means tagging is on and no GA4 property has been chosen yet.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=57').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_social_publications ADD COLUMN link_tag TEXT CHECK(link_tag IS NULL OR (length(link_tag)=13 AND link_tag GLOB 'rz_[0-9a-f]*'));
    CREATE TABLE platform_link_tracking (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      connection_id TEXT, manager_id TEXT, state TEXT NOT NULL DEFAULT 'idle' CHECK(state IN ('idle','refreshing','ready','failed','blocked')),
      reason TEXT, result_state TEXT CHECK(result_state IS NULL OR result_state IN ('ready','partial','no_data')),
      period_from TEXT, period_to TEXT, timezone TEXT, checked_at TEXT, attempted_at TEXT, next_sync_at TEXT,
      lease_token TEXT, lease_until TEXT, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id),
      CHECK(connection_id IS NULL OR manager_id IS NOT NULL)
    );
    CREATE INDEX platform_link_tracking_due ON platform_link_tracking(next_sync_at);
    CREATE TABLE platform_link_results (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      tag TEXT NOT NULL CHECK(length(tag)=13 AND tag GLOB 'rz_[0-9a-f]*'), source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 40),
      sessions INTEGER NOT NULL CHECK(sessions>=0), key_events REAL NOT NULL CHECK(key_events>=0),
      PRIMARY KEY(organization_id,project_id,tag,source),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(57,datetime('now'));
  `))();
  // Team alerts by email: opt-in per member, the records each member was already told about and one row per email.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=58').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_alert_subscriptions (
      user_id TEXT NOT NULL REFERENCES platform_users(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      language TEXT NOT NULL CHECK(language IN ('tr','en')), checked_at TEXT, created_at TEXT NOT NULL,
      PRIMARY KEY(user_id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_alert_subscriptions_due ON platform_alert_subscriptions(checked_at);
    CREATE TABLE platform_alert_notices (
      user_id TEXT NOT NULL REFERENCES platform_users(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      alert_key TEXT NOT NULL CHECK(length(alert_key) BETWEEN 1 AND 200), notified_at TEXT NOT NULL,
      PRIMARY KEY(user_id,organization_id,project_id,alert_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_alert_deliveries (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES platform_users(id),
      state TEXT NOT NULL CHECK(state IN ('submitted','sent','uncertain')), alert_count INTEGER NOT NULL CHECK(alert_count>=0),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_alert_deliveries_user ON platform_alert_deliveries(user_id,organization_id,project_id,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(58,datetime('now'));
  `))();
  // Monthly results report: a draft note, the snapshot frozen at approval and read-only links stored as token hashes.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=59').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_monthly_reports (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      month TEXT NOT NULL CHECK(length(month)=7 AND month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      state TEXT NOT NULL CHECK(state IN ('draft','approved')), note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=1200),
      facts_json TEXT, digest TEXT, approved_by TEXT REFERENCES platform_users(id), approved_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL REFERENCES platform_users(id), updated_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,month),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id),
      CHECK(state='draft' AND facts_json IS NULL AND digest IS NULL OR state='approved' AND facts_json IS NOT NULL AND digest IS NOT NULL AND approved_at IS NOT NULL)
    );
    CREATE TABLE platform_report_shares (
      id TEXT PRIMARY KEY, report_id TEXT NOT NULL REFERENCES platform_monthly_reports(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64), report_revision INTEGER NOT NULL,
      created_by TEXT NOT NULL REFERENCES platform_users(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT,
      views INTEGER NOT NULL DEFAULT 0 CHECK(views>=0), last_viewed_at TEXT,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_report_shares_report ON platform_report_shares(report_id,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(59,datetime('now'));
  `))();
  // Invitations of existing accounts (an agency, a consultant) to a project, matched by the invitee's verified email.
  // Only a hash and a masked form of the email are stored.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=60').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_member_invites (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      email_hash TEXT NOT NULL CHECK(length(email_hash)=64), masked_email TEXT NOT NULL CHECK(length(masked_email) BETWEEN 3 AND 200),
      role TEXT NOT NULL CHECK(role IN ('admin','editor','analyst','viewer')),
      state TEXT NOT NULL CHECK(state IN ('pending','accepted','declined','revoked')),
      invited_by TEXT NOT NULL REFERENCES platform_users(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
      decided_at TEXT, accepted_user_id TEXT REFERENCES platform_users(id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_member_invites_email ON platform_member_invites(email_hash,state);
    CREATE UNIQUE INDEX platform_member_invites_open ON platform_member_invites(project_id,email_hash) WHERE state='pending';
    INSERT INTO platform_migrations(version,applied_at) VALUES(60,datetime('now'));
  `))();
  // Agency package: a prepaid Growth period marked package='agency' on the agency's own project covers up to ten linked
  // client projects. A client project is linked when the agency opened it or its owner agreed.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=61').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_billing_live_orders ADD COLUMN package TEXT CHECK(package IS NULL OR package='agency' AND plan_id='growth');
    ALTER TABLE platform_project_subscriptions ADD COLUMN package TEXT CHECK(package IS NULL OR package='agency' AND plan_id='growth');
    CREATE TABLE platform_agency_links (
      id TEXT PRIMARY KEY, agency_organization_id TEXT NOT NULL, agency_project_id TEXT NOT NULL,
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      origin TEXT NOT NULL CHECK(origin IN ('created','invited')), state TEXT NOT NULL CHECK(state IN ('requested','linked','declined','removed')),
      requested_by TEXT NOT NULL REFERENCES platform_users(id), requested_at TEXT NOT NULL, decided_by TEXT REFERENCES platform_users(id), decided_at TEXT,
      FOREIGN KEY(agency_project_id,agency_organization_id) REFERENCES platform_projects(id,organization_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id),
      CHECK(project_id<>agency_project_id)
    );
    CREATE UNIQUE INDEX platform_agency_links_open ON platform_agency_links(project_id) WHERE state IN ('requested','linked');
    CREATE INDEX platform_agency_links_agency ON platform_agency_links(agency_project_id,state);
    -- A project an agency opens has base mode 'agency': no rights of its own, Growth rights only while a package covers
    -- it. Nothing references this table, so it is rebuilt in place to allow the new mode.
    CREATE TABLE platform_project_entitlements_v61 (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('pilot','trial','agency')),
      trial_owner_id TEXT UNIQUE REFERENCES platform_users(id),
      started_at TEXT NOT NULL, ends_at TEXT,
      CHECK((mode IN ('pilot','agency') AND ends_at IS NULL AND trial_owner_id IS NULL) OR (mode='trial' AND ends_at IS NOT NULL AND trial_owner_id IS NOT NULL)),
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_project_entitlements_v61 SELECT organization_id,project_id,mode,trial_owner_id,started_at,ends_at FROM platform_project_entitlements;
    DROP TABLE platform_project_entitlements;
    ALTER TABLE platform_project_entitlements_v61 RENAME TO platform_project_entitlements;
    INSERT INTO platform_migrations(version,applied_at) VALUES(61,datetime('now'));
  `))();
  // The project a person last opened (login returns there) and browser push subscriptions for alerts and approvals.
  // A push carries no payload; the endpoint is a capability URL, so it is stored encrypted with a hash for uniqueness.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=62').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_user_preferences (
      user_id TEXT PRIMARY KEY REFERENCES platform_users(id), last_organization_id TEXT, last_project_id TEXT, updated_at TEXT NOT NULL
    );
    CREATE TABLE platform_push_subscriptions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES platform_users(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      endpoint_hash TEXT NOT NULL UNIQUE CHECK(length(endpoint_hash)=64), encrypted_endpoint TEXT NOT NULL,
      created_at TEXT NOT NULL, checked_at TEXT, last_sent_at TEXT, failures INTEGER NOT NULL DEFAULT 0 CHECK(failures>=0),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_push_subscriptions_due ON platform_push_subscriptions(checked_at);
    CREATE TABLE platform_push_notices (
      subscription_id TEXT NOT NULL REFERENCES platform_push_subscriptions(id) ON DELETE CASCADE, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      notice_key TEXT NOT NULL CHECK(length(notice_key) BETWEEN 1 AND 200), notified_at TEXT NOT NULL,
      PRIMARY KEY(subscription_id,notice_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(62,datetime('now'));
  `))();
  // Schema 63: scheduled site scans (run as the member who set them) and a weekly Search Console totals check.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=63').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_seo_schedules (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, cadence TEXT NOT NULL CHECK(cadence IN ('weekly','monthly')),
      owner_id TEXT NOT NULL REFERENCES platform_users(id), next_at TEXT NOT NULL, last_started_at TEXT, last_error TEXT,
      search_checked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_seo_schedules_due ON platform_seo_schedules(next_at);
    ALTER TABLE platform_seo_scans ADD COLUMN started_via TEXT NOT NULL DEFAULT 'manual' CHECK(started_via IN ('manual','schedule'));
    CREATE TABLE platform_seo_search_watch (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ready','no_data','unavailable')),
      current_from TEXT NOT NULL, current_to TEXT NOT NULL, clicks INTEGER, impressions INTEGER, previous_clicks INTEGER, previous_impressions INTEGER,
      checked_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(63,datetime('now'));
  `))();
  // Schema 64: AI search visibility — the team's questions and what a search-grounded assistant answered.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=64').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ai_visibility_questions (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      question TEXT NOT NULL CHECK(length(question) BETWEEN 8 AND 300), created_by TEXT NOT NULL REFERENCES platform_users(id), created_at TEXT NOT NULL,
      UNIQUE(id,organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_ai_visibility_questions_project ON platform_ai_visibility_questions(organization_id,project_id);
    CREATE TABLE platform_ai_visibility_checks (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, question_id TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('ok','failed')),
      brand_mentioned INTEGER CHECK(brand_mentioned IN (0,1)), site_cited INTEGER CHECK(site_cited IN (0,1)),
      competitors_json TEXT NOT NULL DEFAULT '[]', sources_json TEXT NOT NULL DEFAULT '[]', queries_json TEXT NOT NULL DEFAULT '[]',
      excerpt TEXT, asked_by TEXT NOT NULL REFERENCES platform_users(id), via TEXT NOT NULL CHECK(via IN ('manual','schedule')), asked_at TEXT NOT NULL,
      FOREIGN KEY(question_id,organization_id,project_id) REFERENCES platform_ai_visibility_questions(id,organization_id,project_id) ON DELETE CASCADE
    );
    CREATE INDEX platform_ai_visibility_checks_question ON platform_ai_visibility_checks(question_id,asked_at);
    CREATE TABLE platform_ai_visibility_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES platform_users(id),
      next_at TEXT NOT NULL, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_ai_visibility_settings_due ON platform_ai_visibility_settings(next_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(64,datetime('now'));
  `))();
  // Schema 65: first-touch attribution. The first tagged link a person arrived through (reported by the team's own product
  // events) and a pseudonymous trail of their later events, kept after the raw events are pruned. No id or attribute value.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=65').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_attribution_touches (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, entity_key TEXT NOT NULL CHECK(length(entity_key)=64),
      campaign TEXT NOT NULL CHECK(length(campaign) BETWEEN 1 AND 100), source TEXT CHECK(source IS NULL OR length(source) BETWEEN 1 AND 64),
      medium TEXT CHECK(medium IS NULL OR length(medium) BETWEEN 1 AND 64), touched_at TEXT NOT NULL,
      connection_id TEXT NOT NULL, event_id TEXT NOT NULL, recorded_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,entity_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_attribution_touches_campaign ON platform_attribution_touches(organization_id,project_id,campaign);
    CREATE TABLE platform_attribution_events (
      connection_id TEXT NOT NULL, event_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      entity_key TEXT NOT NULL CHECK(length(entity_key)=64), event_name TEXT NOT NULL, occurred_at TEXT NOT NULL, value REAL, received_at TEXT NOT NULL,
      PRIMARY KEY(connection_id,event_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_attribution_events_stage ON platform_attribution_events(organization_id,project_id,event_name,occurred_at);
    CREATE INDEX platform_attribution_events_entity ON platform_attribution_events(organization_id,project_id,entity_key);
    CREATE TABLE platform_attribution_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      value_connection_id TEXT, value_event TEXT, value_key TEXT,
      currency TEXT CHECK(currency IS NULL OR (length(currency)=3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
      updated_by TEXT NOT NULL REFERENCES platform_users(id), updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(65,datetime('now'));
  `))();
  // Schema 66: the goal stage a coach content plan item is expected to move (the learning view checks it against results).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=66').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_coach_content_items ADD COLUMN stage_index INTEGER CHECK(stage_index IS NULL OR stage_index BETWEEN 0 AND 7);
    INSERT INTO platform_migrations(version,applied_at) VALUES(66,datetime('now'));
  `))();
  // Schema 67: İYS. The project's declaration and change-feed state, the consent status İYS reported per recipient and
  // channel, the consents and opt-outs waiting to be reported, and WhatsApp numbers that opted out before being removed.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=67').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_iys_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, scope TEXT CHECK(scope IS NULL OR scope IN ('tr','none')),
      declared_by TEXT REFERENCES platform_users(id), declared_at TEXT, connection_id TEXT,
      pull_state TEXT NOT NULL DEFAULT 'idle' CHECK(pull_state IN ('idle','ok','failed')), pull_error TEXT, pulled_at TEXT, pull_cursor TEXT, next_pull_at TEXT, lease_until TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_iys_settings_due ON platform_iys_settings(next_pull_at);
    CREATE TABLE platform_iys_recipients (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('EPOSTA','MESAJ')),
      recipient_key TEXT NOT NULL CHECK(length(recipient_key)=64), encrypted_recipient TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ONAY','RET')), consent_date TEXT, source TEXT,
      origin TEXT NOT NULL CHECK(origin IN ('query','pull','upload')), checked_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,channel,recipient_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_iys_outbox (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('EPOSTA','MESAJ')),
      recipient_key TEXT NOT NULL CHECK(length(recipient_key)=64), encrypted_recipient TEXT, masked TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ONAY','RET')), source TEXT NOT NULL, consent_date TEXT NOT NULL, due_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sent','failed')), attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
      last_error TEXT, transaction_id TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_iys_outbox_due ON platform_iys_outbox(state,due_at);
    CREATE INDEX platform_iys_outbox_recipient ON platform_iys_outbox(organization_id,project_id,channel,recipient_key);
    CREATE TABLE platform_whatsapp_suppressions (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, phone_hash TEXT NOT NULL CHECK(length(phone_hash)=64),
      reason TEXT NOT NULL CHECK(reason IN ('team','reply')), created_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,phone_hash),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(67,datetime('now'));
  `))();
  // TikTok, Pinterest and YouTube publishing: social accounts accept the three platforms (same columns, rows kept), and a
  // provider that rotates the refresh token keeps the new one here, encrypted, so the connection envelope stays as approved.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=68').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_social_accounts_v68 (
      connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id),
      platform TEXT NOT NULL CHECK(platform IN ('linkedin','twitter','facebook','instagram','telegram','tiktok','pinterest','youtube')),
      account_id TEXT NOT NULL, expires_at INTEGER, page_id TEXT, graph_version TEXT
    );
    INSERT INTO platform_social_accounts_v68(connection_id,platform,account_id,expires_at,page_id,graph_version) SELECT connection_id,platform,account_id,expires_at,page_id,graph_version FROM platform_social_accounts;
    DROP TABLE platform_social_accounts;
    ALTER TABLE platform_social_accounts_v68 RENAME TO platform_social_accounts;
    CREATE TABLE platform_channel_tokens (
      connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      revision TEXT NOT NULL CHECK(length(revision)=64), encrypted_refresh TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(68,datetime('now'));
  `))();
  // App-install ads, TikTok ads and Apple Search Ads: plans and budget policies accept the two providers and the app
  // promotion objective; app_json keeps the promoted app (store, app id, store address, Meta app id, target install cost).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=69').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_policies_v69 (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'meta' CHECK(provider IN ('meta','google','linkedin','tiktok','apple_search')),
      connection_id TEXT NOT NULL, currency TEXT NOT NULL,
      daily_cap_minor INTEGER NOT NULL CHECK(daily_cap_minor>0), monthly_cap_minor INTEGER NOT NULL CHECK(monthly_cap_minor>0),
      revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,provider),
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    INSERT INTO platform_ad_policies_v69(organization_id,project_id,provider,connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at)
      SELECT organization_id,project_id,provider,connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at FROM platform_ad_policies;
    DROP TABLE platform_ad_policies;
    ALTER TABLE platform_ad_policies_v69 RENAME TO platform_ad_policies;
    CREATE TABLE platform_ad_plans_v69 (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      name TEXT NOT NULL, objective TEXT NOT NULL CHECK(objective IN ('OUTCOME_AWARENESS','OUTCOME_TRAFFIC','OUTCOME_APP_PROMOTION')),
      special_category TEXT NOT NULL DEFAULT 'NONE', daily_budget_minor INTEGER NOT NULL CHECK(daily_budget_minor>0), currency TEXT NOT NULL,
      start_date TEXT NOT NULL, end_date TEXT NOT NULL, countries_json TEXT NOT NULL, link_url TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','approved','creating','created','starting','active','paused','failed')),
      digest TEXT NOT NULL, approved_by TEXT, approved_digest TEXT, approved_at TEXT,
      provider_campaign_id TEXT, provider_adset_id TEXT, last_error TEXT, spend_minor INTEGER, spend_checked_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      impressions INTEGER, clicks INTEGER, provider TEXT NOT NULL DEFAULT 'meta' CHECK(provider IN ('meta','google','linkedin','tiktok','apple_search')),
      app_json TEXT,
      FOREIGN KEY(connection_id,organization_id,project_id) REFERENCES platform_connections(id,organization_id,project_id)
    );
    INSERT INTO platform_ad_plans_v69(id,organization_id,project_id,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,approved_by,approved_digest,approved_at,provider_campaign_id,provider_adset_id,last_error,spend_minor,spend_checked_at,revision,created_by,created_at,updated_at,impressions,clicks,provider)
      SELECT id,organization_id,project_id,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,approved_by,approved_digest,approved_at,provider_campaign_id,provider_adset_id,last_error,spend_minor,spend_checked_at,revision,created_by,created_at,updated_at,impressions,clicks,provider FROM platform_ad_plans;
    DROP TABLE platform_ad_plans;
    ALTER TABLE platform_ad_plans_v69 RENAME TO platform_ad_plans;
    CREATE INDEX platform_ad_plan_scope ON platform_ad_plans(organization_id,project_id,state);
    INSERT INTO platform_migrations(version,applied_at) VALUES(69,datetime('now'));
  `))();
  // ASO: tracked App Store search terms and their daily positions, SKAN totals read from AppsFlyer, and store listing
  // drafts that are approved on their exact text before they are written to App Store Connect or Google Play.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=70').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_mobile_keywords (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
      country TEXT NOT NULL, term TEXT NOT NULL, checked_on TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(app_id,country,term),
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    CREATE TABLE platform_mobile_keyword_ranks (
      keyword_id TEXT NOT NULL REFERENCES platform_mobile_keywords(id), day TEXT NOT NULL,
      rank INTEGER CHECK(rank IS NULL OR rank BETWEEN 1 AND 200), result_count INTEGER NOT NULL, leaders_json TEXT NOT NULL, checked_at TEXT NOT NULL,
      PRIMARY KEY(keyword_id,day)
    );
    CREATE TABLE platform_mobile_skan (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL, day TEXT NOT NULL,
      media_source TEXT NOT NULL, campaign TEXT NOT NULL, country TEXT NOT NULL, installs INTEGER NOT NULL CHECK(installs>=0),
      clicks INTEGER, impressions INTEGER, revenue REAL, cost REAL, converted INTEGER, currency TEXT NOT NULL, synced_at TEXT NOT NULL,
      PRIMARY KEY(app_id,day,media_source,campaign,country),
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    CREATE TABLE platform_mobile_listing_drafts (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
      store TEXT NOT NULL CHECK(store IN ('ios','android')), locale TEXT NOT NULL, fields_json TEXT NOT NULL, digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','approved','publishing','published','failed')), revision INTEGER NOT NULL DEFAULT 1,
      approved_by TEXT, approved_digest TEXT, approved_at TEXT, published_at TEXT, last_error TEXT,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    CREATE INDEX platform_mobile_keyword_due ON platform_mobile_keywords(checked_on);
    CREATE INDEX platform_mobile_listing_scope ON platform_mobile_listing_drafts(organization_id,project_id,app_id,updated_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(70,datetime('now'));
  `))();
  // Store reviews of the project's apps and the team's replies, approved on their exact text before they are sent.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=71').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_mobile_reviews (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
      store TEXT NOT NULL CHECK(store IN ('ios','android')), provider_id TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
      title TEXT NOT NULL, body TEXT NOT NULL, author TEXT NOT NULL, territory TEXT NOT NULL, language TEXT NOT NULL, app_version TEXT NOT NULL,
      reviewed_at TEXT NOT NULL, store_reply TEXT, store_reply_at TEXT, fetched_at TEXT NOT NULL,
      UNIQUE(app_id,store,provider_id),
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    CREATE INDEX platform_mobile_review_order ON platform_mobile_reviews(app_id,reviewed_at);
    CREATE TABLE platform_mobile_review_replies (
      review_id TEXT PRIMARY KEY REFERENCES platform_mobile_reviews(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL,
      text TEXT NOT NULL, digest TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('team','ai')),
      state TEXT NOT NULL CHECK(state IN ('draft','approved','sending','sent','failed')), revision INTEGER NOT NULL DEFAULT 1,
      approved_by TEXT, approved_digest TEXT, approved_at TEXT, sent_at TEXT, last_error TEXT,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE platform_mobile_review_sync (
      app_id TEXT NOT NULL, store TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, synced_at TEXT NOT NULL,
      PRIMARY KEY(app_id,store)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(71,datetime('now'));
  `))();
  // Competitor apps per app; their App Store positions are kept with each day's check of the app's own terms.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=72').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_mobile_competitors (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL, apple_id TEXT NOT NULL, name TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(app_id,apple_id),
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    ALTER TABLE platform_mobile_keyword_ranks ADD COLUMN competitors_json TEXT;
    INSERT INTO platform_migrations(version,applied_at) VALUES(72,datetime('now'));
  `))();
  // Ad spend warning thresholds per project: the overspend percentage and a cost-per-install cap per currency.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=73').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_alert_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      overspend_percent INTEGER NOT NULL CHECK(overspend_percent BETWEEN 100 AND 300), cpi_caps_json TEXT NOT NULL,
      updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(73,datetime('now'));
  `))();
  // Ad images of created Meta and TikTok plans, approved on their exact image and text before they are sent.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=74').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_creatives (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, plan_id TEXT NOT NULL REFERENCES platform_ad_plans(id),
      provider TEXT NOT NULL CHECK(provider IN ('meta','tiktok')), image BLOB NOT NULL, thumb BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, sha256 TEXT NOT NULL,
      headline TEXT NOT NULL, primary_text TEXT NOT NULL, cta TEXT NOT NULL, page_id TEXT NOT NULL, digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','approved','uploading','uploaded','failed')), revision INTEGER NOT NULL DEFAULT 1,
      approved_by TEXT, approved_digest TEXT, approved_at TEXT, image_ref TEXT, creative_ref TEXT, ad_ref TEXT, last_error TEXT, uploaded_at TEXT,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX platform_ad_creative_plan ON platform_ad_creatives(plan_id,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(74,datetime('now'));
  `))();
  // Ad videos (the team's own address, fetched by the provider), the TikTok ad group and identity Ryzevo sets up per
  // plan, and Google Play search terms imported from the team's Play Console report.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=75').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_ad_creatives ADD COLUMN video_json TEXT;
    ALTER TABLE platform_ad_creatives ADD COLUMN video_ref TEXT;
    CREATE TABLE platform_tiktok_adgroups (
      plan_id TEXT PRIMARY KEY REFERENCES platform_ad_plans(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      adgroup_id TEXT NOT NULL, identity_id TEXT NOT NULL, display_name TEXT NOT NULL, tiktok_app_id TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE platform_mobile_play_terms (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, app_id TEXT NOT NULL, period_from TEXT NOT NULL, period_to TEXT NOT NULL,
      term TEXT NOT NULL, visitors INTEGER, installs INTEGER, conversion REAL, imported_by TEXT NOT NULL, imported_at TEXT NOT NULL,
      PRIMARY KEY(app_id,period_from,period_to,term),
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(75,datetime('now'));
  `))();
  // Daily figures per sent ad image or video, read from Meta and TikTok for comparison and the fatigue warning.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=76').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_ad_creative_stats (
      creative_id TEXT NOT NULL REFERENCES platform_ad_creatives(id), day TEXT NOT NULL,
      impressions INTEGER NOT NULL, clicks INTEGER NOT NULL, spend_minor INTEGER NOT NULL, conversions INTEGER,
      PRIMARY KEY(creative_id,day)
    );
    ALTER TABLE platform_ad_creatives ADD COLUMN stats_checked_at TEXT;
    CREATE TABLE platform_mobile_review_topics (
      app_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, review_count INTEGER NOT NULL,
      topics_json TEXT NOT NULL, generated_by TEXT NOT NULL, generated_at TEXT NOT NULL,
      FOREIGN KEY(app_id,organization_id,project_id) REFERENCES platform_mobile_apps(id,organization_id,project_id)
    );
    CREATE TABLE platform_mobile_competitor_snapshots (
      app_id TEXT NOT NULL, apple_id TEXT NOT NULL, checked_on TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      name TEXT NOT NULL, rating REAL, rating_count INTEGER, version TEXT, released_at TEXT, notes TEXT, checked_at TEXT NOT NULL,
      PRIMARY KEY(app_id,apple_id,checked_on)
    );
    ALTER TABLE platform_alert_subscriptions ADD COLUMN weekly INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE platform_alert_subscriptions ADD COLUMN weekly_week TEXT;
    INSERT INTO platform_migrations(version,applied_at) VALUES(76,datetime('now'));
  `))();
  // Every tagged arrival of a person (up to 20 kept), for the last-touch and all-touches views; seeded from first touches.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=77').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_attribution_touch_log (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, entity_key TEXT NOT NULL CHECK(length(entity_key)=64),
      campaign TEXT NOT NULL CHECK(length(campaign) BETWEEN 1 AND 100), source TEXT CHECK(source IS NULL OR length(source) BETWEEN 1 AND 64),
      medium TEXT CHECK(medium IS NULL OR length(medium) BETWEEN 1 AND 64), touched_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,entity_key,touched_at,campaign),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_attribution_touch_log_time ON platform_attribution_touch_log(touched_at);
    INSERT OR IGNORE INTO platform_attribution_touch_log SELECT organization_id,project_id,entity_key,campaign,source,medium,touched_at,recorded_at FROM platform_attribution_touches;
    -- İYS merchant (tacir/esnaf) exemption: off until the project turns it on; marked recipients need no prior consent
    -- but are never sent to once İYS holds a rejection.
    ALTER TABLE platform_iys_settings ADD COLUMN merchant_exemption INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE platform_iys_settings ADD COLUMN merchant_by TEXT;
    ALTER TABLE platform_iys_settings ADD COLUMN merchant_at TEXT;
    ALTER TABLE platform_iys_outbox ADD COLUMN recipient_type TEXT NOT NULL DEFAULT 'BIREYSEL' CHECK(recipient_type IN ('BIREYSEL','TACIR'));
    CREATE TABLE platform_iys_merchants (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('EPOSTA','MESAJ')),
      recipient_key TEXT NOT NULL, encrypted_recipient TEXT NOT NULL, masked TEXT NOT NULL, evidence TEXT NOT NULL CHECK(length(evidence) BETWEEN 3 AND 200),
      checked_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,channel,recipient_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(77,datetime('now'));
  `))();
  // Monday pack (weekly coach drafts, off until an approver turns it on) and the weekly read of competitor websites.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=78').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_coach_weekly_pack (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, enabled_by TEXT, enabled_at TEXT,
      last_week TEXT, last_run_at TEXT, last_drafts INTEGER NOT NULL DEFAULT 0, last_ai INTEGER NOT NULL DEFAULT 0, last_note TEXT,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_competitor_sites (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, site_key TEXT NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL,
      checked_on TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('ok','blocked','unreadable')),
      snapshot_json TEXT, checked_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,site_key,checked_on),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_competitor_site_changes (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, site_key TEXT NOT NULL, name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('title','description','headings','new_pages','pricing')), detail_json TEXT NOT NULL, detected_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_competitor_site_changes_recent ON platform_competitor_site_changes(organization_id,project_id,detected_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(78,datetime('now'));
  `))();
  // The Crewin workspace's JSON stores (data/*.json and the agent's files) as rows: lib/db/legacy-records.cjs.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=79').get())db.transaction(()=>db.exec(`
    CREATE TABLE legacy_stores (
      store TEXT PRIMARY KEY, version INTEGER NOT NULL CHECK(version >= 0), updated_at TEXT NOT NULL
    );
    CREATE TABLE legacy_records (
      store TEXT NOT NULL, record_key TEXT NOT NULL, position REAL NOT NULL, body TEXT NOT NULL, body_hash TEXT NOT NULL CHECK(length(body_hash) = 64),
      updated_at TEXT NOT NULL,
      PRIMARY KEY(store,record_key)
    );
    CREATE INDEX legacy_records_order ON legacy_records(store,position);
    INSERT INTO platform_migrations(version,applied_at) VALUES(79,datetime('now'));
  `))();
  // Design studio: the brand kit (logo, colours, font) and the short videos it makes, which Ryzevo hosts itself (uploaded
  // in parts, served at a signed public address for Instagram, Facebook and TikTok), plus the opt-in automatic ad pause
  // and its log (ad-auto-pause.ts). Only new tables, so SQL Server takes
  // the whole round with one db:upgrade.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=80').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_brand_kits (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 1),
      kit_json TEXT NOT NULL, logo_data TEXT, logo_mime TEXT CHECK(logo_mime IS NULL OR logo_mime IN ('image/png','image/jpeg','image/webp')),
      updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_media_videos (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('uploading','ready')), bytes INTEGER NOT NULL CHECK(bytes > 0 AND bytes <= 52428800),
      sha256 TEXT NOT NULL CHECK(length(sha256) = 64), width INTEGER NOT NULL CHECK(width > 0), height INTEGER NOT NULL CHECK(height > 0),
      duration_ms INTEGER NOT NULL CHECK(duration_ms > 0), parts INTEGER NOT NULL CHECK(parts > 0),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, ready_at TEXT,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_media_videos_project ON platform_media_videos(organization_id,project_id,created_at);
    CREATE TABLE platform_media_video_parts (
      video_id TEXT NOT NULL, part INTEGER NOT NULL CHECK(part >= 0), data BLOB NOT NULL,
      PRIMARY KEY(video_id,part),
      FOREIGN KEY(video_id) REFERENCES platform_media_videos(id)
    );
    CREATE TABLE platform_ad_auto_pause (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), kinds_json TEXT NOT NULL,
      enabled_by TEXT, enabled_at TEXT, checked_at TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_ad_auto_pause_log (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, plan_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('overspend','cpi')), spend_minor INTEGER NOT NULL, limit_minor INTEGER NOT NULL, currency TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('paused','failed')), detail TEXT, created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_ad_auto_pause_log_recent ON platform_ad_auto_pause_log(organization_id,project_id,created_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(80,datetime('now'));
  `))();
  // Web mentions: Google News searches for the brand and the team's own RSS/Atom feeds (Google Alerts), read by the
  // worker; complaints and escalations raise a team alert. Plus the licensed music library the operator fills with
  // scripts/music-library.cjs, the Google search ads content (keywords and responsive search ads) of ad plans, and
  // the expert requests: listed partner agencies, the briefs clients send them and the files they deliver.
  // Only new tables (db:upgrade).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=81').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_web_watch (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      queries_json TEXT NOT NULL, feeds_json TEXT NOT NULL, language TEXT NOT NULL CHECK(language IN ('tr','en')),
      checked_at TEXT, last_error TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_web_mentions (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, url_hash TEXT NOT NULL CHECK(length(url_hash) = 64),
      source TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, snippet TEXT NOT NULL, published_at TEXT,
      level TEXT NOT NULL CHECK(level IN ('urgent','complaint','none')), state TEXT NOT NULL CHECK(state IN ('new','seen')),
      first_seen_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,url_hash),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_web_mentions_recent ON platform_web_mentions(organization_id,project_id,first_seen_at);
    CREATE TABLE platform_music_tracks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, mood TEXT NOT NULL, duration_ms INTEGER,
      mime TEXT NOT NULL CHECK(mime IN ('audio/mpeg','audio/mp4','audio/wav')), bytes INTEGER NOT NULL CHECK(bytes > 0 AND bytes <= 15728640),
      sha256 TEXT NOT NULL CHECK(length(sha256) = 64), data BLOB NOT NULL, license TEXT NOT NULL, source TEXT NOT NULL,
      active INTEGER NOT NULL CHECK(active IN (0,1)), created_at TEXT NOT NULL
    );
    CREATE TABLE platform_ad_search_content (
      plan_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, content_json TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest) = 64),
      state TEXT NOT NULL CHECK(state IN ('draft','approved','validated','sent')), approved_by TEXT, approved_at TEXT, validated_digest TEXT, validated_at TEXT,
      sent_at TEXT, provider_ad_group TEXT, last_error TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_partner_profiles (
      project_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, display_name TEXT NOT NULL, summary TEXT NOT NULL,
      services_json TEXT NOT NULL, languages_json TEXT NOT NULL, website TEXT NOT NULL, contact TEXT NOT NULL,
      listed INTEGER NOT NULL CHECK(listed IN (0,1)), updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_expert_requests (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, partner_organization_id TEXT NOT NULL, partner_project_id TEXT NOT NULL,
      service TEXT NOT NULL, brief_json TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('sent','accepted','declined','delivered','revision','approved','cancelled')),
      revisions INTEGER NOT NULL CHECK(revisions >= 0), notes_json TEXT NOT NULL, requested_by TEXT NOT NULL, requested_at TEXT NOT NULL,
      decided_by TEXT, decided_at TEXT, delivered_at TEXT, reviewed_by TEXT, reviewed_at TEXT, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id),
      FOREIGN KEY(partner_project_id,partner_organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_expert_requests_client ON platform_expert_requests(organization_id,project_id,state);
    CREATE INDEX platform_expert_requests_partner ON platform_expert_requests(partner_organization_id,partner_project_id,state);
    CREATE TABLE platform_expert_files (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES platform_expert_requests(id), name TEXT NOT NULL,
      mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp','application/pdf')), bytes INTEGER NOT NULL CHECK(bytes > 0 AND bytes <= 6291456),
      sha256 TEXT NOT NULL CHECK(length(sha256) = 64), parts INTEGER NOT NULL CHECK(parts >= 1), status TEXT NOT NULL CHECK(status IN ('uploading','ready')),
      round INTEGER NOT NULL CHECK(round >= 1), submitted_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX platform_expert_files_request ON platform_expert_files(request_id,round);
    CREATE TABLE platform_expert_file_parts (
      file_id TEXT NOT NULL REFERENCES platform_expert_files(id), part INTEGER NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(file_id,part)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(81,datetime('now'));
  `))();
  // Sales assistant: company searches (Google Maps through DataForSEO, or OpenStreetMap), what each company's own site
  // shows (signals), the contact addresses it publishes, shareable mini analyses, the team's signal choices and the
  // owner's acceptance of the data provider terms, paid provider request counters and a shared Maps result cache.
  // Only new tables (db:upgrade).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=82').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_prospect_insights (
      prospect_id TEXT PRIMARY KEY REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('manual','osm','maps')), source_ref TEXT, city TEXT NOT NULL, address TEXT NOT NULL, category TEXT NOT NULL,
      rating REAL, reviews INTEGER, signals_json TEXT, scanned_at TEXT, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_insights_scope ON platform_prospect_insights(organization_id,project_id);
    CREATE TABLE platform_prospect_contacts (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('email','phone')), value TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('site','osm','maps')),
      source_url TEXT, found_at TEXT NOT NULL,
      UNIQUE(prospect_id,kind,value)
    );
    CREATE INDEX platform_prospect_contacts_scope ON platform_prospect_contacts(organization_id,project_id);
    CREATE TABLE platform_prospect_reports (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL UNIQUE REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash) = 64), content_json TEXT NOT NULL, views INTEGER NOT NULL CHECK(views >= 0),
      last_viewed_at TEXT, expires_at TEXT NOT NULL, revoked_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE platform_prospect_searches (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('osm','maps')),
      city TEXT NOT NULL, sector TEXT NOT NULL, found INTEGER NOT NULL, added INTEGER NOT NULL, without_website INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('done','failed')), created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_searches_recent ON platform_prospect_searches(organization_id,project_id,created_at);
    CREATE TABLE platform_prospect_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, signals_json TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_consents (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, terms_version TEXT NOT NULL, accepted_by TEXT NOT NULL, accepted_at TEXT NOT NULL,
      revoked_by TEXT, revoked_at TEXT,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_provider_usage (
      provider TEXT NOT NULL, scope_key TEXT NOT NULL, period TEXT NOT NULL, requests INTEGER NOT NULL CHECK(requests >= 0),
      PRIMARY KEY(provider,scope_key,period)
    );
    CREATE TABLE platform_maps_cache (
      query_hash TEXT PRIMARY KEY CHECK(length(query_hash) = 64), listings_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(82,datetime('now'));
  `))();
  // Sales assistant, reaching out: approved email sequences sent from the project's own sender (one row per company,
  // one row per sent step), the sales pipeline, a history of touches for the figures, and the team's sales settings.
  // Only new tables (db:upgrade).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=83').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_prospect_outreach (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL UNIQUE REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      contact_id TEXT, email_key TEXT, masked_email TEXT, language TEXT NOT NULL CHECK(language IN ('tr','en')),
      steps_json TEXT NOT NULL, channels_json TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('ai','template','human')),
      state TEXT NOT NULL CHECK(state IN ('draft','active','finished','replied','stopped','bounced','failed')),
      digest TEXT, approved_by TEXT, approved_at TEXT, encrypted_link TEXT,
      sent_steps INTEGER NOT NULL CHECK(sent_steps >= 0 AND sent_steps <= 3), next_due_at TEXT, last_sent_at TEXT, lease_until TEXT,
      wait_reason TEXT, stop_reason TEXT, reply_kind TEXT, reply_summary TEXT, reply_draft TEXT, reply_at TEXT, remind_at TEXT,
      revision INTEGER NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_outreach_due ON platform_prospect_outreach(state,next_due_at);
    CREATE INDEX platform_prospect_outreach_scope ON platform_prospect_outreach(organization_id,project_id);
    CREATE TABLE platform_prospect_outreach_sends (
      id TEXT PRIMARY KEY, outreach_id TEXT NOT NULL REFERENCES platform_prospect_outreach(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      step INTEGER NOT NULL CHECK(step >= 0 AND step <= 2),
      state TEXT NOT NULL CHECK(state IN ('reserved','accepted','delivered','bounced','complained','uncertain','rejected')),
      provider_message_id TEXT, created_at TEXT NOT NULL, submitted_at TEXT, updated_at TEXT NOT NULL,
      UNIQUE(outreach_id,step)
    );
    CREATE INDEX platform_prospect_outreach_sends_recent ON platform_prospect_outreach_sends(organization_id,project_id,submitted_at);
    CREATE TABLE platform_prospect_pipeline (
      prospect_id TEXT PRIMARY KEY REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      stage TEXT NOT NULL CHECK(stage IN ('new','contacted','replied','meeting','proposal','won','lost')),
      value_minor INTEGER, currency TEXT NOT NULL, lost_reason TEXT NOT NULL, assigned_to TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_pipeline_stage ON platform_prospect_pipeline(organization_id,project_id,stage);
    CREATE TABLE platform_prospect_events (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL, detail_json TEXT NOT NULL, actor_id TEXT, created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_events_recent ON platform_prospect_events(organization_id,project_id,created_at);
    CREATE TABLE platform_outreach_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, from_name TEXT NOT NULL, signature TEXT NOT NULL, calendar_url TEXT NOT NULL,
      follow_up_days TEXT NOT NULL, dmarc_state TEXT, dmarc_checked_at TEXT, paused_reason TEXT, paused_at TEXT, updated_by TEXT, updated_at TEXT,
      privacy_url TEXT NOT NULL DEFAULT '', retention_months INTEGER NOT NULL DEFAULT 0 CHECK(retention_months IN (0,3,6,12)), org_wide INTEGER NOT NULL DEFAULT 1 CHECK(org_wide IN (0,1)),
      assign_mode TEXT NOT NULL DEFAULT 'manual' CHECK(assign_mode IN ('manual','round_robin','by_sector')), assign_rules TEXT NOT NULL DEFAULT '[]', assign_cursor INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_optout_tokens (
      token_hash TEXT PRIMARY KEY CHECK(length(token_hash) = 64), organization_id TEXT NOT NULL, project_id TEXT NOT NULL, prospect_id TEXT NOT NULL,
      host TEXT NOT NULL, email_key TEXT NOT NULL, masked_email TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_suppressions (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, host TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,host),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_extra_contacts (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('email','phone')), value TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('import','hunter','guess')),
      recipient_type TEXT NOT NULL CHECK(recipient_type IN ('company','person')), confidence INTEGER, note TEXT NOT NULL, found_at TEXT NOT NULL,
      UNIQUE(prospect_id,kind,value)
    );
    CREATE INDEX platform_prospect_extra_contacts_scope ON platform_prospect_extra_contacts(organization_id,project_id);
    CREATE TABLE platform_prospect_source_terms (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('list','visitors')), terms_version TEXT NOT NULL,
      accepted_by TEXT NOT NULL, accepted_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,kind),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_imports (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, rows_count INTEGER NOT NULL, added INTEGER NOT NULL, skipped INTEGER NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_provider_keys (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN ('hunter')), encrypted_key TEXT NOT NULL, masked TEXT NOT NULL,
      added_by TEXT NOT NULL, added_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,provider),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_visitor_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, site_key TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      allowed_host TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_visitor_companies (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, company_key TEXT NOT NULL, name TEXT NOT NULL, domain TEXT NOT NULL, kind TEXT NOT NULL,
      visits INTEGER NOT NULL CHECK(visits >= 0), pages_json TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,company_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_booking_settings (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, booking_key TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      title TEXT NOT NULL, duration_min INTEGER NOT NULL CHECK(duration_min IN (15,30,45,60)), weekdays TEXT NOT NULL, start_hour INTEGER NOT NULL, end_hour INTEGER NOT NULL,
      notice_hours INTEGER NOT NULL, horizon_days INTEGER NOT NULL, owner_id TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_bookings (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
      encrypted_contact TEXT NOT NULL, email_domain TEXT NOT NULL, prospect_id TEXT, state TEXT NOT NULL CHECK(state IN ('booked','cancelled')),
      task_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_bookings_time ON platform_bookings(organization_id,project_id,starts_at);
    CREATE TABLE platform_prospect_proposals (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL UNIQUE REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      content_json TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('ai','template','human')), token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash) = 64),
      views INTEGER NOT NULL CHECK(views >= 0), last_viewed_at TEXT, expires_at TEXT, revoked_at TEXT, shared_at TEXT, revision INTEGER NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_migrations(version,applied_at) VALUES(83,datetime('now'));
  `))();
  // Sales assistant: a separate sales sending domain (so cold email never risks the main domain's reputation), and the
  // customer groups (segments) the team sells to, with the companies found for each. Only new tables (db:upgrade).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=84').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_outreach_domains (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, domain TEXT NOT NULL, from_local TEXT NOT NULL, reply_to TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','verified','failed')), dkim_json TEXT NOT NULL, proof_json TEXT, checked_at TEXT, first_send_at TEXT,
      added_by TEXT NOT NULL, added_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_prospect_segments (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, reason TEXT NOT NULL,
      fit INTEGER NOT NULL CHECK(fit >= 0 AND fit <= 100), keyword TEXT NOT NULL, signals_json TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('active','paused')), source TEXT NOT NULL CHECK(source IN ('ai','template','human')),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_segments_scope ON platform_prospect_segments(organization_id,project_id);
    CREATE TABLE platform_prospect_segment_members (
      prospect_id TEXT PRIMARY KEY REFERENCES platform_prospects(id), segment_id TEXT NOT NULL REFERENCES platform_prospect_segments(id),
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, added_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_prospect_segment_members_segment ON platform_prospect_segment_members(segment_id);
    INSERT INTO platform_migrations(version,applied_at) VALUES(84,datetime('now'));
  `))();
  // Managed sales service: the pilot companies Ryzevo sends for, the sending domains it manages (one customer each),
  // the prepaid sending credit ledger, and replies that come back to the sequences' reply addresses (kept encrypted for
  // a short time). Only new tables (db:upgrade).
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=85').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_managed_pilots (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','suspended')),
      company_name TEXT NOT NULL, daily_cap INTEGER NOT NULL CHECK(daily_cap >= 1 AND daily_cap <= 50), note TEXT NOT NULL, suspended_reason TEXT NOT NULL,
      verified_by TEXT NOT NULL, verified_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE TABLE platform_managed_domains (
      id TEXT PRIMARY KEY, domain TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('available','assigned','released')),
      organization_id TEXT, project_id TEXT, registrant TEXT NOT NULL CHECK(registrant IN ('customer','ryzevo')), renews_on TEXT,
      from_local TEXT NOT NULL, from_name TEXT NOT NULL, verified INTEGER NOT NULL CHECK(verified IN (0,1)), checked_at TEXT,
      approved_by TEXT, approved_at TEXT, assigned_at TEXT, released_at TEXT, note TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX platform_managed_domains_project ON platform_managed_domains(organization_id,project_id,state);
    CREATE TABLE platform_sending_credits (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('grant','purchase','debit','refund','adjust')), amount INTEGER NOT NULL, send_id TEXT, note TEXT NOT NULL,
      actor TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_sending_credits_scope ON platform_sending_credits(organization_id,project_id,created_at);
    CREATE INDEX platform_sending_credits_send ON platform_sending_credits(send_id);
    CREATE TABLE platform_outreach_inbound (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, outreach_id TEXT NOT NULL, prospect_id TEXT NOT NULL,
      message_key TEXT NOT NULL UNIQUE CHECK(length(message_key) = 64), masked_from TEXT NOT NULL, matched TEXT NOT NULL CHECK(matched IN ('address','domain','other')),
      kind TEXT, state TEXT NOT NULL CHECK(state IN ('new','processed','forwarded','failed')), encrypted_message TEXT NOT NULL,
      received_at TEXT NOT NULL, processed_at TEXT, expires_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_outreach_inbound_scope ON platform_outreach_inbound(organization_id,project_id,received_at);
    CREATE INDEX platform_outreach_inbound_state ON platform_outreach_inbound(state,received_at);
    INSERT INTO platform_migrations(version,applied_at) VALUES(85,datetime('now'));
  `))();
  // Sales assistant follow-up to 83 (which had shipped before these were added): sequences of up to five emails,
  // qualifying and the next step on the pipeline, the weekly goal, and the team's own network contacts. The two widened
  // step limits rebuild their tables. The sends point at the sequences, so the rebuild runs with foreign keys off (the
  // SQLite procedure for changing a table) and checks both tables before it commits.
  // A database from 26-28 November 2026 already has the columns and the contacts table (83 carried them for two days): only
  // what is missing is added. db:upgrade adds the columns and replaces the two CHECK constraints on SQL Server.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=86').get()){
   db.pragma('foreign_keys = OFF');
   const addColumn=(table:string,column:string,definition:string)=>{if(!(db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[]).some(c=>c.name===column))db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);};
   try{db.transaction(()=>{db.exec(`
    CREATE TABLE platform_prospect_outreach_v86 (
      id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL UNIQUE REFERENCES platform_prospects(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      contact_id TEXT, email_key TEXT, masked_email TEXT, language TEXT NOT NULL CHECK(language IN ('tr','en')),
      steps_json TEXT NOT NULL, channels_json TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('ai','template','human')),
      state TEXT NOT NULL CHECK(state IN ('draft','active','finished','replied','stopped','bounced','failed')),
      digest TEXT, approved_by TEXT, approved_at TEXT, encrypted_link TEXT,
      sent_steps INTEGER NOT NULL CHECK(sent_steps >= 0 AND sent_steps <= 5), next_due_at TEXT, last_sent_at TEXT, lease_until TEXT,
      wait_reason TEXT, stop_reason TEXT, reply_kind TEXT, reply_summary TEXT, reply_draft TEXT, reply_at TEXT, remind_at TEXT,
      revision INTEGER NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_prospect_outreach_v86 SELECT * FROM platform_prospect_outreach;
    DROP TABLE platform_prospect_outreach;
    ALTER TABLE platform_prospect_outreach_v86 RENAME TO platform_prospect_outreach;
    CREATE INDEX platform_prospect_outreach_due ON platform_prospect_outreach(state,next_due_at);
    CREATE INDEX platform_prospect_outreach_scope ON platform_prospect_outreach(organization_id,project_id);
    CREATE TABLE platform_prospect_outreach_sends_v86 (
      id TEXT PRIMARY KEY, outreach_id TEXT NOT NULL REFERENCES platform_prospect_outreach(id), organization_id TEXT NOT NULL, project_id TEXT NOT NULL,
      step INTEGER NOT NULL CHECK(step >= 0 AND step <= 4),
      state TEXT NOT NULL CHECK(state IN ('reserved','accepted','delivered','bounced','complained','uncertain','rejected')),
      provider_message_id TEXT, created_at TEXT NOT NULL, submitted_at TEXT, updated_at TEXT NOT NULL,
      UNIQUE(outreach_id,step)
    );
    INSERT INTO platform_prospect_outreach_sends_v86 SELECT * FROM platform_prospect_outreach_sends;
    DROP TABLE platform_prospect_outreach_sends;
    ALTER TABLE platform_prospect_outreach_sends_v86 RENAME TO platform_prospect_outreach_sends;
    CREATE INDEX platform_prospect_outreach_sends_recent ON platform_prospect_outreach_sends(organization_id,project_id,submitted_at);
   `);
    addColumn('platform_prospect_pipeline','qual_problem',"TEXT NOT NULL DEFAULT 'unknown' CHECK(qual_problem IN ('yes','no','unknown'))");
    addColumn('platform_prospect_pipeline','qual_budget',"TEXT NOT NULL DEFAULT 'unknown' CHECK(qual_budget IN ('yes','no','unknown'))");
    addColumn('platform_prospect_pipeline','qual_signer',"TEXT NOT NULL DEFAULT ''");
    addColumn('platform_prospect_pipeline','next_step',"TEXT NOT NULL DEFAULT ''");
    addColumn('platform_prospect_pipeline','next_step_at',"TEXT");
    addColumn('platform_prospect_pipeline','stage_changed_at',"TEXT");
    addColumn('platform_prospect_pipeline','feature_gap',"TEXT NOT NULL DEFAULT ''");
    addColumn('platform_outreach_settings','weekly_goal','INTEGER NOT NULL DEFAULT 25 CHECK(weekly_goal >= 1 AND weekly_goal <= 500)');
    db.exec(`
    CREATE TABLE IF NOT EXISTS platform_network_contacts (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, contact_key TEXT NOT NULL CHECK(length(contact_key) = 64), encrypted_person TEXT NOT NULL,
      company TEXT NOT NULL, company_key TEXT NOT NULL, position TEXT NOT NULL, connected_on TEXT,
      state TEXT NOT NULL CHECK(state IN ('new','asked','helped','not_relevant')), asked_at TEXT, prospect_id TEXT,
      imported_by TEXT NOT NULL, imported_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(organization_id,project_id,contact_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX IF NOT EXISTS platform_network_contacts_company ON platform_network_contacts(organization_id,project_id,company_key);
    INSERT INTO platform_migrations(version,applied_at) VALUES(86,datetime('now'));
   `);
    for(const table of ['platform_prospect_outreach','platform_prospect_outreach_sends'])
      if(db.prepare(`PRAGMA foreign_key_check(${table})`).all().length)throw new Error(`Migration 86 would leave broken references in ${table}.`);
   })();}finally{db.pragma('foreign_keys = ON');}
  }
  // Schema 87 — İYS phone calls (channel ARAMA) for the voice features: the recipient register and the outbox also accept ARAMA, so
  // a commercial call consent from the booking form can be reported to İYS and its status checked before a call. Same
  // columns, same rows; only the channel check widens. On SQL Server db:upgrade replaces the two channel checks.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=87').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_iys_recipients_v87 (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('EPOSTA','MESAJ','ARAMA')),
      recipient_key TEXT NOT NULL CHECK(length(recipient_key)=64), encrypted_recipient TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ONAY','RET')), consent_date TEXT, source TEXT,
      origin TEXT NOT NULL CHECK(origin IN ('query','pull','upload')), checked_at TEXT NOT NULL,
      PRIMARY KEY(organization_id,project_id,channel,recipient_key),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_iys_recipients_v87(organization_id,project_id,channel,recipient_key,encrypted_recipient,status,consent_date,source,origin,checked_at)
      SELECT organization_id,project_id,channel,recipient_key,encrypted_recipient,status,consent_date,source,origin,checked_at FROM platform_iys_recipients;
    DROP TABLE platform_iys_recipients;
    ALTER TABLE platform_iys_recipients_v87 RENAME TO platform_iys_recipients;
    CREATE TABLE platform_iys_outbox_v87 (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('EPOSTA','MESAJ','ARAMA')),
      recipient_key TEXT NOT NULL CHECK(length(recipient_key)=64), encrypted_recipient TEXT, masked TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ONAY','RET')), source TEXT NOT NULL, consent_date TEXT NOT NULL, due_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sent','failed')), attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
      last_error TEXT, transaction_id TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, recipient_type TEXT NOT NULL DEFAULT 'BIREYSEL' CHECK(recipient_type IN ('BIREYSEL','TACIR')),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    INSERT INTO platform_iys_outbox_v87(id,organization_id,project_id,channel,recipient_key,encrypted_recipient,masked,status,source,consent_date,due_at,state,attempts,last_error,transaction_id,created_by,created_at,updated_at,recipient_type)
      SELECT id,organization_id,project_id,channel,recipient_key,encrypted_recipient,masked,status,source,consent_date,due_at,state,attempts,last_error,transaction_id,created_by,created_at,updated_at,recipient_type FROM platform_iys_outbox;
    DROP TABLE platform_iys_outbox;
    ALTER TABLE platform_iys_outbox_v87 RENAME TO platform_iys_outbox;
    CREATE INDEX platform_iys_outbox_due ON platform_iys_outbox(state,due_at);
    CREATE INDEX platform_iys_outbox_recipient ON platform_iys_outbox(organization_id,project_id,channel,recipient_key);
    INSERT INTO platform_migrations(version,applied_at) VALUES(87,datetime('now'));
  `))();
  // Schema 88 — the operator's list of unexpected server errors (grouped, masked, kept 30 days) and leads from Meta
  // instant forms (lead ads): the person's answers are encrypted with the credentials key, one row per Meta lead id.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=88').get())db.transaction(()=>db.exec(`
    CREATE TABLE platform_error_events (
      fingerprint TEXT PRIMARY KEY CHECK(length(fingerprint)=64), source TEXT NOT NULL, name TEXT NOT NULL, code TEXT,
      message TEXT NOT NULL, frames_json TEXT NOT NULL, occurrences INTEGER NOT NULL DEFAULT 1 CHECK(occurrences>=1),
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL
    );
    CREATE INDEX platform_error_events_recent ON platform_error_events(last_seen);
    CREATE TABLE platform_ad_leads (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, project_id TEXT NOT NULL, plan_id TEXT NOT NULL REFERENCES platform_ad_plans(id),
      provider_lead_id TEXT NOT NULL, form_id TEXT NOT NULL, provider_ad_id TEXT, encrypted_answers TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','contacted','won','lost')),
      lead_at TEXT NOT NULL, fetched_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT,
      UNIQUE(organization_id,project_id,provider_lead_id),
      FOREIGN KEY(project_id,organization_id) REFERENCES platform_projects(id,organization_id)
    );
    CREATE INDEX platform_ad_leads_plan ON platform_ad_leads(organization_id,project_id,plan_id,lead_at);
    ALTER TABLE platform_ad_plans ADD COLUMN lead_form_id TEXT;
    ALTER TABLE platform_ad_plans ADD COLUMN leads_synced_at TEXT;
    INSERT INTO platform_migrations(version,applied_at) VALUES(88,datetime('now'));
  `))();
  // Schema 89 — the operator's error email: when an error row was last mailed and how many times it had happened then.
  if(!db.prepare('SELECT 1 FROM platform_migrations WHERE version=89').get())db.transaction(()=>db.exec(`
    ALTER TABLE platform_error_events ADD COLUMN notified_at TEXT;
    ALTER TABLE platform_error_events ADD COLUMN notified_occurrences INTEGER NOT NULL DEFAULT 0;
    INSERT INTO platform_migrations(version,applied_at) VALUES(89,datetime('now'));
  `))();
  return db;
}

// The database the application uses. SQLite (data/platform.sqlite) until PLATFORM_DATABASE_PROVIDER=mssql switches
// to the SQL Server named by ConnectionStrings.Platform in appsettings.json (lib/db/settings.cjs).
export function databaseProvider(): 'sqlite' | 'mssql' {
  return process.env.PLATFORM_DATABASE_PROVIDER === 'mssql' ? 'mssql' : 'sqlite';
}

const globalDb = globalThis as typeof globalThis & { __marketingPlatformDb?: Db };
export function platformDatabase(): Db {
  if (globalDb.__marketingPlatformDb) return globalDb.__marketingPlatformDb;
  if (databaseProvider() === 'mssql') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sql = require('mssql') as typeof import('mssql'), { connectionString } = require('../db/settings.cjs') as { connectionString(): string };
    const value = connectionString();
    if (!value) throw new Error('PLATFORM_DATABASE_PROVIDER=mssql needs ConnectionStrings.Platform in appsettings.json.');
    globalDb.__marketingPlatformDb = mssqlDb(checkIdleConnectionsOnly(new sql.ConnectionPool(value)), sql);
  } else globalDb.__marketingPlatformDb = sqliteDb(openPlatformDatabase());
  // Unexpected errors logged by routes also land in the operator's list (lib/platform/error-events.ts).
  setErrorSink(errorEventSink(globalDb.__marketingPlatformDb));
  return globalDb.__marketingPlatformDb;
}
