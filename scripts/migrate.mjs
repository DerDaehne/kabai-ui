#!/usr/bin/env node
// Kabai UI — migration runner (Node, no psql required)
//
// Applies every migrations/V*.sql in numeric version order (V10 after V9)
// exactly ONCE, recording applied versions in the schema_migrations table.
// Re-runs are therefore always safe — regardless of whether an individual
// migration file is idempotent on its own (V3/V6 are not: CREATE TRIGGER
// without a DROP guard).
//
// The V*.sql files are unmodified copies from the kabai backend repo
// (migrations/ in https://codeberg.org/danszek/kb.ai) — never edit them
// here; update them only via the sync process (see README, "Database
// schema").
//
// Invocation contexts:
//   1. Container start: the Docker image runs this before the app server,
//      so starting a new image is all it takes to bring the configured
//      database up to date.
//   2. Host / external database: `npm run migrate` with KABAI_DB_* set
//      (e.g. `set -a; . ./.env; set +a`).
//
// Credentials: KABAI_DB_USER / KABAI_DB_PASSWORD. If they are not set,
// migrations are SKIPPED with a warning and the process exits 0 — for
// setups where the database schema is managed externally. A failed
// migration exits non-zero so the app does not start against a broken
// or half-migrated schema.
//
// Existing databases are detected automatically: every known migration has
// a feature probe (table/column/trigger/function marker), checked for each
// version that is not in the ledger yet — regardless of how the ledger got
// into that state (pre-runner database, interrupted earlier run). Versions
// whose features are already present are recorded as applied WITHOUT
// executing anything — only genuinely missing migrations run. An existing
// database is therefore never touched beyond what a fresh migration would
// add.
//
// Options:
//   --baseline VN   Manual override of the automatic detection: marks
//                   V1..VN as applied WITHOUT executing them.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const MIGRATIONS_DIR =
	process.env.MIGRATIONS_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

let baseline = '';
const args = process.argv.slice(2);
if (args[0] === '--baseline') {
	baseline = args[1] || '';
	if (!/^V\d+$/.test(baseline)) {
		console.error('--baseline requires a version, e.g. --baseline V9');
		process.exit(1);
	}
}

const user = process.env.KABAI_DB_USER;
const password = process.env.KABAI_DB_PASSWORD;

if (!user || !password) {
	console.warn(
		'[migrate] WARNING: KABAI_DB_USER/KABAI_DB_PASSWORD not set — skipping database migrations.\n' +
			'[migrate] Set both variables if Kabai UI should manage the schema (recommended).'
	);
	process.exit(0);
}

const sql = postgres({
	host: process.env.KABAI_DB_HOST || 'localhost',
	port: parseInt(process.env.KABAI_DB_PORT || '5432'),
	database: process.env.KABAI_DB_NAME || 'kabai',
	username: user,
	password,
	max: 1,
	connect_timeout: 15,
	backoff: () => 1, // retry after a second instead of the growing default
	onnotice: () => {},
	ssl: process.env.KABAI_DB_SSL === 'true' ? 'require' : undefined
});

// After a host reboot Docker starts containers without honouring depends_on,
// so the database may come up later than this script.
const DB_WAIT_SECONDS = 60;
const NOT_READY_YET = new Set([
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'EAI_AGAIN',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ETIMEDOUT',
	'CONNECT_TIMEOUT',
	'CONNECTION_CLOSED',
	'57P03' // PostgreSQL: "the database system is starting up"
]);

async function waitForDatabase() {
	let lastError = 'connection closed during login';
	// A timer, because the driver reconnects forever without raising an error
	// when the server closes the connection before the login is complete.
	const giveUp = setTimeout(() => {
		console.error(
			`[migrate] FAILED: database not reachable after ${DB_WAIT_SECONDS} s (${lastError})`
		);
		process.exit(1);
	}, DB_WAIT_SECONDS * 1000);
	let announced = false;
	try {
		for (;;) {
			try {
				await sql`SELECT 1`;
				return;
			} catch (err) {
				if (!NOT_READY_YET.has(err.code)) throw err;
				lastError = err.code;
				if (!announced)
					console.log(`[migrate] database not ready (${err.code}), waiting up to ${DB_WAIT_SECONDS} s`);
				announced = true;
				await new Promise((resolve) => setTimeout(resolve, 1000));
			}
		}
	} finally {
		clearTimeout(giveUp);
	}
}

// Numeric version sort over basenames (V10 correctly sorts after V9)
const files = readdirSync(MIGRATIONS_DIR)
	.filter((f) => /^V\d+__.*\.sql$/.test(f))
	.sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)));

// Feature probes: "is this migration's effect already present?" Used to
// auto-baseline databases that were set up before the runner existed.
// New migrations (V10+) without a probe are simply applied when missing.
const tableExists = async (name) =>
	(await sql`SELECT to_regclass(${name}) IS NOT NULL AS x`)[0].x;
const columnExists = async (table, column) =>
	(await sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns
		WHERE table_name = ${table} AND column_name = ${column}) AS x`)[0].x;
const triggerExists = async (name) =>
	(await sql`SELECT EXISTS (SELECT 1 FROM pg_trigger
		WHERE tgname = ${name} AND NOT tgisinternal) AS x`)[0].x;
const functionContains = async (name, needle) =>
	(await sql`SELECT EXISTS (SELECT 1 FROM pg_proc
		WHERE proname = ${name} AND prosrc LIKE ${'%' + needle + '%'}) AS x`)[0].x;

const featureProbes = {
	V1: () => tableExists('tickets'),
	V2: () => columnExists('tickets', 'model'),
	V3: () => triggerExists('tickets_notify'),
	V4: () => tableExists('ticket_relations'),
	V5: () => triggerExists('ticket_comments_notify'),
	V6: () => triggerExists('projects_create_human_statuses'),
	V7: () => tableExists('notes'),
	V8: () => columnExists('tickets', 'docs_required'),
	V9: () => functionContains('verify_kanban_rules_and_transitions', 'kabai_docs_link_ticket'),
	V10: () => functionContains('verify_kanban_rules_and_transitions', 'Epic documentation duty'),
	V12: () => tableExists('canvases'),
	V13: () => tableExists('attachments')
};

try {
	await waitForDatabase();

	await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
		version    TEXT PRIMARY KEY,
		applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`;

	const appliedRows = await sql`SELECT version FROM schema_migrations`;
	const alreadyApplied = new Set(appliedRows.map((r) => r.version));

	let applied = 0;
	let skipped = 0;

	for (const file of files) {
		const version = file.split('__')[0];

		if (alreadyApplied.has(version)) {
			skipped++;
			continue;
		}

		if (baseline) {
			// Mark as applied without executing — up to and including the baseline
			await sql`INSERT INTO schema_migrations (version) VALUES (${version})`;
			console.log(`[migrate] baseline  ${version} (${file})`);
			applied++;
			if (version === baseline) break;
			continue;
		}

		// Auto-detection for pre-runner databases (and runs interrupted before
		// the ledger was complete): if this migration's feature probe confirms
		// its effect is already present, record it WITHOUT executing — only
		// genuinely missing migrations run. Checked per version, on every run.
		const probe = featureProbes[version];
		if (probe && (await probe())) {
			await sql`INSERT INTO schema_migrations (version) VALUES (${version})`;
			console.log(`[migrate] detected  ${version} already present (${file}) — recorded, not re-run`);
			applied++;
			continue;
		}

		console.log(`[migrate] applying  ${version} (${file})`);
		// Migration + version record in ONE transaction
		await sql.begin(async (tx) => {
			await tx.file(join(MIGRATIONS_DIR, file));
			await tx`INSERT INTO schema_migrations (version) VALUES (${version})`;
		});
		applied++;
	}

	console.log(`[migrate] Done: ${applied} applied, ${skipped} skipped (already up to date).`);
} catch (err) {
	console.error(`[migrate] FAILED: ${err.message}`);
	console.error('[migrate] Not starting with a broken or half-migrated schema.');
	process.exitCode = 1;
} finally {
	await sql.end({ timeout: 5 });
}
