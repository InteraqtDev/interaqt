/**
 * Migration bookkeeping under failures: the migration lock and the migration log.
 *
 * A failing `migrate()` call must leave the database retryable: the lock it acquired is
 * released, the failure is recorded, and the error the caller sees is the original cause.
 * Only a process that dies (no code runs afterwards) or a database that cannot even run
 * the release statement leaves the lock held; that case is reported with the documented
 * recovery (`forceReleaseMigrationLock`).
 *
 * Before the fix, a failure after `beginMigration` acquired the lock but before it wrote
 * the migration log row left the lock held with no run to finish it, so every retry failed
 * with "Migration is already running" (migration fuzz seeds 148/150 in PR #56, 178 and 116
 * after PR #58, and 178/230/368 of the migration fuzz base pool on v4.14.1 once the
 * ScopedSequence axis shifted the call count). The sweep below injects one failure at every
 * database call of a migration in turn, so no call site of the bookkeeping can regress
 * unnoticed.
 */
import { describe, expect, test } from "vitest";
import { Controller, Count, Dictionary, Entity, hashMigrationDiff, KlassByName, MigrationError, MonoSystem, Property, UniqueConstraint } from "interaqt";
import type { Database } from "@runtime";
import { PGLiteDB, PostgreSQLDB } from "@drivers";
import { approveGeneratedMigrationDiff } from "./helpers/migrationApproval.js";
import { createScriptedFaultDb, type ScriptedFaultRule } from "./helpers/faultInjection.js";

const RECORD = "BookkeepingDoc";

function model(version: 1 | 2) {
    const doc = new Entity({
        name: RECORD,
        properties: [
            new Property({ name: "title", type: "string" }, { uuid: "bookkeeping-doc-title" }),
            ...(version === 2 ? [new Property({ name: "note", type: "string", defaultValue: () => "n" }, { uuid: "bookkeeping-doc-note" })] : []),
        ],
        constraints: version === 2 ? [new UniqueConstraint({ name: "bookkeeping_title_unique", properties: ["title"] }, { uuid: "bookkeeping-doc-title-unique" })] : [],
    }, { uuid: "bookkeeping-doc" });
    const dict = version === 2 ? [new Dictionary({
        name: "bookkeepingDocCount",
        type: "number",
        collection: false,
        computation: new Count({ record: doc }, { uuid: "bookkeeping-doc-count" }),
    }, { uuid: "bookkeeping-doc-count-dict" })] : [];
    return { entities: [doc], dict };
}

async function installV1(open: () => Database = () => new PGLiteDB() as unknown as Database) {
    const db = createScriptedFaultDb(open());
    const system = new MonoSystem(db);
    system.conceptClass = KlassByName;
    const { entities } = model(1);
    await new Controller({ system, entities, relations: [] }).setup(true);
    await system.storage.create(RECORD, { title: "a" });
    await system.storage.create(RECORD, { title: "b" });
    return db;
}

function v2Controller(db: Database) {
    const system = new MonoSystem(db);
    system.conceptClass = KlassByName;
    const { entities, dict } = model(2);
    return { system, controller: new Controller({ system, entities, relations: [], dict }) };
}

async function bookkeeping(db: Database) {
    const locks = await db.query<{ migrationId: string }>(`SELECT "migrationId" FROM "__interaqt_migration_lock"`, []);
    const runs = await db.query<{ id: string, status: string, phase: string }>(`SELECT "id", "status", "phase" FROM "__interaqt_migration_log" ORDER BY "createdAt", "id"`, []);
    return { locks: locks.map(item => item.migrationId), runs };
}

function errorText(error: unknown): string {
    const parts: string[] = [];
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const item = current as { message?: unknown, cause?: unknown, causedBy?: unknown, details?: { cause?: unknown } };
        parts.push(String(item.message ?? current));
        current = item.cause ?? item.causedBy ?? item.details?.cause;
    }
    return parts.join(" <- ");
}

/** One migrate attempt under the given fault rules; returns the error, if any. */
async function attempt(db: ReturnType<typeof createScriptedFaultDb>, rules: ScriptedFaultRule[]) {
    const { system, controller } = v2Controller(db);
    const approvedDiff = await approveGeneratedMigrationDiff(controller);
    db.faults.start(rules);
    try {
        await controller.migrate({ approvedDiff });
        return { error: undefined, system };
    } catch (error) {
        return { error, system };
    } finally {
        db.faults.stop();
    }
}

async function migratedV2Problems(system: MonoSystem) {
    const rows = await system.storage.find(RECORD, undefined, undefined, ["title", "note"]);
    const notes = rows.map(item => item.note).join(",");
    const count = await system.storage.dict.get("bookkeepingDocCount");
    return notes === "n,n" && count === 2 ? [] : [`migrated data differs: notes=${notes} count=${String(count)}`];
}

/**
 * Calls to fail, by position (1-based). The default pool fails every write to the migration
 * bookkeeping tables (lock, log, manifest, operation log) and the first occurrence of every
 * other statement shape; FUZZ_BOOKKEEPING_FULL=1 (nightly) fails every call.
 */
function sweepCalls(statements: string[]) {
    if (process.env.FUZZ_BOOKKEEPING_FULL === "1") return statements.map((_, index) => index + 1);
    const seenShapes = new Set<string>();
    const calls: number[] = [];
    statements.forEach((sql, index) => {
        const text = sql.trim().replace(/\s+/g, " ");
        const bookkeepingWrite = /^(INSERT|UPDATE|DELETE)\b/i.test(text) && /"__interaqt_migration_/.test(text);
        const shape = text.replace(/'[^']*'/g, "?").replace(/\$\d+/g, "?").replace(/\d+/g, "0").slice(0, 60);
        if (bookkeepingWrite || !seenShapes.has(shape)) calls.push(index + 1);
        seenShapes.add(shape);
    });
    return calls;
}

describe("migration bookkeeping releases the lock on every in-process failure", () => {
    test("a single failure at any database call of migrate leaves a retryable database", async () => {
        const baseline = await installV1();
        expect((await attempt(baseline, [])).error).toBeUndefined();
        const total = baseline.faults.calls;
        expect(total).toBeGreaterThan(20);
        const calls = sweepCalls(baseline.faults.statements);
        if (process.env.FUZZ_VERBOSE) console.log(`[bookkeeping sweep] ${calls.length} of ${total} database calls per migration`);
        await baseline.close();

        // Every problem is collected so that a failing run lists all affected call sites.
        const problems: string[] = [];
        for (const call of calls) {
            const db = await installV1();
            const { error } = await attempt(db, [{ atCall: call }]);
            const site = `#${call} ${db.faults.failures[0]?.trim().replace(/\s+/g, " ").slice(0, 70) ?? "(no statement)"}`;
            // The caller sees the original failure, not a bookkeeping error that replaced it.
            if (error !== undefined && !errorText(error).includes("[fault-injection]")) problems.push(`${site}: error lost the cause: ${errorText(error)}`);
            const afterFailure = await bookkeeping(db);
            if (afterFailure.locks.length) problems.push(`${site}: lock still held after the failed call`);
            const retry = await attempt(db, []);
            if (retry.error !== undefined) {
                problems.push(`${site}: retry failed: ${errorText(retry.error).slice(0, 120)}`);
            } else {
                const afterRetry = await bookkeeping(db);
                if (afterRetry.locks.length) problems.push(`${site}: lock held after the retry`);
                if (afterRetry.runs.at(-1)?.status !== "succeeded") problems.push(`${site}: last run is ${afterRetry.runs.at(-1)?.status}`);
                problems.push(...(await migratedV2Problems(retry.system)).map(problem => `${site}: ${problem}`));
            }
            await db.close();
        }
        expect(problems).toEqual([]);
    }, 600000);
});

const LOG_INSERT = /INSERT INTO "__interaqt_migration_log"/;
const STATUS_UPDATE = /UPDATE "__interaqt_migration_log" SET "status"/;
const MANIFEST_WRITE = /INSERT INTO "__interaqt_migration_manifest"/;
const LOCK_RELEASE = /DELETE FROM "__interaqt_migration_lock" WHERE "key" = 'current' AND/;

async function manifestHash(db: Database) {
    const rows = await db.query<{ value: string }>(`SELECT "value" FROM "__interaqt_migration_manifest" WHERE "key" = 'current'`, []);
    return JSON.parse(rows[0].value).modelHash as string;
}

function defineFailurePathCells(label: string, databaseFor: (cell: string) => () => Database) {
describe(`${label}: migration bookkeeping failure paths`, () => {
    test("a failure after the lock is acquired but before the run is logged releases the lock", async () => {
        const db = await installV1(databaseFor("log_insert"));
        const { error } = await attempt(db, [{ sql: LOG_INSERT }]);
        expect(errorText(error)).toContain("[fault-injection]");
        expect(await bookkeeping(db)).toEqual({ locks: [], runs: [] });
        const retry = await attempt(db, []);
        expect(retry.error).toBeUndefined();
        expect(await migratedV2Problems(retry.system)).toEqual([]);
        await db.close();
    });

    test("success is recorded in the committing transaction; a failure there rolls the migration back and releases the lock", async () => {
        const db = await installV1(databaseFor("complete"));
        const v1Hash = await manifestHash(db);
        const { error } = await attempt(db, [{ sql: STATUS_UPDATE }]);
        expect(errorText(error)).toContain("[fault-injection]");
        // The completion write failed inside the transaction, so the manifest was not committed.
        expect(await manifestHash(db)).toBe(v1Hash);
        const afterFailure = await bookkeeping(db);
        expect(afterFailure.locks).toEqual([]);
        expect(afterFailure.runs.map(run => run.status)).toEqual(["failed"]);

        const retry = await attempt(db, []);
        expect(retry.error).toBeUndefined();
        const afterRetry = await bookkeeping(db);
        expect(afterRetry.locks).toEqual([]);
        // A regenerated approval has a new hash, so the retry is a new run; the failed run stays failed.
        expect(afterRetry.runs.map(run => run.status)).toEqual(["failed", "succeeded"]);
        expect(await manifestHash(db)).not.toBe(v1Hash);
        await db.close();
    });

    test("when recording the failure also fails, the original error is kept and the lock is still released", async () => {
        const db = await installV1(databaseFor("record_failure"));
        const { error } = await attempt(db, [{ sql: MANIFEST_WRITE }, { sql: STATUS_UPDATE }]);
        expect(db.faults.failures).toHaveLength(2);
        expect((error as Error).message).toMatch(/^\[fault-injection\] simulated failure at db call #\d+ \(update\): INSERT INTO "__interaqt_migration_manifest"/);
        expect((error as Error).message).toMatch(/Recording this failed migration also failed: \[fault-injection\]/);
        expect((await bookkeeping(db)).locks).toEqual([]);
        expect((await attempt(db, [])).error).toBeUndefined();
        await db.close();
    });

    test("when even the lock release fails, the error names the documented recovery; forceReleaseMigrationLock then lets the retry run", async () => {
        const db = await installV1(databaseFor("release"));
        const { error } = await attempt(db, [{ sql: MANIFEST_WRITE }, { sql: STATUS_UPDATE }, { sql: LOCK_RELEASE }]);
        expect(db.faults.failures).toHaveLength(3);
        const message = (error as Error).message;
        expect(message).toMatch(/^\[fault-injection\] .*INSERT INTO "__interaqt_migration_manifest"/);
        expect(message).toMatch(/Could not release the migration lock held by \S+/);
        expect(message).toMatch(/forceReleaseMigrationLock\(\)/);
        const held = await bookkeeping(db);
        expect(held.locks).toHaveLength(1);

        const blocked = await attempt(db, []);
        expect(errorText(blocked.error)).toMatch(/Migration is already running/);
        await v2Controller(db).controller.forceReleaseMigrationLock();
        expect((await attempt(db, [])).error).toBeUndefined();
        expect((await bookkeeping(db)).locks).toEqual([]);
        await db.close();
    });

    test("a resumed run whose manifest was already committed is completed without being recorded as failed", async () => {
        const db = await installV1(databaseFor("resume_committed"));
        expect((await attempt(db, [])).error).toBeUndefined();
        // The state an older framework version could leave: manifest committed, run still "pending"
        // at phase manifest-written (it recorded success after the commit, in a separate statement).
        const { controller } = v2Controller(db);
        const approvedDiff = await approveGeneratedMigrationDiff(controller);
        const now = new Date().toISOString();
        await db.update(
            `INSERT INTO "__interaqt_migration_log" ("id", "modelHash", "approvedDiffHash", "approvedDiffSummary", "decisionCount", "reviewedAt", "phase", "status", "createdAt", "updatedAt") VALUES ($1, $2, $3, NULL, 0, $4, 'manifest-written', 'pending', $5, $6)`,
            ["legacy-committed-run", approvedDiff.toModelHash, hashMigrationDiff(approvedDiff), now, now, now],
        );

        db.faults.start([{ sql: STATUS_UPDATE }]);
        const error = await controller.migrate({ approvedDiff }).then(() => undefined, caught => caught);
        db.faults.stop();
        expect(error).toBeInstanceOf(MigrationError);
        expect((error as Error).message).toMatch(/The migration is committed .* but recording its completion failed/);
        const afterFailure = await bookkeeping(db);
        expect(afterFailure.locks).toEqual([]);
        expect(afterFailure.runs.find(run => run.id === "legacy-committed-run")?.status).toBe("pending");

        const { controller: retryController } = v2Controller(db);
        await retryController.migrate({ approvedDiff });
        expect((await bookkeeping(db)).runs.find(run => run.id === "legacy-committed-run")?.status).toBe("succeeded");
        await db.close();
    });
});
}

defineFailurePathCells("PGLite", () => () => new PGLiteDB() as unknown as Database);

// Real PostgreSQL: the lock row is deleted inside the SERIALIZABLE migration transaction and
// must come back on rollback; PGLite shares the SQL but not the connection model.
const pgDatabase = process.env.INTERAQT_POSTGRES_DATABASE;
if (pgDatabase) {
    const dbOptions = {
        host: process.env.PGHOST,
        port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
        user: process.env.PGUSER,
        password: process.env.PGPASSWORD,
    };
    defineFailurePathCells("PostgreSQL", cell => () => new PostgreSQLDB(`${pgDatabase}_bookkeeping_${cell}`, dbOptions) as unknown as Database);
}
