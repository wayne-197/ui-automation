import pg from "pg";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureClientWorkspace } from "./blobStorage.js";

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;
const pool = connectionString
  ? new Pool({
      connectionString,
      ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : false
    })
  : null;

export function isDatabaseConfigured() {
  return Boolean(pool);
}

export async function initializeDatabase() {
  if (!pool) return;

  await runMigrations().catch(async (error) => {
    if (error?.code !== "3D000") throw error;
    await ensureConfiguredDatabaseExists();
    await runMigrations();
  });
}

async function runMigrations() {
  await pool.query(`
    create table if not exists app_users (
      id text primary key,
      email text unique not null,
      display_name text not null,
      created_at timestamptz not null default now(),
      last_login_at timestamptz not null default now()
    )
  `);

  await pool.query(`
    create table if not exists client_profiles (
      id text primary key,
      name text not null,
      base_url text,
      instructions text not null default '',
      local_context_path text,
      local_artifact_path text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `);

  await pool.query(`alter table client_profiles add column if not exists local_context_path text`);
  await pool.query(`alter table client_profiles add column if not exists local_artifact_path text`);

  await pool.query(`
    create table if not exists client_memories (
      id bigserial primary key,
      client_id text not null references client_profiles(id) on delete cascade,
      kind text not null default 'note',
      content text not null,
      source_job_id text,
      relevance_tags text[] not null default '{}',
      confidence numeric not null default 0.6,
      created_at timestamptz not null default now(),
      last_used_at timestamptz
    )
  `);

  await pool.query(`
    create table if not exists run_summaries (
      id bigserial primary key,
      job_id text unique not null,
      client_id text not null,
      user_id text not null,
      title text not null,
      target_url text not null,
      prompt text not null,
      status text not null,
      summary text not null,
      action_count integer not null default 0,
      failure_reason text,
      video_key text,
      report jsonb,
      created_at timestamptz not null default now()
    )
  `);

  await pool.query(`create index if not exists idx_client_memories_client_id on client_memories(client_id)`);
  await pool.query(`create index if not exists idx_run_summaries_client_id on run_summaries(client_id, created_at desc)`);
}

async function ensureConfiguredDatabaseExists() {
  const target = new URL(connectionString);
  const databaseName = target.pathname.replace(/^\//, "");
  if (!databaseName) return;

  target.pathname = "/postgres";
  const maintenancePool = new Pool({
    connectionString: target.toString(),
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : false
  });

  try {
    const exists = await maintenancePool.query("select 1 from pg_database where datname = $1", [databaseName]);
    if (exists.rowCount === 0) {
      await maintenancePool.query(`create database ${quoteIdentifier(databaseName)}`);
    }
  } finally {
    await maintenancePool.end().catch(() => {});
  }
}

export async function loginUser({ email, displayName }) {
  if (!pool) {
    throw new Error("Postgres is not configured. Set DATABASE_URL in .env.");
  }

  const normalizedEmail = email.trim().toLowerCase();
  const name = displayName.trim();
  const id = normalizedEmail.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "user";

  const result = await pool.query(
    `
      insert into app_users (id, email, display_name, last_login_at)
      values ($1, $2, $3, now())
      on conflict (email)
      do update set
        display_name = excluded.display_name,
        last_login_at = now()
      returning id, email, display_name as "displayName", created_at as "createdAt", last_login_at as "lastLoginAt"
    `,
    [id, normalizedEmail, name]
  );

  return result.rows[0];
}

export async function getClientContext({ clientId, targetUrl, prompt }) {
  const workspace = await ensureClientWorkspace(clientId || "default-client");
  if (!pool || !clientId) {
    return buildEmptyClientContext(clientId, targetUrl, workspace);
  }

  await ensureClientProfile({ clientId, targetUrl, workspace });

  const [profileResult, memoryResult, runResult] = await Promise.all([
    pool.query(
      `
        select
          id,
          name,
          base_url as "baseUrl",
          instructions,
          local_context_path as "localContextPath",
          local_artifact_path as "localArtifactPath"
        from client_profiles
        where id = $1
      `,
      [clientId]
    ),
    pool.query(
      `
        select id, kind, content, relevance_tags as "relevanceTags", confidence
        from client_memories
        where client_id = $1
        order by created_at desc
        limit 50
      `,
      [clientId]
    ),
    pool.query(
      `
        select title, target_url as "targetUrl", prompt, status, summary, failure_reason as "failureReason", created_at as "createdAt"
        from run_summaries
        where client_id = $1
        order by created_at desc
        limit 12
      `,
      [clientId]
    )
  ]);

  const memories = selectRelevantMemories(memoryResult.rows, { targetUrl, prompt }).slice(0, 8);
  if (memories.length > 0) {
    await pool.query(
      `update client_memories set last_used_at = now() where id = any($1::bigint[])`,
      [memories.map((memory) => memory.id)]
    ).catch(() => {});
  }

  return {
    profile: profileResult.rows[0] || buildEmptyClientContext(clientId, targetUrl, workspace).profile,
    memories,
    recentRunSummaries: runResult.rows.slice(0, 5),
    localContextPath: workspace.contextDir,
    localArtifactPath: workspace.clientRoot
  };
}

export async function saveRunSummary({ jobId, result, status, error }) {
  if (!pool || !result) return;

  const metadata = result.metadata || {};
  const trace = metadata.automationTrace || [];
  const analysis = result.analysis || {};
  const clientId = result.clientId || result.userId || "default-client";
  const summary = String(analysis.summary || error || "Run completed without a summary.").slice(0, 2000);
  const failureReason = status === "failed" ? String(error || result.runError || summary).slice(0, 1000) : null;

  const workspace = await ensureClientWorkspace(clientId);
  await ensureClientProfile({ clientId, targetUrl: result.targetUrl, workspace });
  await pool.query(
    `
      insert into run_summaries (
        job_id,
        client_id,
        user_id,
        title,
        target_url,
        prompt,
        status,
        summary,
        action_count,
        failure_reason,
        video_key,
        report
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
      on conflict (job_id)
      do update set
        status = excluded.status,
        summary = excluded.summary,
        action_count = excluded.action_count,
        failure_reason = excluded.failure_reason,
        video_key = excluded.video_key,
        report = excluded.report
    `,
    [
      jobId,
      clientId,
      result.userId || "anonymous-user",
      result.title || "Untitled run",
      result.targetUrl || "",
      result.prompt || "",
      status,
      summary,
      trace.length,
      failureReason,
      result.videoStorage?.key || result.videoFileName || null,
      JSON.stringify({
        passed: analysis.passed ?? null,
        confidence: analysis.confidence ?? 0,
        findings: Array.isArray(analysis.findings) ? analysis.findings.slice(0, 10) : [],
        suggestedChecks: Array.isArray(analysis.suggestedChecks) ? analysis.suggestedChecks.slice(0, 10) : []
      })
    ]
  );

  await upsertMemoryFromRun({ clientId, jobId, result, status, summary, failureReason });
  await writeClientContextSnapshot({ clientId, workspace, result, status, summary, failureReason }).catch(() => {});
}

async function ensureClientProfile({ clientId, targetUrl, workspace }) {
  const clientWorkspace = workspace || await ensureClientWorkspace(clientId);
  const baseUrl = getBaseUrl(targetUrl);
  await pool.query(
    `
      insert into client_profiles (id, name, base_url, local_context_path, local_artifact_path)
      values ($1, $2, $3, $4, $5)
      on conflict (id)
      do update set
        base_url = coalesce(client_profiles.base_url, excluded.base_url),
        local_context_path = excluded.local_context_path,
        local_artifact_path = excluded.local_artifact_path,
        updated_at = now()
    `,
    [clientId, humanizeClientId(clientId), baseUrl, clientWorkspace.contextDir, clientWorkspace.clientRoot]
  );
}

async function upsertMemoryFromRun({ clientId, jobId, result, status, summary, failureReason }) {
  const tags = buildTags(`${result.targetUrl || ""} ${result.prompt || ""} ${result.title || ""}`);
  const content = status === "failed"
    ? `Failure pattern: ${failureReason || summary}`
    : `Successful flow: ${summary}`;

  await pool.query(
    `
      insert into client_memories (client_id, kind, content, source_job_id, relevance_tags, confidence)
      values ($1, $2, $3, $4, $5, $6)
    `,
    [clientId, status === "failed" ? "failure" : "success", content.slice(0, 1200), jobId, tags, status === "failed" ? 0.75 : 0.65]
  );
}

function selectRelevantMemories(memories, { targetUrl, prompt }) {
  const keywords = new Set(buildTags(`${targetUrl || ""} ${prompt || ""}`));
  return memories
    .map((memory) => {
      const tags = memory.relevanceTags || [];
      const tagScore = tags.filter((tag) => keywords.has(tag)).length;
      const textScore = [...keywords].filter((keyword) => memory.content.toLowerCase().includes(keyword)).length;
      return {
        ...memory,
        score: tagScore * 2 + textScore + Number(memory.confidence || 0)
      };
    })
    .filter((memory) => memory.score > 0.5)
    .sort((a, b) => b.score - a.score);
}

async function writeClientContextSnapshot({ clientId, workspace, result, status, summary, failureReason }) {
  const snapshot = {
    clientId,
    localContextPath: workspace.contextDir,
    localArtifactPath: workspace.clientRoot,
    lastRun: {
      title: result.title,
      targetUrl: result.targetUrl,
      prompt: result.prompt,
      status,
      summary,
      failureReason,
      videoKey: result.videoStorage?.key || null,
      updatedAt: new Date().toISOString()
    }
  };
  await writeFile(path.join(workspace.contextDir, "client-context.json"), `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  await writeFile(
    path.join(workspace.contextDir, "README.md"),
    [
      `# ${humanizeClientId(clientId)} Context`,
      "",
      `Client ID: ${clientId}`,
      `Local artifact folder: ${workspace.clientRoot}`,
      `Local context folder: ${workspace.contextDir}`,
      "",
      "The database stores this folder path in client_profiles.local_context_path.",
      "The agent can use the DB profile to locate this local context folder for future runs.",
      ""
    ].join("\n"),
    "utf8"
  );
}

function buildEmptyClientContext(clientId, targetUrl, workspace = null) {
  return {
    profile: {
      id: clientId || "default-client",
      name: humanizeClientId(clientId || "default-client"),
      baseUrl: getBaseUrl(targetUrl),
      instructions: "",
      localContextPath: workspace?.contextDir || null,
      localArtifactPath: workspace?.clientRoot || null
    },
    memories: [],
    recentRunSummaries: [],
    localContextPath: workspace?.contextDir || null,
    localArtifactPath: workspace?.clientRoot || null
  };
}

function buildTags(value) {
  return [...new Set(String(value).toLowerCase()
    .match(/[a-z0-9]{3,}/g) || [])]
    .filter((word) => !["https", "http", "www", "com", "the", "and", "for", "with", "that", "this"].includes(word))
    .slice(0, 20);
}

function getBaseUrl(value) {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname}`;
  } catch {
    return null;
  }
}

function humanizeClientId(value) {
  return String(value || "default-client")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function quoteIdentifier(value) {
  return `"${String(value).replace(/"/g, "\"\"")}"`;
}
