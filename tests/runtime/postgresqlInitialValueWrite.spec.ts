/**
 * 创建记录时 property computation 初始值的写入（真 PostgreSQL）。
 *
 * 声明 initialValueIndependent 的初始值按记录合并为一次写入，其余仍逐个写入（见
 * Scheduler.buildPropertyInitialValueListener）。这里在真实事务与并发下验证：
 *  - 并发 create 下各记录的初始值（含外部序号、computed 派生值、读记录的 Custom 初始值）正确；
 *  - 初始化中途失败（合并组内、或合并组写入之后）整个 create 回滚，序号不留空洞；
 *  - 事件的数量、内容、顺序与逐个写入时一致；
 *  - create 返回后立即读取能看到全部初始值。
 */
import { describe, expect, test } from 'vitest';
import { BoolExp, Controller, Count, Custom, Entity, KlassByName, MatchExp, MonoSystem, Property, Relation, ScopedSequence, StateMachine, StateNode } from 'interaqt';
import type { RecordMutationEvent } from 'interaqt';
import { PostgreSQLDB } from '@drivers';

const describeIfPostgres = process.env.INTERAQT_POSTGRES_DATABASE ? describe : describe.skip;
// 独占库名：postgres spec 并行执行且 setup(true) 会 DROP DATABASE WITH (FORCE)。
const database = process.env.INTERAQT_POSTGRES_DATABASE ? `${process.env.INTERAQT_POSTGRES_DATABASE}_initialvalue` : '';
const dbOptions = {
    host: process.env.PGHOST,
    port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
};

function createModel() {
    const created = StateNode.create({ name: 'new' })
    const normal = StateNode.create({ name: 'normal' })
    const Order = Entity.create({
        name: 'IVPgOrder',
        properties: [
            Property.create({ name: 'title', type: 'string' }),
            Property.create({ name: 'region', type: 'string' }),
            Property.create({ name: 'zone', type: 'string' }),
            Property.create({
                name: 'serial',
                type: 'number',
                computation: ScopedSequence.create({
                    name: 'IVPgOrderSerial',
                    scope: [{ name: 'region', type: 'string', path: 'region' }],
                }),
            }),
            Property.create({ name: 'stage', type: 'string', computation: StateMachine.create({ states: [created], transfers: [], initialState: created }) }),
            // 与 serial、stage 同在合并组内：创建载荷缺 zone 时求值失败，此时 serial 已分配。
            Property.create({
                name: 'zoneSerial',
                type: 'number',
                computation: ScopedSequence.create({
                    name: 'IVPgOrderZoneSerial',
                    scope: [{ name: 'zone', type: 'string', path: 'zone' }],
                }),
            }),
            Property.create({ name: 'stageLabel', type: 'string', computed: (record: { stage?: string }) => `stage:${record.stage ?? 'none'}` }),
            Property.create({
                name: 'reference',
                type: 'string',
                computation: Custom.create({
                    name: 'IVPgOrderReference',
                    getInitialValue: (record: { title: string, region: string, serial?: number, stageLabel?: string }) => {
                        if (record.title === 'fail-reference') throw new Error('reference initial value failed')
                        return `${record.region}-${record.serial}-${record.stageLabel}`
                    },
                }),
            }),
            Property.create({ name: 'priority', type: 'string', computation: StateMachine.create({ states: [normal], transfers: [], initialState: normal }) }),
        ],
    })
    const Line = Entity.create({ name: 'IVPgOrderLine', properties: [Property.create({ name: 'sku', type: 'string' })] })
    const OrderLines = Relation.create({ source: Order, sourceProperty: 'lines', target: Line, targetProperty: 'order', type: '1:n' })
    Order.properties.push(Property.create({ name: 'lineCount', type: 'number', computation: Count.create({ property: 'lines' }) }))
    const NormalOrder = Entity.create({
        name: 'IVPgNormalOrder',
        baseEntity: Order,
        matchExpression: MatchExp.atom({ key: 'priority', value: ['=', 'normal'] }),
    })
    return { entities: [Order, Line, NormalOrder], relations: [OrderLines] }
}

async function setup() {
    const { entities, relations } = createModel()
    const system = new MonoSystem(new PostgreSQLDB(database, dbOptions))
    system.conceptClass = KlassByName
    const controller = new Controller({ system, entities, relations, eventSources: [] })
    await controller.setup(true)
    return { system }
}

const expectedValues = (title: string, region: string, serial: number) => ({
    title,
    region,
    serial,
    stage: 'new',
    stageLabel: 'stage:new',
    reference: `${region}-${serial}-stage:new`,
    priority: 'normal',
    lineCount: 0,
})

const failureMessages = (error: unknown): string => {
    const messages: string[] = []
    for (let current = error as (Error & { cause?: unknown, causedBy?: unknown }) | undefined; current; current = (current.cause ?? current.causedBy) as typeof current) messages.push(current.message)
    return messages.join('\n')
}

describeIfPostgres('property initial values on create (PostgreSQL)', () => {
    test('concurrent creates: every record carries all initial values right after create', async () => {
        const { system } = await setup()
        try {
            const inputs = Array.from({ length: 20 }, (_, index) => ({ title: `order-${index}`, region: index % 2 ? 'east' : 'west', zone: 'a' }))
            const results = await Promise.all(inputs.map(async input => {
                const created = await system.storage.create('IVPgOrder', input)
                const stored = await system.storage.findOne('IVPgOrder', MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
                return { input, stored }
            }))
            for (const region of ['east', 'west']) {
                const serials = results.filter(result => result.input.region === region).map(result => result.stored.serial).sort((a, b) => a - b)
                expect(serials).toEqual(Array.from({ length: 10 }, (_, index) => index + 1))
            }
            for (const { input, stored } of results) {
                expect(stored).toMatchObject(expectedValues(input.title, input.region, stored.serial))
            }
            const members = await system.storage.find('IVPgNormalOrder', undefined, undefined, ['id'])
            expect(members).toHaveLength(20)
        } finally {
            await system.destroy()
        }
    })

    test('a failure while computing the merged initial values rolls back the whole create', async () => {
        const { system } = await setup()
        try {
            await system.storage.create('IVPgOrder', { title: 'first', region: 'north', zone: 'a' })
            const failure = await system.storage.create('IVPgOrder', { title: 'failed', region: 'north', zone: undefined }).then(() => undefined, error => error)
            expect(failure).toBeInstanceOf(Error)
            expect(failureMessages(failure)).toContain('zone')

            const failed = await system.storage.find('IVPgOrder', MatchExp.atom({ key: 'title', value: ['=', 'failed'] }), undefined, ['id'])
            expect(failed).toEqual([])
            const next = await system.storage.create('IVPgOrder', { title: 'next', region: 'north', zone: 'a' })
            const stored = await system.storage.findOne('IVPgOrder', MatchExp.atom({ key: 'id', value: ['=', next.id] }), undefined, ['*'])
            // 失败 create 已分配的序号随事务回滚
            expect(stored).toMatchObject(expectedValues('next', 'north', 2))
            const members = await system.storage.find('IVPgNormalOrder', undefined, undefined, ['title'])
            expect(members.map(member => member.title).sort()).toEqual(['first', 'next'])
        } finally {
            await system.destroy()
        }
    })

    test('a failure after the merged initial values were written rolls back the whole create', async () => {
        const { system } = await setup()
        try {
            await system.storage.create('IVPgOrder', { title: 'first', region: 'south', zone: 'a' })
            await expect(system.storage.create('IVPgOrder', { title: 'fail-reference', region: 'south', zone: 'a' })).rejects.toThrow()

            const failed = await system.storage.find('IVPgOrder', MatchExp.atom({ key: 'title', value: ['=', 'fail-reference'] }), undefined, ['id'])
            expect(failed).toEqual([])
            const next = await system.storage.create('IVPgOrder', { title: 'next', region: 'south', zone: 'a' })
            const stored = await system.storage.findOne('IVPgOrder', MatchExp.atom({ key: 'id', value: ['=', next.id] }), undefined, ['*'])
            expect(stored).toMatchObject(expectedValues('next', 'south', 2))
        } finally {
            await system.destroy()
        }
    })

    test('events emitted for one create keep their count, content and order', async () => {
        const { system } = await setup()
        try {
            const observed: Array<{ type: string, recordName: string, record: Record<string, unknown> }> = []
            system.storage.listen(async (mutationEvents) => {
                for (const event of mutationEvents) {
                    observed.push({ type: event.type, recordName: event.recordName, record: { ...event.record } })
                }
            })
            const events: RecordMutationEvent[] = []
            const created = await system.storage.create('IVPgOrder', { title: 'evented', region: 'west', zone: 'a' }, events)

            // priority 被 filtered entity 谓词引用，单独写入；它写入时其余初始值都已写入。
            expect(observed.map(event => [event.type, event.recordName])).toEqual([
                ['create', 'IVPgNormalOrder'],
                ['create', 'IVPgOrder'],
            ])
            const { lineCount: _lineCount, ...membershipValues } = expectedValues('evented', 'west', 1)
            expect(observed[0].record).toMatchObject({ id: created.id, ...membershipValues })
            expect(observed[1].record).toMatchObject({ id: created.id, ...expectedValues('evented', 'west', 1) })
            expect(events.map(event => [event.type, event.recordName])).toEqual([['create', 'IVPgOrder']])
            expect(events[0].record).toMatchObject(expectedValues('evented', 'west', 1))
        } finally {
            await system.destroy()
        }
    })
})
