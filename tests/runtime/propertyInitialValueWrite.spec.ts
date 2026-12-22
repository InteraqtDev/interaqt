import { describe, expect, test } from "vitest";
import { Controller, Custom, Entity, HARD_DELETION_PROPERTY_NAME, KlassByName, MatchExp, MonoSystem, Property, Relation, ScopedSequence, StateMachine, StateNode } from 'interaqt';
import type { PropertyDataContext } from 'interaqt';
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function computedStateMachineProperty(name: string, computeValue: (this: any, lastValue: unknown) => unknown) {
    const state = StateNode.create({ name: 'initial', computeValue })
    return Property.create({ name, type: 'number', computation: StateMachine.create({ states: [state], transfers: [], initialState: state }) })
}

async function setupController(createDatabase: () => SQLiteDB | PGLiteDB | PostgreSQLDB, entities: ReturnType<typeof Entity.create>[], relations: ReturnType<typeof Relation.create>[] = []) {
    const db = createDatabase()
    const system = new MonoSystem(db)
    system.conceptClass = KlassByName
    const controller = new Controller({ system, entities, relations, eventSources: [] })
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
                Property.create({
                    name: 'summary',
                    type: 'string',
                    computation: Custom.create({
                        name: 'IVReadSummary',
                        getInitialValue: (record: { title: string, stage?: string }) => {
                            seen.push({ stage: record.stage })
                            return `${record.title}/${record.stage}`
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
        expect(seen).toEqual([{ stage: 'draft' }])

        const expected = { title: 't', stage: 'draft', summary: 't/draft', priority: 'normal', visibility: 'private' }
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

    test('a computed property referenced by a filtered entity keeps the initial values of its host on their own writes', async () => {
        const Task = Entity.create({
            name: 'IVComputedFilterTask',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                Property.create({ name: 'label', type: 'string', computed: (record: { stage?: string }) => `L:${record.stage ?? 'none'}` }),
                stateMachineProperty('priority', 'normal'),
            ],
        })
        const DraftTask = Entity.create({
            name: 'IVDraftTask',
            baseEntity: Task,
            matchExpression: MatchExp.atom({ key: 'label', value: ['=', 'L:draft'] }),
        })
        const { db, system } = await setupController(createDatabase, [Task, DraftTask])

        const observed: Array<{ type: string, recordName: string, record: Record<string, unknown> }> = []
        system.storage.listen(async (mutationEvents) => {
            for (const event of mutationEvents) {
                observed.push({ type: event.type, recordName: event.recordName, record: { ...event.record } })
            }
        })
        const statements = recordDatabaseStatements(db)
        const created = await system.storage.create('IVComputedFilterTask', { title: 't' })

        // 成员资格事件在 stage 写入后产生，此时 priority 尚未写入（与逐个写入一致）。
        expect(observed.map(event => [event.type, event.recordName])).toEqual([
            ['create', 'IVDraftTask'],
            ['create', 'IVComputedFilterTask'],
        ])
        expect(observed[0].record).toMatchObject({ id: created.id, stage: 'draft', label: 'L:draft' })
        expect(observed[0].record.priority ?? null).toBeNull()
        expect(observed[1].record).toMatchObject({ id: created.id, stage: 'draft', label: 'L:draft', priority: 'normal' })
        // stage 的写入改变谓词引用的 computed label：stage、priority 各自写入
        expect(initialValueUpdates(statements, 'IVComputedFilterTask')).toBe(2)
        await system.destroy()
    })

    test.each([['label', 'heading'], ['heading', 'label']])('a computed property that reads another computed property settles as with separate writes (%s before %s)', async (...order) => {
        const chain = {
            label: Property.create({ name: 'label', type: 'string', computed: (record: { stage?: string }) => `L:${record.stage ?? 'none'}` }),
            heading: Property.create({ name: 'heading', type: 'string', computed: (record: { title: string, label?: string }) => `${record.title}/${record.label ?? 'none'}` }),
        }
        const recordName = `IVComputedChain${order[0]}`
        const Ticket = Entity.create({
            name: recordName,
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                ...order.map(name => chain[name as keyof typeof chain]),
                stateMachineProperty('priority', 'normal'),
            ],
        })
        const { system } = await setupController(createDatabase, [Ticket])
        const events: RecordMutationEvent[] = []
        const created = await system.storage.create(recordName, { title: 't' }, events)
        const expected = { stage: 'draft', label: 'L:draft', heading: 't/L:draft', priority: 'normal' }
        const stored = await system.storage.findOne(recordName, MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
        expect(stored).toMatchObject(expected)
        expect(events[0].record).toMatchObject(expected)
        await system.destroy()
    })

    test('a ScopedSequence whose scope reads another initial value is written after it', async () => {
        const Item = Entity.create({
            name: 'IVScopedItem',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                Property.create({
                    name: 'serial',
                    type: 'number',
                    computation: ScopedSequence.create({
                        name: 'IVScopedItemSerial',
                        scope: [{ name: 'stage', type: 'string', path: 'stage' }],
                    }),
                }),
            ],
        })
        const { db, system } = await setupController(createDatabase, [Item])

        const statements = recordDatabaseStatements(db)
        const first = await system.storage.create('IVScopedItem', { title: 'a' })
        const second = await system.storage.create('IVScopedItem', { title: 'b' })
        expect(initialValueUpdates(statements, 'IVScopedItem')).toBe(4)
        const stored = await system.storage.find('IVScopedItem', MatchExp.atom({ key: 'id', value: ['in', [first.id, second.id]] }), undefined, ['id', 'stage', 'serial'])
        expect(stored.map(item => [item.stage, item.serial]).sort()).toEqual([['draft', 1], ['draft', 2]])
        await system.destroy()
    })

    test('a StateMachine whose initial computeValue reads storage sees the values already written for other records of the same create', async () => {
        const Child = Entity.create({
            name: 'IVPositionChild',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                computedStateMachineProperty('position', async function (this: Controller) {
                    const rows = await this.system.storage.find('IVPositionChild', undefined, undefined, ['id', 'position'])
                    return Math.max(0, ...rows.map(row => row.position ?? 0)) + 1
                }),
            ],
        })
        const Parent = Entity.create({ name: 'IVPositionParent', properties: [Property.create({ name: 'title', type: 'string' })] })
        const Children = Relation.create({ source: Parent, sourceProperty: 'children', target: Child, targetProperty: 'parent', type: '1:n' })
        const { system } = await setupController(createDatabase, [Parent, Child], [Children])

        await system.storage.create('IVPositionParent', { title: 'p', children: [{ title: 'a' }, { title: 'b' }, { title: 'c' }] })
        const rows = await system.storage.find('IVPositionChild', undefined, undefined, ['position'])
        expect(rows.map(row => row.position).sort()).toEqual([1, 2, 3])
        await system.destroy()
    })

    test('a StateMachine whose initial computeValue reads storage sees the preceding initial values of its own record', async () => {
        const Ticket = Entity.create({
            name: 'IVSiblingTicket',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                computedStateMachineProperty('draftCount', async function (this: Controller) {
                    return (await this.system.storage.find('IVSiblingTicket', MatchExp.atom({ key: 'stage', value: ['=', 'draft'] }), undefined, ['id'])).length
                }),
            ],
        })
        const { system } = await setupController(createDatabase, [Ticket])
        const created = await system.storage.create('IVSiblingTicket', { title: 't' })
        const stored = await system.storage.findOne('IVSiblingTicket', MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
        expect(stored).toMatchObject({ stage: 'draft', draftCount: 1 })
        await system.destroy()
    })

    test('initial computeValue functions that do not access the database share one write', async () => {
        const Ticket = Entity.create({
            name: 'IVPureTicket',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                computedStateMachineProperty('a', async lastValue => lastValue ?? 1),
                computedStateMachineProperty('b', () => 2),
                computedStateMachineProperty('c', async lastValue => lastValue ?? 3),
            ],
        })
        const { db, system } = await setupController(createDatabase, [Ticket])
        const statements = recordDatabaseStatements(db)
        const created = await system.storage.create('IVPureTicket', { title: 't', c: 30 })
        expect(initialValueUpdates(statements, 'IVPureTicket')).toBe(1)
        const stored = await system.storage.findOne('IVPureTicket', MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
        expect(stored).toMatchObject({ a: 1, b: 2, c: 30 })
        await system.destroy()
    })

    test('a database access during evaluation writes the preceding values once, before every parallel or raw read', async () => {
        const seen: unknown[] = []
        const Ticket = Entity.create({
            name: 'IVParallelTicket',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                stateMachineProperty('visibility', 'private'),
                computedStateMachineProperty('siblings', async function () {
                    const byStage = () => this.system.storage.find('IVParallelTicket', MatchExp.atom({ key: 'stage', value: ['=', 'draft'] }), undefined, ['id', 'visibility'])
                    const [first, second] = await Promise.all([byStage(), byStage()])
                    seen.push(first[0]?.visibility, second[0]?.visibility)
                    const table = this.system.storage.map.records.IVParallelTicket.table
                    const raw = await this.system.storage.db.query(`SELECT * FROM "${table}"`, [], 'raw read')
                    seen.push(Object.values(raw[0]).includes('draft'))
                    return first.length + second.length
                }),
                stateMachineProperty('priority', 'normal'),
            ],
        })
        const { db, system } = await setupController(createDatabase, [Ticket])
        const statements = recordDatabaseStatements(db)
        const created = await system.storage.create('IVParallelTicket', { title: 't' })
        // [stage, visibility] 在查询前写入，[siblings, priority] 在求值全部结束后写入
        expect(initialValueUpdates(statements, 'IVParallelTicket')).toBe(2)
        expect(seen).toEqual(['private', 'private', true])
        const stored = await system.storage.findOne('IVParallelTicket', MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['*'])
        expect(stored).toMatchObject({ stage: 'draft', visibility: 'private', siblings: 2, priority: 'normal' })
        await system.destroy()
    })

    test('a computeValue cannot swallow the failure of an initial value write it triggered', async () => {
        const Ticket = Entity.create({
            name: 'IVSwallowTicket',
            properties: [
                Property.create({ name: 'title', type: 'string' }),
                stateMachineProperty('stage', 'draft'),
                computedStateMachineProperty('count', async function () {
                    try {
                        return (await this.system.storage.find('IVSwallowTicket', undefined, undefined, ['id'])).length
                    } catch {
                        return 0
                    }
                }),
            ],
        })
        const { system, controller } = await setupController(createDatabase, [Ticket])
        controller.applyInitialValues = async () => { throw new Error('initial value write failed') }
        const failure = await system.storage.create('IVSwallowTicket', { title: 't' }).then(() => undefined, error => error)
        expect(String(failure?.message) + String(failure?.causedBy?.message)).toContain('initial value write failed')
        expect(await system.storage.find('IVSwallowTicket', undefined, undefined, ['id'])).toEqual([])
        await system.destroy()
    })

    test('initial values declared on a filtered entity respect a filter-referenced computed property of its base', async () => {
        const Base = Entity.create({
            name: 'IVBaseTask',
            properties: [
                Property.create({ name: 'stage', type: 'string' }),
                Property.create({ name: 'priority', type: 'string' }),
                Property.create({ name: 'label', type: 'string', computed: (record: { stage?: string }) => `L:${record.stage ?? 'none'}` }),
            ],
        })
        const Unstaged = Entity.create({
            name: 'IVUnstagedTask',
            baseEntity: Base,
            matchExpression: MatchExp.atom({ key: 'label', value: ['=', 'L:none'] }),
            properties: [stateMachineProperty('stage', 'draft'), stateMachineProperty('priority', 'normal')],
        })
        const { system } = await setupController(createDatabase, [Base, Unstaged])
        const membership: Array<[string, unknown]> = []
        system.storage.listen(async (mutationEvents) => {
            for (const event of mutationEvents) {
                if (event.recordName === 'IVUnstagedTask' && event.type === 'delete') membership.push([event.type, event.record?.priority ?? null])
            }
        })
        await system.storage.create('IVBaseTask', {})
        // stage 写入使记录离开视图，此时 priority 尚未写入。
        expect(membership).toEqual([['delete', null]])
        await system.destroy()
    })

    test('merged initial values reject a truthy hard-deletion value', async () => {
        const deletion = Property.create({ name: HARD_DELETION_PROPERTY_NAME, type: 'boolean' })
        const Note = Entity.create({ name: 'IVHardDeleteNote', properties: [Property.create({ name: 'title', type: 'string' }), deletion] })
        const { system, controller } = await setupController(createDatabase, [Note])
        const created = await system.storage.create('IVHardDeleteNote', { title: 't' })
        const dataContext = { type: 'property', host: Note, id: deletion } as unknown as PropertyDataContext
        // 合并写入只会把 true 写进列；删除记录必须走 applyInitialValue
        await expect(controller.applyInitialValues([[dataContext, true]], { ...created })).rejects.toThrow(/hard-deletion property/)
        const stored = await system.storage.findOne('IVHardDeleteNote', MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['id', HARD_DELETION_PROPERTY_NAME])
        expect(stored[HARD_DELETION_PROPERTY_NAME] ?? false).toBe(false)
        await system.destroy()
    })
})
