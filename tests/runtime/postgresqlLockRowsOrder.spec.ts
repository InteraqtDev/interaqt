/**
 * atomic.lockRows and the related-row locks of atomic.lockRecord are taken in id order whatever plan PostgreSQL picks.
 *
 * `SELECT ... WHERE id IN (...) FOR UPDATE` locks rows in the order its scan returns them: physical order for a
 * sequential scan, id order for an index scan. The order of the IN list does not matter. Two transactions locking
 * overlapping rows through different plans therefore took them in opposite orders and deadlocked.
 */
import { describe, expect, test } from 'vitest';
import { Controller, Entity, KlassByName, MatchExp, MonoSystem, Property, Relation } from 'interaqt';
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

/** Settings to turn off so that PostgreSQL has only one way left to scan the table. */
const PLANS = {
    seq: ['enable_indexscan', 'enable_indexonlyscan', 'enable_bitmapscan'],
    index: ['enable_seqscan', 'enable_bitmapscan'],
};

type System = { db: PostgreSQLDB, system: MonoSystem };

async function open(install: boolean, plan?: keyof typeof PLANS): Promise<System> {
    const Row = Entity.create({ name: 'OrderedRow', properties: [Property.create({ name: 'label', type: 'string' })] });
    const List = Entity.create({ name: 'OrderedList', properties: [Property.create({ name: 'label', type: 'string' })] });
    const ListRows = Relation.create({ source: List, sourceProperty: 'rows', target: Row, targetProperty: 'lists', type: 'n:n' });
    const db = new PostgreSQLDB(database, dbOptions);
    const system = new MonoSystem(db);
    system.conceptClass = KlassByName;
    await new Controller({ system, entities: [Row, List], relations: [ListRows] }).setup(install);
    for (const setting of plan ? PLANS[plan] : []) await db.query(`SET ${setting} = off`, [], 'plan');
    return { db, system };
}

describeIfPostgres('row-lock order (PostgreSQL)', () => {
    test('a sequential scan and an index scan take 2, 73 and 200 rows in id order, and do not deadlock', async () => {
        const setup = await open(true);
        const { storage } = setup.system;
        const created: string[] = [];
        for (let index = 0; index < 250; index++) created.push(String((await storage.create('OrderedRow', { label: `r${index}` })).id));
        const { tableName, idField } = (storage as any).resolveRecordTable('OrderedRow') as { tableName: string, idField: string };
        const observer = new Client({ ...dbOptions, database });
        await observer.connect();
        const seq = await open(false, 'seq');
        const index = await open(false, 'index');
        try {
            // Rewrite rows out of creation order so the table's physical order no longer follows the id order.
            for (const id of [...created].reverse().filter((_, position) => position % 2 === 0)) {
                await storage.update('OrderedRow', MatchExp.atom({ key: 'id', value: ['=', id] }), { label: `moved-${id}` });
            }
            await observer.query(`ANALYZE "${tableName}"`);
            const column = async (sql: string) => (await observer.query(sql)).rows.map(row => String(row.id));
            const inIdOrder = await column(`SELECT "${idField}" AS id FROM "${tableName}" ORDER BY "${idField}"`);
            const inTableOrder = await column(`SELECT "${idField}" AS id FROM "${tableName}" ORDER BY ctid`);
            expect(inTableOrder).not.toEqual(inIdOrder);

            for (const count of [2, 73, 200]) {
                const step = Math.floor(inIdOrder.length / count);
                const ids = inIdOrder.filter((_, position) => position % step === 0).slice(0, count);
                const list = await storage.create('OrderedList', { label: `list-${count}`, rows: ids.map(id => ({ id })) });
                const lockers = {
                    lockRows: async ({ system }: System) => system.storage.atomic.lockRows('OrderedRow', MatchExp.atom({ key: 'id', value: ['in', ids] }), ['id']),
                    lockRecord: async ({ system }: System) => (await system.storage.atomic.lockRecord('OrderedList', list.id, ['id', ['rows', { attributeQuery: ['id'] }]]) as { rows: unknown[] }).rows,
                };
                const lock = (method: keyof typeof lockers, entry: System) => entry.system.storage.runInTransaction({ name: `${method}-${count}` }, async () => {
                    expect(await lockers[method](entry)).toHaveLength(count);
                });

                // Park the locking transaction on a row in the middle of the list, then see which rows it already holds.
                const gate = ids[Math.floor(ids.length / 2)];
                for (const method of ['lockRows', 'lockRecord'] as const) {
                    for (const [plan, entry] of [['seq', seq], ['index', index]] as const) {
                        await observer.query('BEGIN');
                        await observer.query(`SELECT 1 FROM "${tableName}" WHERE "${idField}" = $1 FOR UPDATE`, [gate]);
                        let settled = false;
                        const locking = lock(method, entry).finally(() => { settled = true; });
                        locking.catch(() => {});
                        while (!settled && !(await observer.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND a.datname = current_database()`)).rows.length) {
                            await new Promise(resolve => setTimeout(resolve, 20));
                        }
                        const probe = new Client({ ...dbOptions, database });
                        await probe.connect();
                        await probe.query('BEGIN');
                        const free = new Set((await probe.query(`SELECT "${idField}" AS id FROM "${tableName}" FOR UPDATE SKIP LOCKED`)).rows.map(row => String(row.id)));
                        await probe.query('ROLLBACK');
                        await probe.end();
                        await observer.query('ROLLBACK');
                        await locking;
                        expect(ids.filter(id => !free.has(id) && id !== gate), `${method} ${count} rows, ${plan} scan`).toEqual(ids.slice(0, ids.indexOf(gate)));
                    }
                    for (let round = 0; round < 20; round++) await Promise.all([lock(method, seq), lock(method, index)]);
                }
            }
        } finally {
            await observer.end();
            await Promise.all([setup, seq, index].map(entry => entry.system.destroy?.()));
        }
    }, 120_000);
});
