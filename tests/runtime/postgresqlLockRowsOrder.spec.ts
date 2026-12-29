/**
 * atomic.lockRows takes its row locks in id order whatever plan PostgreSQL picks.
 *
 * `SELECT ... WHERE id IN (...) FOR UPDATE` locks rows in the order its scan returns them: physical order for a
 * sequential scan, id order for an index scan. The order of the IN list does not matter. Two transactions locking
 * overlapping rows through different plans therefore took them in opposite orders and deadlocked.
 */
import { describe, expect, test } from 'vitest';
import { Controller, Entity, KlassByName, MatchExp, MonoSystem, Property } from 'interaqt';
import { PostgreSQLDB } from '@drivers';
import pg from 'pg';
const { Client } = pg;

const describeIfPostgres = process.env.INTERAQT_POSTGRES_DATABASE ? describe : describe.skip;
// 独占库名：postgres spec 并行执行且 setup(true) 会 DROP DATABASE WITH (FORCE)。
const database = process.env.INTERAQT_POSTGRES_DATABASE ? `${process.env.INTERAQT_POSTGRES_DATABASE}_lockrows_order` : '';
const dbOptions = {
    host: process.env.PGHOST,
    port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
};

const SCAN_SETTINGS = {
    seq: ['enable_indexscan', 'enable_indexonlyscan', 'enable_bitmapscan'],
    index: ['enable_seqscan', 'enable_bitmapscan'],
};

type System = { db: PostgreSQLDB, system: MonoSystem };

async function open(install: boolean): Promise<System> {
    const Row = Entity.create({ name: 'OrderedRow', properties: [Property.create({ name: 'label', type: 'string' })] });
    const db = new PostgreSQLDB(database, dbOptions);
    const system = new MonoSystem(db);
    system.conceptClass = KlassByName;
    await new Controller({ system, entities: [Row], relations: [] }).setup(install);
    return { db, system };
}

describeIfPostgres('lockRows row-lock order (PostgreSQL)', () => {
    test('a sequential scan and an index scan take 2, 73 and 200 rows in id order, and do not deadlock', async () => {
        const seq = await open(true);
        const created: string[] = [];
        for (let index = 0; index < 250; index++) created.push(String((await seq.system.storage.create('OrderedRow', { label: `r${index}` })).id));
        const { tableName, idField } = (seq.system.storage as any).resolveRecordTable('OrderedRow') as { tableName: string, idField: string };
        const observer = new Client({ ...dbOptions, database });
        await observer.connect();
        const index = await open(false);
        try {
            // Rewrite rows out of creation order so the table's physical order no longer follows the id order.
            for (const id of [...created].reverse().filter((_, position) => position % 2 === 0)) {
                await seq.system.storage.update('OrderedRow', MatchExp.atom({ key: 'id', value: ['=', id] }), { label: `moved-${id}` });
            }
            await observer.query(`ANALYZE "${tableName}"`);
            const column = async (sql: string, params: unknown[] = []) => (await observer.query(sql, params)).rows.map(row => String(row.id));
            const inIdOrder = await column(`SELECT "${idField}" AS id FROM "${tableName}" ORDER BY "${idField}"`);
            const inTableOrder = await column(`SELECT "${idField}" AS id FROM "${tableName}" ORDER BY ctid`);
            expect(inTableOrder).not.toEqual(inIdOrder);

            for (const [entry, settings] of [[seq, ['enable_indexscan', 'enable_indexonlyscan', 'enable_bitmapscan']], [index, ['enable_seqscan', 'enable_bitmapscan']]] as const) {
                for (const setting of settings) await entry.db.query(`SET ${setting} = off`, [], 'plan');
            }
            const lock = (entry: System, ids: string[], label: string) => entry.system.storage.runInTransaction({ name: label }, async () => {
                const rows = await entry.system.storage.atomic.lockRows('OrderedRow', MatchExp.atom({ key: 'id', value: ['in', ids] }), ['id']);
                expect(rows).toHaveLength(ids.length);
            });

            for (const count of [2, 73, 200]) {
                // Every other id, plus a gate row in the middle of the list.
                const step = Math.floor(inIdOrder.length / count);
                const ids = inIdOrder.filter((_, position) => position % step === 0).slice(0, count);
                const gate = ids[Math.floor(ids.length / 2)];
                for (const entry of [seq, index]) {
                    await observer.query('BEGIN');
                    await observer.query(`SELECT 1 FROM "${tableName}" WHERE "${idField}" = $1 FOR UPDATE`, [gate]);
                    const locker = await open(false);
                    for (const setting of entry === seq ? ['enable_indexscan', 'enable_indexonlyscan', 'enable_bitmapscan'] : ['enable_seqscan', 'enable_bitmapscan']) {
                        await locker.db.query(`SET ${setting} = off`, [], 'plan');
                    }
                    const locking = lock(locker, ids, `prefix-${count}`);
                    for (;;) {
                        const waiting = await observer.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND a.datname = current_database()`);
                        if (waiting.rows.length) break;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    // What the parked transaction already holds: the listed rows another transaction cannot lock.
                    const probe = new Client({ ...dbOptions, database });
                    await probe.connect();
                    await probe.query('BEGIN');
                    const free = new Set((await probe.query(`SELECT "${idField}" AS id FROM "${tableName}" FOR UPDATE SKIP LOCKED`)).rows.map(row => String(row.id)));
                    await probe.query('ROLLBACK');
                    await probe.end();
                    expect(ids.filter(id => !free.has(id) && id !== gate)).toEqual(ids.slice(0, ids.indexOf(gate)));
                    await observer.query('ROLLBACK');
                    await locking;
                    await locker.system.destroy?.();
                }
                for (let round = 0; round < 20; round++) await Promise.all([lock(seq, ids, 'seq'), lock(index, ids, 'index')]);
            }
        } finally {
            await observer.end();
            await Promise.all([seq, index].map(entry => entry.system.destroy?.()));
        }
    }, 120_000);
});
