import { describe, expect, test } from "vitest";
import { Controller, Custom, Entity, KlassByName, MatchExp, MonoSystem, Property, StateMachine, StateNode } from 'interaqt';
import type { RecordMutationEvent } from 'interaqt';
import { PGLiteDB, PostgreSQLDB, SQLiteDB } from '@drivers';
import { recordDatabaseStatements } from './helpers/perfProbe.js';

/**
 * 创建记录时 property computation 初始值的写入次数。
 *
 * 此前每个带初始值的属性各注册一个 create listener，INSERT 之后逐个「读一次 + UPDATE 一次」，
 * 单次 create 的语句数随属性数线性增长（N 个属性 = 1 + 2N 条）。
 * 现在声明 initialValueIndependent 的初始值按记录合并为一次写入；读宿主记录的初始值
 * （Custom.getInitialValue）和 filtered entity 谓词引用的属性仍逐个写入，并保持原顺序。
 */

// 设置 INTERAQT_POSTGRES_DATABASE 时同时在真 PostgreSQL 上计数（独占库名，见 postgresql*.spec）。
const postgresDatabase = process.env.INTERAQT_POSTGRES_DATABASE ? `${process.env.INTERAQT_POSTGRES_DATABASE}_initialvaluecount` : ''
const drivers: Array<[string, () => SQLiteDB | PGLiteDB | PostgreSQLDB]> = [
    ['SQLite', () => new SQLiteDB()],
    ['PGLite', () => new PGLiteDB()],
    ...(postgresDatabase ? [['PostgreSQL', () => new PostgreSQLDB(postgresDatabase, {
        host: process.env.PGHOST,
        port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
        user: process.env.PGUSER,
        password: process.env.PGPASSWORD,
    })] as [string, () => PostgreSQLDB]] : []),
]

function stateMachineProperty(name: string, stateName: string) {
    const state = StateNode.create({ name: stateName })
    return Property.create({ name, type: 'string', computation: StateMachine.create({ states: [state], transfers: [], initialState: state }) })
}

async function setupController(createDatabase: () => SQLiteDB | PGLiteDB | PostgreSQLDB, entities: ReturnType<typeof Entity.create>[]) {
    const db = createDatabase()
    const system = new MonoSystem(db)
    system.conceptClass = KlassByName
    const controller = new Controller({ system, entities, relations: [], eventSources: [] })
    await controller.setup(true)
    return { db, system, controller }
}

const initialValueUpdates = (statements: { name: string }[], recordName: string) =>
    statements.filter(statement => statement.name === `update record ${recordName} by id`).length

describe.each(drivers)('property initial values on create (%s)', (_driverName, createDatabase) => {
    test('statements per create do not grow with the number of independent initial values', async () => {
        const statementsByCount = new Map<number, number>()
        for (const count of [1, 10, 50]) {
            const recordName = `IVWrite${count}`
            const properties = [Property.create({ name: 'title', type: 'string' })]
            for (let i = 0; i < count; i++) properties.push(stateMachineProperty(`state${i}`, `s${i}`))
            const { db, system } = await setupController(createDatabase, [Entity.create({ name: recordName, properties })])

            const statements = recordDatabaseStatements(db)
            const created = await system.storage.create(recordName, { title: 't' })
            statementsByCount.set(count, statements.length)
            expect(initialValueUpdates(statements, recordName)).toBe(1)

            const stored = await system.storage.findOne(recordName, MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
            for (let i = 0; i < count; i++) expect(stored[`state${i}`]).toBe(`s${i}`)
            await system.destroy()
        }
        expect(statementsByCount.get(10)).toBe(statementsByCount.get(1))
        expect(statementsByCount.get(50)).toBe(statementsByCount.get(1))
    })

    test('an initial value that reads the record is written on its own and sees the preceding initial values', async () => {
        const seen: unknown[] = []
        const Ticket = Entity.create({
            name: 'IVReadTicket',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                Property.create({ name: 'stageLabel', type: 'string', computed: (record: { stage?: string }) => `stage:${record.stage ?? 'none'}` }),
                Property.create({
                    name: 'summary',
                    type: 'string',
                    computation: Custom.create({
                        name: 'IVReadSummary',
                        getInitialValue: (record: { title: string, stage?: string, stageLabel?: string }) => {
                            seen.push({ stage: record.stage, stageLabel: record.stageLabel })
                            return `${record.title}/${record.stage}/${record.stageLabel}`
                        },
                    }),
                }),
                stateMachineProperty('priority', 'normal'),
                stateMachineProperty('visibility', 'private'),
            ],
        })
        const { db, system } = await setupController(createDatabase, [Ticket])

        const statements = recordDatabaseStatements(db)
        const events: RecordMutationEvent[] = []
        const created = await system.storage.create('IVReadTicket', { title: 't' }, events)
        // [stage] → [summary]（读记录，单独写）→ [priority, visibility]
        expect(initialValueUpdates(statements, 'IVReadTicket')).toBe(3)
        expect(seen).toEqual([{ stage: 'draft', stageLabel: 'stage:draft' }])

        const expected = { title: 't', stage: 'draft', stageLabel: 'stage:draft', summary: 't/draft/stage:draft', priority: 'normal', visibility: 'private' }
        const stored = await system.storage.findOne('IVReadTicket', MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
        expect(stored).toMatchObject(expected)
        expect(events.map(event => [event.type, event.recordName])).toEqual([['create', 'IVReadTicket']])
        expect(events[0].record).toMatchObject(expected)
        await system.destroy()
    })

    test('a property referenced by a filtered entity keeps its own write and the membership event is unchanged', async () => {
        const Task = Entity.create({
            name: 'IVFilterTask',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('owner', 'nobody'),
                stateMachineProperty('status', 'open'),
                stateMachineProperty('priority', 'normal'),
            ],
        })
        const OpenTask = Entity.create({
            name: 'IVOpenTask',
            baseEntity: Task,
            matchExpression: MatchExp.atom({ key: 'status', value: ['=', 'open'] }),
        })
        const { db, system } = await setupController(createDatabase, [Task, OpenTask])

        const observed: Array<{ type: string, recordName: string, record: Record<string, unknown> }> = []
        system.storage.listen(async (mutationEvents) => {
            for (const event of mutationEvents) {
                observed.push({ type: event.type, recordName: event.recordName, record: { ...event.record } })
            }
        })
        const statements = recordDatabaseStatements(db)
        const events: RecordMutationEvent[] = []
        const created = await system.storage.create('IVFilterTask', { title: 't' }, events)
        // [owner] → [status]（filtered 谓词引用，单独写）→ [priority]
        expect(initialValueUpdates(statements, 'IVFilterTask')).toBe(3)

        // status 写入前 owner 已写入、priority 尚未写入：成员资格事件的内容与逐个写入时一致。
        expect(observed.map(event => [event.type, event.recordName])).toEqual([
            ['create', 'IVOpenTask'],
            ['create', 'IVFilterTask'],
        ])
        expect(observed[0].record).toMatchObject({ id: created.id, title: 't', owner: 'nobody', status: 'open' })
        expect(observed[0].record.priority ?? null).toBeNull()
        expect(observed[1].record).toMatchObject({ id: created.id, title: 't', owner: 'nobody', status: 'open', priority: 'normal' })
        expect(events.map(event => [event.type, event.recordName])).toEqual([['create', 'IVFilterTask']])

        const members = await system.storage.find('IVOpenTask', undefined, undefined, ['id'])
        expect(members.map(member => member.id)).toEqual([created.id])
        await system.destroy()
    })
})
