import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/**
 * Isolated database module (currently Node 22 built-in `node:sqlite`).
 * Keeping all schema & connection logic here makes swapping to Postgres straightforward later.
 */
export function openDb(dbPath = process.env.DATABASE_PATH ?? "./kalantra-ts.db"): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'studio',
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device TEXT NOT NULL DEFAULT 'desktop',
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      active_branch TEXT NOT NULL DEFAULT 'main',
      template_name TEXT,
      review_download_allowed INTEGER NOT NULL DEFAULT 0,
      project_meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_revisions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      branch TEXT NOT NULL DEFAULT 'main',
      label TEXT NOT NULL,
      author_id TEXT,
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collaborators (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'reviewer',
      created_at TEXT NOT NULL,
      UNIQUE(project_id, email)
    );

    CREATE TABLE IF NOT EXISTS review_comments (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      author_name TEXT NOT NULL,
      frame INTEGER,
      fps_num INTEGER,
      fps_den INTEGER,
      time_ticks INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS review_approvals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      reviewer_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'approved',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS studio_governance (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      local_only_ai INTEGER NOT NULL DEFAULT 0,
      local_only_project INTEGER NOT NULL DEFAULT 0,
      cloud_consent_granted INTEGER NOT NULL DEFAULT 0,
      training_opt_out INTEGER NOT NULL DEFAULT 1,
      monthly_budget_usd REAL NOT NULL DEFAULT 50.0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gen_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      engine_job_id TEXT,
      idempotency_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'local',
      params_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued',
      progress REAL,
      cost_usd REAL NOT NULL DEFAULT 0.0,
      result_json TEXT,
      error_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS tantra_model_calls (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      user_id TEXT,
      route TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0.0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tantra_model_calls_proj ON tantra_model_calls(project_id, created_at);

    CREATE TABLE IF NOT EXISTS qc_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      sequence_name TEXT NOT NULL,
      integrated_lufs REAL NOT NULL DEFAULT -14.0,
      true_peak_db REAL NOT NULL DEFAULT -1.0,
      black_frames INTEGER NOT NULL DEFAULT 0,
      frozen_frames INTEGER NOT NULL DEFAULT 0,
      caption_issues INTEGER NOT NULL DEFAULT 0,
      passed INTEGER NOT NULL DEFAULT 1,
      sha256 TEXT NOT NULL DEFAULT '',
      issues TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      storage_key TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      prod_meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      user_id TEXT,
      org_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      dedupe_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      acknowledged_at TEXT
    );

    CREATE TABLE IF NOT EXISTS scim_tokens (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_by TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS media_uploads (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      prod_meta TEXT NOT NULL DEFAULT '{}',
      size_total INTEGER NOT NULL,
      received INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tantra_values (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tantra_streams (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL,
      record_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tantra_streams_key ON tantra_streams(key, seq);

    CREATE TABLE IF NOT EXISTS review_links (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT 'Client Review',
      allow_download INTEGER NOT NULL DEFAULT 0,
      watermark INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_links_proj ON review_links(project_id);

    CREATE TABLE IF NOT EXISTS project_locks (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      resource_key TEXT NOT NULL,
      holder_user_id TEXT NOT NULL,
      holder_name TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (project_id, resource_key)
    );

    -- Phase 5: Enterprise SOC 2 hash-chained audit ledger
    CREATE TABLE IF NOT EXISTS audit_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      actor_user_id TEXT,
      action TEXT NOT NULL,
      resource TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      prev_hash TEXT NOT NULL,
      entry_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Organisations: who may manage SSO and read an organisation's audit log.
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS org_members (
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id);

    -- Phase 5: SAML 2.0 / OIDC SSO provider configurations
    CREATE TABLE IF NOT EXISTS sso_configs (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL UNIQUE,
      protocol TEXT NOT NULL CHECK (protocol IN ('saml2', 'oidc')),
      issuer_url TEXT NOT NULL,
      sso_url TEXT NOT NULL,
      client_id TEXT NOT NULL DEFAULT '',
      enforce_sso INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    -- Phase 5: SCIM 2.0 directory users
    CREATE TABLE IF NOT EXISTS scim_users (
      id TEXT PRIMARY KEY,
      external_id TEXT,
      user_name TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      email TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      groups_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    -- Phase 5: Creator .fcgt template marketplace
    CREATE TABLE IF NOT EXISTS marketplace_templates (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Title',
      description TEXT NOT NULL DEFAULT '',
      aspect TEXT NOT NULL DEFAULT '16:9',
      version TEXT NOT NULL DEFAULT '1.0.0',
      tags_json TEXT NOT NULL DEFAULT '[]',
      payload_json TEXT NOT NULL DEFAULT '{}',
      installs INTEGER NOT NULL DEFAULT 0,
      price_usd REAL NOT NULL DEFAULT 0.0,
      created_at TEXT NOT NULL
    );

    -- Phase 5: Remote recording rooms
    CREATE TABLE IF NOT EXISTS recording_rooms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      host_user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      room_token_hash TEXT NOT NULL UNIQUE,
      max_guests INTEGER NOT NULL DEFAULT 4,
      record_resolution TEXT NOT NULL DEFAULT '1080p',
      fps INTEGER NOT NULL DEFAULT 30,
      created_at TEXT NOT NULL,
      ended_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_recording_rooms_proj ON recording_rooms(project_id);

    -- Phase 5: Third-party plugin manifests (VST3 / AU / OpenFX)
    CREATE TABLE IF NOT EXISTS plugin_registry (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      plugin_type TEXT NOT NULL CHECK (plugin_type IN ('vst3', 'au', 'openfx')),
      name TEXT NOT NULL,
      vendor TEXT NOT NULL DEFAULT 'Unknown',
      version TEXT NOT NULL DEFAULT '1.0.0',
      enabled INTEGER NOT NULL DEFAULT 1,
      sandbox_mode TEXT NOT NULL DEFAULT 'out-of-process',
      sha256 TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, plugin_type, name)
    );
  `);

  // Safe migration for pre-existing databases created before engine_job_id existed.
  const jobCols = db.prepare("PRAGMA table_info(gen_jobs)").all() as Array<{ name: string }>;
  if (!jobCols.some((c) => c.name === "engine_job_id")) {
    db.exec("ALTER TABLE gen_jobs ADD COLUMN engine_job_id TEXT;");
  }
  // Audit entries and SSO configurations belong to an organisation. Rows from before
  // organisations keep a null org_id: no organisation's admins see or manage them.
  for (const table of ["audit_logs", "sso_configs"]) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "org_id")) db.exec(`ALTER TABLE ${table} ADD COLUMN org_id TEXT;`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_audit_logs_org ON audit_logs(org_id, seq);");
  // Collaborators join with an invite code: access belongs to the account that accepted it
  // (user_id), never to whoever signs up with the invited address. Revisions keep the project file.
  const addColumns = (table: string, columns: Record<string, string>) => {
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
    for (const [name, type] of Object.entries(columns)) {
      if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type};`);
    }
  };
  addColumns("collaborators", { user_id: "TEXT", invite_hash: "TEXT", invite_expires_at: "TEXT", accepted_at: "TEXT" });
  addColumns("project_revisions", { author_name: "TEXT", file_key: "TEXT", size_bytes: "INTEGER" });
  addColumns("media_assets", { sha256: "TEXT", uploaded_by: "TEXT" });
  // The owner's cap on Tantra's autonomy in the project, enforced on Tantra's requests (T-12).
  addColumns("studio_governance", { tantra_max_mode: "TEXT NOT NULL DEFAULT 'autopilot'" });
  // Organisation controls: projects may belong to an organisation, which may cap their AI spend;
  // SCIM directory entries belong to the organisation whose token made them.
  addColumns("organizations", { monthly_cap_usd: "REAL" });
  addColumns("projects", { org_id: "TEXT" });
  addColumns("scim_users", { org_id: "TEXT" });
  db.exec("CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(org_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_alerts_user ON alerts(user_id, created_at);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_alerts_org ON alerts(org_id, created_at);");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_collaborators_invite ON collaborators(invite_hash) WHERE invite_hash IS NOT NULL;");
  db.exec("CREATE INDEX IF NOT EXISTS idx_collaborators_user ON collaborators(user_id);");

  return db;
}

/** Sum USD spent on media jobs + model calls for a project during the current UTC calendar month (YYYY-MM). */
/**
 * One attempt against a fixed-window limit kept in the database, so limits hold across restarts
 * and every process using the same database. Returns false once `max` attempts were made in the
 * window. Windows that have ended are swept now and then.
 */
export function hitRateLimit(db: DatabaseSync, key: string, max: number, windowMs: number, now = Date.now()): boolean {
  if (Math.random() < 0.01) db.prepare("DELETE FROM rate_limits WHERE reset_at <= ?").run(now);
  const row = db.prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?").get(key) as { count: number; reset_at: number } | undefined;
  if (!row || now >= row.reset_at) {
    db.prepare("INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at").run(
      key,
      now + windowMs,
    );
    return true;
  }
  if (row.count >= max) return false;
  db.prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?").run(key);
  return true;
}

export function monthlySpendUsd(db: DatabaseSync, projectId: string, now = new Date()): number {
  const monthPrefix = `${now.toISOString().slice(0, 7)}%`;
  const jobRow = db
    .prepare(
      "SELECT COALESCE(SUM(cost_usd), 0) AS total FROM gen_jobs WHERE project_id = ? AND created_at LIKE ? AND status NOT IN ('cancelled', 'failed')",
    )
    .get(projectId, monthPrefix) as { total: number };
  const modelRow = db
    .prepare(
      "SELECT COALESCE(SUM(cost_usd), 0) AS total FROM tantra_model_calls WHERE project_id = ? AND created_at LIKE ?",
    )
    .get(projectId, monthPrefix) as { total: number };
  return Number(jobRow.total ?? 0) + Number(modelRow.total ?? 0);
}

const GENESIS_HASH = "0".repeat(64);

function computeAuditHash(
  prevHash: string,
  id: string,
  actor: string | null,
  action: string,
  resource: string,
  detailsJson: string,
  createdAt: string,
  orgId: string | null,
): string {
  const org = orgId == null ? "" : `|org:${orgId}`;
  return createHash("sha256")
    .update(`${prevHash}|${id}|${actor ?? ""}|${action}|${resource}|${detailsJson}|${createdAt}${org}`)
    .digest("hex");
}

export interface AuditEntry {
  seq: number;
  id: string;
  actor_user_id: string | null;
  action: string;
  resource: string;
  details: Record<string, unknown>;
  prev_hash: string;
  entry_hash: string;
  created_at: string;
  /** The organisation whose log holds the entry; null for an account's own activity. */
  org_id: string | null;
}

/** Append a tamper-evident SHA-256 hash-chained audit log record (SOC 2 trail). */
export function appendAuditLog(
  db: DatabaseSync,
  actorUserId: string | null,
  action: string,
  resource: string,
  details: Record<string, unknown> = {},
  orgId: string | null = null,
): AuditEntry {
  const prev = db.prepare("SELECT entry_hash FROM audit_logs ORDER BY seq DESC LIMIT 1").get() as { entry_hash: string } | undefined;
  const prevHash = prev?.entry_hash ?? GENESIS_HASH;
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const detailsJson = JSON.stringify(details);
  const entryHash = computeAuditHash(prevHash, id, actorUserId, action, resource, detailsJson, createdAt, orgId);
  const res = db
    .prepare(
      `INSERT INTO audit_logs (id, actor_user_id, action, resource, details_json, prev_hash, entry_hash, created_at, org_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, actorUserId, action, resource, detailsJson, prevHash, entryHash, createdAt, orgId);
  return {
    seq: Number(res.lastInsertRowid),
    id,
    actor_user_id: actorUserId,
    action,
    resource,
    details,
    prev_hash: prevHash,
    entry_hash: entryHash,
    created_at: createdAt,
    org_id: orgId,
  };
}

/** Recompute every hash in `audit_logs` to prove no record was modified or deleted out-of-band. */
/**
 * Checks the whole chain (one changed entry breaks every hash after it). With `orgId`, `count`
 * is that organisation's entries, so an organisation learns nothing about the size of others' logs.
 */
export function verifyAuditChain(db: DatabaseSync, orgId?: string): { valid: boolean; count: number; brokenAtSeq?: number } {
  const rows = db.prepare("SELECT * FROM audit_logs ORDER BY seq ASC").all() as Array<Record<string, unknown>>;
  const count = orgId === undefined ? rows.length : rows.filter((r) => r.org_id === orgId).length;
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    if (String(row.prev_hash) !== expectedPrev) {
      return { valid: false, count, brokenAtSeq: Number(row.seq) };
    }
    const computed = computeAuditHash(
      String(row.prev_hash),
      String(row.id),
      row.actor_user_id == null ? null : String(row.actor_user_id),
      String(row.action),
      String(row.resource),
      String(row.details_json),
      String(row.created_at),
      row.org_id == null ? null : String(row.org_id),
    );
    if (computed !== String(row.entry_hash)) {
      return { valid: false, count, brokenAtSeq: Number(row.seq) };
    }
    expectedPrev = computed;
  }
  return { valid: true, count };
}
