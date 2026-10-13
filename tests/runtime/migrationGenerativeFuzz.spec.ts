/**
 * 迁移生成式测试（r29，quality-plan §1.3 第 3 步）。
 *
 * 动机：migration.spec 的 90 个手工用例各覆盖一个决策路径，但「随机 v1 schema × 随机
 * 存量数据 × 随机加法变异 × migrate」的组合空间从未被机器探索——迁移引擎的正确性
 * 契约（存量数据保真、默认值回填、新计算回填、恢复幂等）是全局性质，正适合预言机判定。
 *
 * 机制（单条 rng 决策流，种子完全决定）：
 * - v1 schema：3 实体（label/score+default） × 2..3 关系（n:n / n:1 / 1:1，含 link 属性）——
 *   全部声明携带**稳定 uuid**（迁移按 uuid 对齐两版声明）；
 * - 存量数据：共享操作决策器直写 10..15 步（创建/更新/嵌套/关系增删全形态）；
 * - v2 = v1 + 1..3 个加法变异（菜单：加默认值属性 / 加实体 / 加 n:n 关系 /
 *   加全局 Count dict / 加 property 级 Count）；
 * - migrate：经 generateMigrationDiff → 全决策批准 → migrate（真实两步审查流）。
 *
 * 预言机：
 *  1. 存量保真：迁移前后 v1 逻辑快照逐字段相等（id、值字段、关系端点）；
 *  2. 默认值回填：加属性变异后，存量行的新列 = defaultValue()（migration.spec 固化的契约）；
 *  3. 新计算回填：加计算变异后，计算值 = 朴素全量重算（独立 JS 真值）；
 *  4. 迁移后可写：每个实体（含新增）创建冒烟写 + 计算联动断言；
 *  5. kill-resume（偶数种子）：首次 migrate 注入一次故障（第 N 次 DB 调用抛错）→
 *     重跑 migrate 必须成功收敛，且 1-4 全部成立（恢复幂等契约）。
 *
 * 独立 rng 子流的附加轴（不消耗主决策流）：
 * - 约束轴（mesh#1674，代码中的预言机 5/6）：约束对象安装等价 + 约束行为。
 * - ScopedSequence 轴（issue #66，代码中的预言机 7）：本轴独占的宿主 {本次迁移新建 entity /
 *   新建 n:n relation / v1 已存在（可带 `seq` 事实属性与存量行）} × initializeFrom 有无。
 *   7a diff 对该 dataContext 的要求集合 = 由声明推出的集合（必要且充分）；7b 已存在、有行、
 *   无 initializeFrom 必须拒绝且无损；7c 存量行保真；7d 迁移后每次写入的分配值 = 独立模型
 *   （每个 scope 从 initialValue 或 initializeFrom 的存量最大值起，按 step 递增）。
 *
 * 再现：FUZZ_MIG_SEED_START / FUZZ_MIG_SEED_COUNT / FUZZ_MIG_OPS；FUZZ_VERBOSE=1。
 */
import { describe, expect, test } from "vitest";
import { Controller, Count, Dictionary, Entity, KlassByName, MatchExp, MonoSystem, NonNullConstraint, Property, Relation, ScopedSequence, UniqueConstraint } from 'interaqt';
import type { Database } from '@runtime';
import { getSchemaDialect, readInstalledManagedConstraints } from '@storage';
import { PGLiteDB } from '@drivers';
import { mulberry32, chance, int, pick, isExpectedRejection, type Rng } from "../storage/helpers/fuzzSchema.js";
import { decideNextOp, executeOpIntent, type FuzzOpIntent, type IdPools } from "../storage/helpers/fuzzOps.js";
import type { FuzzSchema, RelationChoice } from "../storage/helpers/fuzzSchema.js";
import { snapshotLogicalState, type EventCompletenessSchema, type LogicalSnapshot } from "../storage/helpers/eventCompleteness.js";
import { approveGeneratedMigrationDiff } from "./helpers/migrationApproval.js";
import { createFaultInjectedDb } from "./helpers/faultInjection.js";

type Row = Record<string, unknown>

// ---------- 版本对生成（共享 uuid） ----------
type MutationDescriptor =
    | { kind: 'addProperty', entityName: string, propertyName: string, defaultValue: number }
    | { kind: 'addEntity', entityName: string }
    | { kind: 'addRelation', relationName: string, source: string, target: string, sourceProperty: string, targetProperty: string }
    | { kind: 'addGlobalCount', dictName: string, sourceEntity: string }
    | { kind: 'addPropertyCount', hostEntity: string, propertyName: string, relationProperty: string }

type VersionedDecls = {
    entities: unknown[]
    relations: unknown[]
    dictionaries: unknown[]
}

function genMigrationPair(rng: Rng, tag: string): {
    v1: VersionedDecls, v2: VersionedDecls,
    v1View: FuzzSchema, mutations: MutationDescriptor[],
} {
    const entityNames = ['A', 'B', 'C'].map(n => `Mg${tag}${n}`)
    const relTypeMenu = ['n:n', 'n:1', '1:1'] as const

    // 关系决策先抽好（两版共享同一决策）
    const relationCount = 2 + int(rng, 2)
    const relationDecisions: Array<{ relType: '1:1' | 'n:1' | 'n:n', source: string, target: string, hasWeight: boolean, index: number }> = []
    for (let i = 0; i < relationCount; i++) {
        const relType = pick(rng, relTypeMenu as unknown as Array<'1:1' | 'n:1' | 'n:n'>)
        const source = pick(rng, entityNames)
        let target = pick(rng, entityNames)
        if (target === source) target = entityNames[(entityNames.indexOf(source) + 1) % entityNames.length]
        relationDecisions.push({ relType, source, target, hasWeight: chance(rng, 0.5), index: i })
    }
    // 变异决策也先抽好
    const mutationCount = 1 + int(rng, 3)
    const mutationKinds: MutationDescriptor['kind'][] = []
    for (let i = 0; i < mutationCount; i++) {
        mutationKinds.push(pick(rng, ['addProperty', 'addEntity', 'addRelation', 'addGlobalCount', 'addPropertyCount'] as const))
    }
    const mutationTargets = mutationKinds.map(() => ({ entityPick: rng(), relationPick: rng() }))

    // 同一决策构造一版声明（uuid 稳定 ⇒ 两次调用产出可对齐的两套实例）
    const build = (version: 1 | 2): { decls: VersionedDecls, v1View?: FuzzSchema, mutations: MutationDescriptor[] } => {
        const entityByName = new Map<string, InstanceType<typeof Entity>>()
        const valueProps = new Map<string, { name: string, type: 'string' | 'number' }[]>()
        for (const name of entityNames) {
            const entity = new Entity({
                name,
                properties: [
                    new Property({ name: 'label', type: 'string' }, { uuid: `${tag}-${name}-label` }),
                    new Property({ name: 'score', type: 'number', defaultValue: () => 7 }, { uuid: `${tag}-${name}-score` }),
                ],
            }, { uuid: `${tag}-${name}` })
            entityByName.set(name, entity)
            valueProps.set(name, [{ name: 'label', type: 'string' }, { name: 'score', type: 'number' }])
        }
        const relations: unknown[] = []
        const relationChoices: RelationChoice[] = []
        for (const decision of relationDecisions) {
            const sourceProperty = `out${decision.index}`, targetProperty = `in${decision.index}`
            const linkProps = decision.hasWeight ? ['weight'] : []
            const relation = new Relation({
                source: entityByName.get(decision.source)!,
                sourceProperty,
                target: entityByName.get(decision.target)!,
                targetProperty,
                type: decision.relType,
                properties: decision.hasWeight
                    ? [new Property({ name: 'weight', type: 'number', defaultValue: () => 1 }, { uuid: `${tag}-rel${decision.index}-weight` })]
                    : [],
            } as any, { uuid: `${tag}-rel${decision.index}` })
            relations.push(relation)
            relationChoices.push({
                relation: relation as any, relType: decision.relType,
                source: decision.source, target: decision.target,
                sourceProperty, targetProperty, symmetric: false, linkProps,
            })
        }

        const dictionaries: unknown[] = []
        const mutations: MutationDescriptor[] = []
        if (version === 2) {
            for (let i = 0; i < mutationKinds.length; i++) {
                const kind = mutationKinds[i]
                const entityName = entityNames[Math.floor(mutationTargets[i].entityPick * entityNames.length)]
                const relationChoice = relationChoices[Math.floor(mutationTargets[i].relationPick * relationChoices.length)]
                if (kind === 'addProperty') {
                    const propertyName = `extra${i}`
                    entityByName.get(entityName)!.properties.push(
                        new Property({ name: propertyName, type: 'number', defaultValue: () => 5 }, { uuid: `${tag}-mut${i}-prop` }))
                    mutations.push({ kind, entityName, propertyName, defaultValue: 5 })
                } else if (kind === 'addEntity') {
                    const newName = `Mg${tag}N${i}`
                    const entity = new Entity({
                        name: newName,
                        properties: [
                            new Property({ name: 'label', type: 'string' }, { uuid: `${tag}-mut${i}-label` }),
                            new Property({ name: 'score', type: 'number', defaultValue: () => 7 }, { uuid: `${tag}-mut${i}-score` }),
                        ],
                    }, { uuid: `${tag}-mut${i}-entity` })
                    entityByName.set(newName, entity)
                    mutations.push({ kind, entityName: newName })
                } else if (kind === 'addRelation') {
                    const source = entityName
                    const target = entityNames[(entityNames.indexOf(source) + 1) % entityNames.length]
                    const sourceProperty = `mout${i}`, targetProperty = `min${i}`
                    const relation = new Relation({
                        source: entityByName.get(source)!, sourceProperty,
                        target: entityByName.get(target)!, targetProperty,
                        type: 'n:n', properties: [],
                    } as any, { uuid: `${tag}-mut${i}-rel` })
                    relations.push(relation)
                    mutations.push({ kind, relationName: (relation as { name?: string }).name!, source, target, sourceProperty, targetProperty })
                } else if (kind === 'addGlobalCount') {
                    const dictName = `mg_${tag}_cnt${i}`
                    dictionaries.push(Dictionary.create({
                        name: dictName, type: 'number', collection: false,
                        computation: Count.create({ record: entityByName.get(entityName)!, attributeQuery: [], callback: () => true } as any),
                    } as any))
                    mutations.push({ kind, dictName, sourceEntity: entityName })
                } else {
                    const propertyName = `mcnt${i}`
                    entityByName.get(relationChoice.source)!.properties.push(
                        new Property({
                            name: propertyName, type: 'number',
                            computation: Count.create({ property: relationChoice.sourceProperty } as any),
                        } as any, { uuid: `${tag}-mut${i}-pcnt` }))
                    mutations.push({ kind, hostEntity: relationChoice.source, propertyName, relationProperty: relationChoice.sourceProperty })
                }
            }
        }

        const v1View: FuzzSchema = {
            entities: [...entityByName.values()] as any,
            relations: relations as any,
            mergeLinks: [],
            entityNames,
            relationChoices,
            valueProps,
            filteredEntities: [],
            filteredRelations: [],
            mergedEntities: [],
        }
        return { decls: { entities: [...entityByName.values()], relations, dictionaries }, v1View, mutations }
    }

    // CAUTION 两次 build 消耗 rng 的方式必须一致（决策已提前抽好，build 内不再抽签）
    const v1Build = build(1)
    const v2Build = build(2)
    return { v1: v1Build.decls, v2: v2Build.decls, v1View: v1Build.v1View!, mutations: v2Build.mutations }
}

// ---------- 约束变更轴（mesh#1674）----------
// 独立 rng 子流：不消耗主决策流，既有种子的 schema / 数据操作 / 变异决策保持不变。
// 约束只挂在数据操作从不写入的两列上：ckey（恒为 NULL，唯一约束永不冲突）与
// cflag（默认 'x'，NonNull 验证恒通过）——约束轴只考察迁移对约束对象的对账，不制造数据冲突。
type UniqueState = 'none' | 'full' | 'pair' | 'partial' | 'renamed'
type ConstraintState = { unique: UniqueState, nonNull: boolean }
type ConstraintCase = { entityName: string, v1: ConstraintState, v2: ConstraintState }

const UNIQUE_STATES: UniqueState[] = ['none', 'full', 'pair', 'partial', 'renamed']

function decorateConstraintCase(seed: number, tag: string, v1: VersionedDecls, v2: VersionedDecls): ConstraintCase {
    const constraintRng = mulberry32((seed * 2654435761) ^ 0x5bd1e995)
    const draw = (): ConstraintState => ({ unique: pick(constraintRng, UNIQUE_STATES), nonNull: chance(constraintRng, 0.4) })
    const baseNames = ['A', 'B', 'C'].map(n => `Mg${tag}${n}`)
    const entityName = pick(constraintRng, baseNames)
    const constraintCase: ConstraintCase = { entityName, v1: draw(), v2: draw() }
    const apply = (decls: VersionedDecls, state: ConstraintState) => {
        for (const entity of decls.entities as InstanceType<typeof Entity>[]) {
            if (!baseNames.includes(entity.name)) continue
            entity.properties.push(
                new Property({ name: 'ckey', type: 'string' }, { uuid: `${tag}-${entity.name}-ckey` }),
                new Property({ name: 'cflag', type: 'string', defaultValue: () => 'x' }, { uuid: `${tag}-${entity.name}-cflag` }),
            )
            if (entity.name !== entityName) continue
            const constraints = []
            if (state.unique === 'full') constraints.push(new UniqueConstraint({ name: `${tag}_ck`, properties: ['ckey'] }, { uuid: `${tag}-ck-full` }))
            if (state.unique === 'pair') constraints.push(new UniqueConstraint({ name: `${tag}_ck`, properties: ['ckey', 'label'] }, { uuid: `${tag}-ck-pair` }))
            if (state.unique === 'partial') constraints.push(new UniqueConstraint({ name: `${tag}_ck`, properties: ['ckey'], where: { cflag: { op: 'equals', value: 'x' } } }, { uuid: `${tag}-ck-partial` }))
            if (state.unique === 'renamed') constraints.push(new UniqueConstraint({ name: `${tag}_ck2`, properties: ['ckey'] }, { uuid: `${tag}-ck-renamed` }))
            if (state.nonNull) constraints.push(new NonNullConstraint({ name: `${tag}_cf`, property: 'cflag' }, { uuid: `${tag}-cf` }))
            entity.constraints = constraints
        }
    }
    apply(v1, constraintCase.v1)
    apply(v2, constraintCase.v2)
    return constraintCase
}

// ---------- ScopedSequence 轴（issue #66）----------
// 独立 rng 子流：不消耗主决策流，既有种子的 schema / 数据操作 / 变异决策保持不变。
// 宿主是本轴独占的记录 `Mg<tag>SqH`：数据操作决策器不认识它，存量行只由本轴写入，
// 所以「宿主是否为空、存量值是否齐全」由本轴决定，期望结果可以从声明独立推出。
// 格：宿主生命周期 {本次迁移新建 entity / 新建 n:n relation / v1 已存在} × v1 是否已有 `seq`
// 事实属性 × 存量行数 {0 / >0} × 是否声明 initializeFrom。已存在、有行、无 initializeFrom
// 的格必须被拒绝且无损（迁移不能凭空给存量行编号）。
type ScopedSequenceCell = {
    lifecycle: 'new' | 'existing'
    hostKind: 'entity' | 'relation'
    factSeq: boolean // v1 宿主已有 `seq` 事实属性（迁移是 fact -> computation 接管）
    rows: number // v1 存量行数（只对 existing 有意义）
    init: boolean // v2 声明 initializeFrom（valuePath = seq）
}
type ScopedSequenceCase = ScopedSequenceCell & {
    hostName: string
    initialValue: number
    step: number
    v1Rows: Array<{ sk: string, seq?: number }>
    writes: string[] // 迁移后依次写入的 scope 值
    expectBlocked: boolean
}

const SCOPED_SEQUENCE_CELLS: Array<ScopedSequenceCell & { weight: number }> = [
    { lifecycle: 'new', hostKind: 'entity', factSeq: false, rows: 0, init: false, weight: 3 },
    { lifecycle: 'new', hostKind: 'entity', factSeq: false, rows: 0, init: true, weight: 1 },
    { lifecycle: 'new', hostKind: 'relation', factSeq: false, rows: 0, init: false, weight: 1 },
    { lifecycle: 'existing', hostKind: 'entity', factSeq: false, rows: 0, init: false, weight: 1 },
    { lifecycle: 'existing', hostKind: 'entity', factSeq: true, rows: 0, init: false, weight: 1 },
    { lifecycle: 'existing', hostKind: 'entity', factSeq: true, rows: 0, init: true, weight: 1 },
    { lifecycle: 'existing', hostKind: 'entity', factSeq: true, rows: -1, init: true, weight: 2 },
    { lifecycle: 'existing', hostKind: 'entity', factSeq: false, rows: -1, init: false, weight: 1 }, // 拒绝格
]
const SCOPED_SEQUENCE_MENU = SCOPED_SEQUENCE_CELLS.flatMap(cell => Array.from({ length: cell.weight }, () => cell))

function decorateScopedSequenceCase(seed: number, tag: string, v1: VersionedDecls, v2: VersionedDecls): ScopedSequenceCase {
    const sequenceRng = mulberry32((seed * 0x9e3779b1) ^ 0x27d4eb2f)
    const { weight: _weight, ...picked } = pick(sequenceRng, SCOPED_SEQUENCE_MENU)
    const rows = picked.rows === -1 ? 1 + int(sequenceRng, 4) : picked.rows
    // 拒绝格的 v1 是否带 seq 事实属性也随机（两种都必须拒绝）
    const factSeq = picked.rows === -1 && !picked.init ? chance(sequenceRng, 0.5) : picked.factSeq
    const initialValue = pick(sequenceRng, [0, 100])
    const step = pick(sequenceRng, [1, 2])
    const v1Rows = Array.from({ length: rows }, () => ({
        sk: pick(sequenceRng, ['s0', 's1']),
        // initializeFrom 要求每个存量行都有值；拒绝格的事实值也写满（拒绝原因只能是「没有 initializeFrom」）
        ...(factSeq ? { seq: initialValue + 1 + int(sequenceRng, 30) } : {}),
    }))
    const writes = Array.from({ length: 3 + int(sequenceRng, 3) }, () => pick(sequenceRng, ['s0', 's1', 's2']))
    const hostName = `Mg${tag}SqH`
    const sequenceCase: ScopedSequenceCase = {
        ...picked, factSeq, rows, hostName, initialValue, step, v1Rows, writes,
        expectBlocked: picked.lifecycle === 'existing' && rows > 0 && !picked.init,
    }

    const hostProperties = (version: 1 | 2) => {
        const properties = [new Property({ name: 'sk', type: 'string' }, { uuid: `${tag}-sq-sk` })]
        if (version === 1 && factSeq) properties.push(new Property({ name: 'seq', type: 'number' }, { uuid: `${tag}-sq-seq` }))
        if (version === 2) {
            const sequence = new ScopedSequence({
                name: `${hostName}Seq`,
                scope: [{ name: 'sk', type: 'string', path: 'sk' }],
                initialValue,
                step,
                ...(picked.init ? {
                    initializeFrom: {
                        // initializeFrom.record 必须是宿主自身；宿主实例此时尚未构造，用同名引用
                        record: new Entity({ name: hostName, properties: [] }, { uuid: `${tag}-sq-ref` }),
                        valuePath: 'seq',
                        scope: [{ name: 'sk', path: 'sk' }],
                        aggregate: 'max' as const,
                    },
                } : {}),
            }, { uuid: `${tag}-sq-sequence` })
            properties.push(new Property({ name: 'seq', type: 'number', computation: sequence }, { uuid: `${tag}-sq-seq` }))
        }
        return properties
    }
    if (picked.lifecycle === 'existing') {
        v1.entities.push(new Entity({ name: hostName, properties: hostProperties(1) }, { uuid: `${tag}-sq-host` }))
    }
    if (picked.hostKind === 'entity') {
        v2.entities.push(new Entity({ name: hostName, properties: hostProperties(2) }, { uuid: `${tag}-sq-host` }))
    } else {
        const [sourceName, targetName] = ['A', 'B'].map(n => `Mg${tag}${n}`)
        const byName = (name: string) => (v2.entities as InstanceType<typeof Entity>[]).find(entity => entity.name === name)!
        v2.relations.push(new Relation({
            name: hostName,
            source: byName(sourceName), sourceProperty: 'sqout',
            target: byName(targetName), targetProperty: 'sqin',
            type: 'n:n',
            properties: hostProperties(2),
        } as any, { uuid: `${tag}-sq-host` }))
    }
    return sequenceCase
}

/** 由声明独立推出的 diff 要求集合（只看本轴的 dataContext），必须与 diff 逐项相等：多要求与少要求都是缺陷。 */
function expectedScopedSequenceRequirements(sequenceCase: ScopedSequenceCase): string[] {
    const hostEmpty = sequenceCase.lifecycle === 'new' || sequenceCase.rows === 0
    const expected = ['computation:unrebuildable']
    if (sequenceCase.init) expected.push('scoped-sequence-seed')
    else if (hostEmpty) expected.push('scoped-sequence-no-seed:host=0')
    if (sequenceCase.lifecycle === 'existing' && sequenceCase.factSeq) {
        expected.push(`computation-takeover:host=${sequenceCase.rows}:existing=${sequenceCase.v1Rows.filter(row => row.seq !== undefined).length}`)
    }
    return expected.sort()
}

function describeScopedSequenceRequirement(requirement: Record<string, unknown>): string {
    if (requirement.kind === 'computation') return `computation:${requirement.recommendedDecision}`
    if (requirement.kind === 'scoped-sequence-no-seed') return `scoped-sequence-no-seed:host=${requirement.expectedHostCount}`
    if (requirement.kind === 'computation-takeover') return `computation-takeover:host=${requirement.expectedHostCount}:existing=${requirement.expectedExistingCount}`
    return String(requirement.kind)
}

async function managedConstraintSignature(db: Database, tableNames: string[]) {
    const installed = await readInstalledManagedConstraints(db, getSchemaDialect(db), tableNames)
    return installed
        .map(item => `${item.physicalName}|${item.tableName}|${item.objectType}|${item.fields.join(',')}|${item.unique}|${item.hasPredicate}|${item.fingerprint ?? '-'}`)
        .sort()
}

// ---------- runner ----------
async function runMigrationFuzzCase(seed: number, opsCount: number) {
    const rng = mulberry32(seed)
    const tag = `S${seed}`
    const { v1, v2, v1View, mutations } = genMigrationPair(rng, tag)
    const constraintCase = decorateConstraintCase(seed, tag, v1, v2)
    const sequenceCase = decorateScopedSequenceCase(seed, tag, v1, v2)
    if (process.env.FUZZ_MIG_DEBUG) console.log(`[mig-fuzz seed=${seed}] scoped sequence cell: ${JSON.stringify(sequenceCase)}`)
    const injectFault = seed % 2 === 0 // 偶数种子注入 kill-resume

    const rawDb = new PGLiteDB()
    const db = createFaultInjectedDb(rawDb as unknown as Database, 5 + int(rng, 40))

    const failWith = (message: string): never => {
        throw new Error(`[mig-fuzz seed=${seed}${injectFault ? ' kill-resume' : ''}] ${message}\n` +
            `mutations: ${JSON.stringify(mutations)}\n` +
            `constraints: ${JSON.stringify(constraintCase)}\n` +
            `scopedSequence: ${JSON.stringify(sequenceCase)}\n` +
            `relations: ${JSON.stringify(v1View.relationChoices.map(c => ({ name: c.relation.name, relType: c.relType, source: c.source, target: c.target })))}`)
    }

    // ---- v1：setup + 存量数据 ----
    const systemV1 = new MonoSystem(db as any)
    systemV1.conceptClass = KlassByName
    const controllerV1 = new Controller({ system: systemV1, entities: v1.entities as any, relations: v1.relations as any })
    await controllerV1.setup(true)
    const storageV1 = systemV1.storage

    const pools: IdPools = new Map(v1View.entityNames.map(n => [n, []]))
    let executed = 0
    for (let step = 0; step < opsCount; step++) {
        for (const entityName of v1View.entityNames) {
            const rows = await storageV1.find(entityName, undefined, undefined, ['id'])
            pools.set(entityName, rows.map((r: Row) => r.id))
        }
        let intent: FuzzOpIntent = null
        for (let attempt = 0; attempt < 8 && !intent; attempt++) {
            intent = await decideNextOp(rng, v1View, pools,
                async (relationName) => (await storageV1.findRelationByName(relationName, undefined, undefined, ['id'])).map((r: Row) => r.id))
        }
        if (!intent) continue
        try {
            await executeOpIntent(storageV1, intent, [])
            executed++
        } catch (error) {
            const rejection = error instanceof Error ? error : new Error(String(error))
            if (!isExpectedRejection(rejection)) {
                failWith(`v1 data op ${intent.op} threw an UNEXPECTED error: ${rejection.message}\ndetail: ${JSON.stringify(intent)}`)
            }
        }
    }
    if (executed === 0) failWith('v1 phase executed no data ops')

    // ScopedSequence 轴：v1 已存在的宿主写入本轴决定的存量行
    const hostName = sequenceCase.hostName
    const hostAttributes = ['id', 'sk', ...(sequenceCase.lifecycle === 'existing' && sequenceCase.factSeq ? ['seq'] : [])]
    for (const row of sequenceCase.v1Rows) await storageV1.create(hostName, row)
    const hostRowsBefore = sequenceCase.lifecycle === 'existing'
        ? (await storageV1.find(hostName, undefined, undefined, hostAttributes) as Row[])
        : []
    const hostRowSignature = (rows: Row[]) => JSON.stringify(rows
        .map(row => ({ id: String(row.id), sk: row.sk ?? null, seq: sequenceCase.factSeq ? (row.seq ?? null) : undefined }))
        .sort((a, b) => a.id.localeCompare(b.id)))

    // ---- 迁移前快照（v1 声明面） ----
    const eventSchema: EventCompletenessSchema = {
        entities: v1View.entityNames,
        relations: v1View.relationChoices.map(c => c.relation.name!),
    }
    const beforeSnapshot = await snapshotLogicalState(storageV1, eventSchema)

    // ---- v2：migrate（偶数种子首跑注入故障，第二跑必须收敛） ----
    const makeV2Controller = () => {
        const systemV2 = new MonoSystem(db as any)
        systemV2.conceptClass = KlassByName
        return new Controller({
            system: systemV2,
            entities: v2.entities as any,
            relations: v2.relations as any,
            dict: v2.dictionaries as any,
        })
    }
    // 预言机 7a：diff 对本轴 dataContext 的要求集合 = 由声明推出的集合（必要且充分）
    const sequenceDataContext = `property:${hostName}.seq`
    const assertScopedSequenceRequirements = (diff: { requiredDecisions: unknown[] }) => {
        const actual = (diff.requiredDecisions as Array<Record<string, unknown>>)
            .filter(requirement => requirement.dataContext === sequenceDataContext)
            .map(describeScopedSequenceRequirement)
            .sort()
        const expected = expectedScopedSequenceRequirements(sequenceCase)
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            failWith(`scoped sequence review: diff requires ${JSON.stringify(actual)} for ${sequenceDataContext}, declarations imply ${JSON.stringify(expected)}`)
        }
    }

    // 预言机 7b：已存在且有存量行、没有 initializeFrom 的宿主——迁移必须拒绝，且拒绝无损
    if (sequenceCase.expectBlocked) {
        const blockedController = makeV2Controller()
        const approvedDiff = await approveGeneratedMigrationDiff(blockedController)
        assertScopedSequenceRequirements(approvedDiff)
        let rejection: unknown
        try {
            await blockedController.migrate({ approvedDiff })
        } catch (error) {
            rejection = error
        }
        if (!rejection) failWith(`scoped sequence: migrate accepted a ScopedSequence over ${sequenceCase.rows} stored ${hostName} rows without initializeFrom`)
        const message = rejection instanceof Error ? rejection.message : String(rejection)
        if (!message.includes(sequenceDataContext)) failWith(`scoped sequence: migrate rejected for an unrelated reason: ${message}`)
        const afterRejection = await snapshotLogicalState(storageV1, eventSchema)
        const snapshotSignature = (snapshot: LogicalSnapshot) => JSON.stringify([...snapshot]
            .map(([name, rows]) => [name, [...rows].sort(([a], [b]) => String(a).localeCompare(String(b)))]))
        if (snapshotSignature(afterRejection) !== snapshotSignature(beforeSnapshot)) {
            failWith('scoped sequence: rejected migration changed v1 data')
        }
        const hostRowsAfterRejection = await storageV1.find(hostName, undefined, undefined, hostAttributes) as Row[]
        if (hostRowSignature(hostRowsAfterRejection) !== hostRowSignature(hostRowsBefore)) {
            failWith(`scoped sequence: rejected migration changed ${hostName} rows`)
        }
        await systemV1.destroy()
        return { seed, executed }
    }

    let controllerV2 = makeV2Controller()
    if (injectFault) {
        const approvedDiff = await approveGeneratedMigrationDiff(controllerV2)
        assertScopedSequenceRequirements(approvedDiff)
        ;(db as { arm: () => void }).arm()
        let firstRunFailed = false
        try {
            await controllerV2.migrate({ approvedDiff })
        } catch (error) {
            firstRunFailed = true
            if (process.env.FUZZ_MIG_DEBUG) console.log(`[mig-fuzz seed=${seed}] first migrate error: ${error instanceof Error ? error.stack : String(error)}`)
        }
        if (process.env.FUZZ_MIG_DEBUG) console.log(`[mig-fuzz seed=${seed}] first migrate ${firstRunFailed ? 'CRASHED (injected)' : 'completed before fault point'}`)
        if (firstRunFailed) {
            // 崩溃后从头恢复：新 controller、重新生成/批准 diff（真实恢复路径）
            controllerV2 = makeV2Controller()
            try {
                const resumeDiff = await approveGeneratedMigrationDiff(controllerV2)
                await controllerV2.migrate({ approvedDiff: resumeDiff })
            } catch (error) {
                failWith(`kill-resume: second migrate failed to converge: ${error instanceof Error ? error.message : String(error)}`)
            }
        }
        // 故障点可能在 migrate 完成后才触到（调用数超过全程调用量）——两种情况都必须收敛到相同终态
    } else {
        try {
            const approvedDiff = await approveGeneratedMigrationDiff(controllerV2)
            assertScopedSequenceRequirements(approvedDiff)
            await controllerV2.migrate({ approvedDiff })
        } catch (error) {
            failWith(`migrate threw: ${error instanceof Error ? error.message : String(error)}`)
        }
    }
    const storageV2 = controllerV2.system.storage

    // ---- 预言机 1：存量保真 ----
    const afterSnapshot = await snapshotLogicalState(storageV2, eventSchema)
    for (const [recordName, beforeRows] of beforeSnapshot) {
        const afterRows = afterSnapshot.get(recordName)!
        const beforeIds = [...beforeRows.keys()].sort(), afterIds = [...afterRows.keys()].sort()
        if (JSON.stringify(beforeIds) !== JSON.stringify(afterIds)) {
            failWith(`data fidelity: ${recordName} id sets diverge after migration\nbefore: ${JSON.stringify(beforeIds)}\nafter: ${JSON.stringify(afterIds)}`)
        }
        for (const [id, beforeRow] of beforeRows) {
            const afterRow = afterRows.get(id)!
            for (const [field, beforeValue] of Object.entries(beforeRow)) {
                const afterValue = afterRow[field]
                if (JSON.stringify(beforeValue ?? null) !== JSON.stringify(afterValue ?? null)) {
                    failWith(`data fidelity: ${recordName}#${id} field "${field}" changed across migration ` +
                        `(${JSON.stringify(beforeValue)} -> ${JSON.stringify(afterValue)})`)
                }
            }
        }
    }

    // ---- 预言机 2/3：默认值回填 + 新计算回填 = 朴素重算 ----
    for (const mutation of mutations) {
        if (mutation.kind === 'addProperty') {
            const rows = await storageV2.find(mutation.entityName, undefined, undefined, ['id', mutation.propertyName]) as Row[]
            for (const row of rows) {
                if (row[mutation.propertyName] !== mutation.defaultValue) {
                    failWith(`default backfill: ${mutation.entityName}#${row.id}.${mutation.propertyName} = ${JSON.stringify(row[mutation.propertyName])}, expected ${mutation.defaultValue}`)
                }
            }
        } else if (mutation.kind === 'addGlobalCount') {
            const actual = await storageV2.dict.get(mutation.dictName)
            const rows = await storageV2.find(mutation.sourceEntity, undefined, undefined, ['id']) as Row[]
            if (actual !== rows.length) {
                failWith(`computation backfill: dict ${mutation.dictName} = ${JSON.stringify(actual)}, naive recompute = ${rows.length}`)
            }
        } else if (mutation.kind === 'addPropertyCount') {
            const hosts = await storageV2.find(mutation.hostEntity, undefined, undefined,
                ['id', mutation.propertyName, [mutation.relationProperty, { attributeQuery: ['id'] }]]) as Row[]
            for (const host of hosts) {
                const related = host[mutation.relationProperty]
                const count = Array.isArray(related) ? related.length : (related ? 1 : 0)
                if (host[mutation.propertyName] !== count) {
                    failWith(`computation backfill: ${mutation.hostEntity}#${host.id}.${mutation.propertyName} = ${JSON.stringify(host[mutation.propertyName])}, naive recompute = ${count}`)
                }
            }
        } else if (mutation.kind === 'addEntity') {
            const rows = await storageV2.find(mutation.entityName, undefined, undefined, ['id']) as Row[]
            if (rows.length !== 0) failWith(`new entity ${mutation.entityName} must start empty, has ${rows.length} rows`)
        } else {
            const links = await storageV2.findRelationByName(mutation.relationName, undefined, undefined, ['id']) as Row[]
            if (links.length !== 0) failWith(`new relation ${mutation.relationName} must start empty, has ${links.length} links`)
        }
    }

    // ---- 预言机 4：迁移后可写（冒烟）----
    const newEntityNames = mutations.filter(m => m.kind === 'addEntity').map(m => m.entityName)
    for (const entityName of [...v1View.entityNames, ...newEntityNames]) {
        const created = await storageV2.create(entityName, { label: 'post-migration' }) as Row
        const found = await storageV2.findOne(entityName, undefined, undefined, ['id', 'label', 'score']) as Row | undefined
        if (!created?.id || !found) failWith(`post-migration write on ${entityName} failed`)
    }
    for (const mutation of mutations) {
        if (mutation.kind === 'addGlobalCount') {
            const actual = await storageV2.dict.get(mutation.dictName)
            const rows = await storageV2.find(mutation.sourceEntity, undefined, undefined, ['id']) as Row[]
            if (actual !== rows.length) {
                failWith(`post-migration incremental: dict ${mutation.dictName} = ${JSON.stringify(actual)}, naive = ${rows.length} (new computation not wired into incremental maintenance)`)
            }
        }
    }

    // ---- 预言机 7c/7d：ScopedSequence 存量保真 + 迁移后分配值 = 独立模型 ----
    if (sequenceCase.lifecycle === 'existing') {
        const hostRowsAfter = await storageV2.find(hostName, undefined, undefined, hostAttributes) as Row[]
        if (hostRowSignature(hostRowsAfter) !== hostRowSignature(hostRowsBefore)) {
            failWith(`scoped sequence fidelity: ${hostName} rows changed across migration\nbefore: ${hostRowSignature(hostRowsBefore)}\nafter: ${hostRowSignature(hostRowsAfter)}`)
        }
    }
    // 模型：每个 scope 的上一个值从 initialValue 开始；initializeFrom 时取该 scope 存量值的最大值。
    const lastValueByScope = new Map<string, number>()
    if (sequenceCase.init) {
        for (const row of sequenceCase.v1Rows) {
            if (row.seq === undefined) continue
            lastValueByScope.set(row.sk, Math.max(lastValueByScope.get(row.sk) ?? Number.NEGATIVE_INFINITY, row.seq))
        }
    }
    let endpoints: Row = {}
    if (sequenceCase.hostKind === 'relation') {
        const source = await storageV2.create(`Mg${tag}A`, { label: 'sq-endpoint' }) as Row
        const target = await storageV2.create(`Mg${tag}B`, { label: 'sq-endpoint' }) as Row
        endpoints = { source: { id: source.id }, target: { id: target.id } }
    }
    for (const [index, sk] of sequenceCase.writes.entries()) {
        const expected = (lastValueByScope.get(sk) ?? sequenceCase.initialValue) + sequenceCase.step
        lastValueByScope.set(sk, expected)
        const created = await storageV2.create(hostName, { sk, ...endpoints }) as Row
        const stored = await storageV2.findOne(hostName, MatchExp.atom({ key: 'id', value: ['=', created.id] }), undefined, ['id', 'sk', 'seq']) as Row | undefined
        if (stored?.seq !== expected) {
            failWith(`scoped sequence allocation: write #${index} in scope ${sk} got seq ${JSON.stringify(stored?.seq)}, model expects ${expected}`)
        }
    }

    // ---- 预言机 5：约束对象的安装等价（mesh#1674）----
    // 迁移后数据库目录中的框架约束对象（名、表、列、唯一性、谓词有无、定义指纹）必须与
    // 对 v2 全新 setup(true) 的结果逐一相同。期望来自独立的安装路径，而不是迁移自己的计划。
    const tableNames = controllerV2.system.storage.schema.tables.map(table => table.tableName)
    const migratedSignature = await managedConstraintSignature(rawDb as unknown as Database, tableNames)
    const freshSystem = new MonoSystem(new PGLiteDB())
    freshSystem.conceptClass = KlassByName
    await new Controller({ system: freshSystem, entities: v2.entities as any, relations: v2.relations as any, dict: v2.dictionaries as any }).setup(true)
    const freshSignature = await managedConstraintSignature((freshSystem as unknown as { db: Database }).db, tableNames)
    await freshSystem.destroy()
    if (JSON.stringify(migratedSignature) !== JSON.stringify(freshSignature)) {
        failWith(`constraint install-equivalence: migrated catalog differs from a fresh install of v2\n` +
            `migrated: ${JSON.stringify(migratedSignature)}\nfresh:    ${JSON.stringify(freshSignature)}`)
    }

    // ---- 预言机 6：约束行为（由 v2 声明独立推出，绝对断言）----
    const accepts = async (data: Row) => {
        try { await storageV2.create(constraintCase.entityName, data); return true } catch { return false }
    }
    const expectAccepts = async (data: Row, expected: boolean, label: string) => {
        const actual = await accepts(data)
        if (actual !== expected) failWith(`constraint behaviour (${label}): create ${JSON.stringify(data)} was ${actual ? 'accepted' : 'rejected'}, v2 declares it ${expected ? 'allowed' : 'forbidden'}`)
    }
    const unique = constraintCase.v2.unique
    await expectAccepts({ label: 'probe-a', ckey: 'k1' }, true, 'first key')
    await expectAccepts({ label: 'probe-a', ckey: 'k1' }, unique === 'none', 'duplicate key and label')
    await expectAccepts({ label: 'probe-b', ckey: 'k1' }, unique === 'none' || unique === 'pair', 'duplicate key, other label')
    await expectAccepts({ label: 'probe-c', ckey: 'k2', cflag: 'y' }, true, 'outside the partial predicate')
    await expectAccepts({ label: 'probe-c', ckey: 'k2', cflag: 'y' }, unique !== 'full' && unique !== 'renamed' && unique !== 'pair', 'duplicate outside the partial predicate')
    await expectAccepts({ label: 'probe-d', ckey: 'k3', cflag: null }, !constraintCase.v2.nonNull, 'null cflag')

    await (controllerV2.system as MonoSystem).destroy()
    return { seed, executed }
}

// ---------- 入口 ----------
const SEED_START = Number(process.env.FUZZ_MIG_SEED_START ?? 1)
const SEED_COUNT = Number(process.env.FUZZ_MIG_SEED_COUNT ?? 6)
const OPS = Number(process.env.FUZZ_MIG_OPS ?? 12)

describe('migration generative fuzz (random schema pair + data -> migrate vs full-recompute oracles, incl. kill-resume)', () => {
    const seeds = Array.from({ length: SEED_COUNT }, (_, i) => SEED_START + i)
    test.each(seeds.map(s => [s]))('seed %i: migration preserves data, backfills defaults/computations, survives injected crash', async (seed) => {
        const result = await runMigrationFuzzCase(seed, OPS)
        expect(result.executed).toBeGreaterThan(0)
    }, 300000)
})

// ---------- 确定性回归：迁移锁泄漏（基础池 1–499 的 kill-resume 种子 178 / 230 / 368）----------
// beginMigration 先取得迁移锁，再写 `__interaqt_migration_log` 的 pending 行。v4.14.1 及更早版本
// 在后一步失败时 beginMigration 抛错、migrationRun 仍为 undefined，Controller.migrate 的 catch
// 只在 migrationRun 存在时调用 finishMigration（唯一的释放路径），锁因此留在一个没有日志行的
// migrationId 上，之后每次 migrate 都报 "Migration is already running"。
// 种子 178 / 230 在加入 ScopedSequence 轴之前的 fuzz 文件上同样失败；368 是该轴使 DB 调用数
// 后移后新落到这次写入上的种子。修复后 beginMigration 在写日志失败时释放刚取得的锁。
// 按调用位置穷举的故障扫描见 migrationBookkeepingFaults.spec.ts；本组钉住 fuzz 发现它的形态。
async function migrateAfterFaultOnMigrationLogInsert() {
    const inner = new PGLiteDB()
    let armed = false
    const db = new Proxy(inner as object, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver)
            if (prop === 'update' && typeof value === 'function') {
                return (sql: string, ...rest: unknown[]) => {
                    if (armed && sql.includes('INSERT INTO "__interaqt_migration_log"')) {
                        armed = false
                        throw new Error('[fault-injection] simulated failure writing the migration log')
                    }
                    return (value as (...a: unknown[]) => unknown).apply(target, [sql, ...rest])
                }
            }
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        },
    }) as unknown as PGLiteDB
    const mk = (version: 1 | 2) => new Entity({
        name: 'MigLockLeakItem',
        properties: [
            new Property({ name: 'label', type: 'string' }, { uuid: 'mig-lock-leak-label' }),
            ...(version === 2 ? [new Property({ name: 'extra', type: 'number', defaultValue: () => 5 }, { uuid: 'mig-lock-leak-extra' })] : []),
        ],
    }, { uuid: 'mig-lock-leak-item' })
    const systemV1 = new MonoSystem(db)
    systemV1.conceptClass = KlassByName
    await new Controller({ system: systemV1, entities: [mk(1)], relations: [] }).setup(true)
    await systemV1.storage.create('MigLockLeakItem', { label: 'a' })

    const makeV2 = () => {
        const system = new MonoSystem(db)
        system.conceptClass = KlassByName
        return new Controller({ system, entities: [mk(2)], relations: [] })
    }
    const first = makeV2()
    const firstDiff = await approveGeneratedMigrationDiff(first)
    armed = true
    const firstError = await first.migrate({ approvedDiff: firstDiff }).then(() => undefined, (error: unknown) => error)
    const lockRows = await inner.query<{ migrationId: string }>(`SELECT "migrationId" FROM "__interaqt_migration_lock"`, [], 'read lock')
    return { inner, firstError, lockRows, makeV2 }
}

describe('deterministic regressions: migration lock leak on a failed log insert (seeds 178 / 230 / 368)', () => {
    test('a fault on the migration log insert makes the first migrate reject with that fault', async () => {
        const { inner, firstError } = await migrateAfterFaultOnMigrationLogInsert()
        expect(String(firstError)).toContain('[fault-injection] simulated failure writing the migration log')
        await inner.close()
    }, 60000)

    test('beginMigration releases the lock when the migration log insert fails, so the next migrate converges', async () => {
        const { inner, lockRows, makeV2 } = await migrateAfterFaultOnMigrationLogInsert()
        expect(lockRows).toEqual([])
        const second = makeV2()
        await second.migrate({ approvedDiff: await approveGeneratedMigrationDiff(second) })
        const rows = await second.system.storage.find('MigLockLeakItem', undefined, undefined, ['label', 'extra']) as Row[]
        expect(rows.map(row => [row.label, row.extra])).toEqual([['a', 5]])
        await inner.close()
    }, 60000)
})

describe('deterministic regressions from migration-fuzz findings (r29)', () => {
    test('adding a property-level Count over a to-one relation backfills via full recompute (seed 3)', async () => {
        // 聚合模板的全量 compute 曾裸 for...of 宿主的关系属性——x:1 关系查询返回对象而非
        // 数组，迁移回填（runFullRecompute）当场 TypeError。运行期增量路径从不带着已填充的
        // to-one 走全量 compute，所以 60 个计算层 fuzz 种子全绿、只有迁移轨现形。
        const db = new PGLiteDB()
        const mk = (version: 1 | 2) => {
            const A = new Entity({
                name: 'MigToOneA', properties: [
                    new Property({ name: 'label', type: 'string' }, { uuid: 'mig-toone-a-label' }),
                    ...(version === 2 ? [new Property({
                        name: 'outCount', type: 'number',
                        computation: Count.create({ property: 'out' } as any),
                    } as any, { uuid: 'mig-toone-a-cnt' })] : []),
                ]
            }, { uuid: 'mig-toone-a' })
            const B = new Entity({
                name: 'MigToOneB',
                properties: [new Property({ name: 'label', type: 'string' }, { uuid: 'mig-toone-b-label' })]
            }, { uuid: 'mig-toone-b' })
            const rel = new Relation({
                source: A, sourceProperty: 'out', target: B, targetProperty: 'in', type: 'n:1', properties: [],
            } as any, { uuid: 'mig-toone-rel' })
            return { A, B, rel }
        }
        const v1 = mk(1)
        const systemV1 = new MonoSystem(db)
        systemV1.conceptClass = KlassByName
        const controllerV1 = new Controller({ system: systemV1, entities: [v1.A, v1.B] as any, relations: [v1.rel] as any })
        await controllerV1.setup(true)
        const b1 = await systemV1.storage.create('MigToOneB', { label: 'b1' })
        await systemV1.storage.create('MigToOneA', { label: 'a-linked', out: { id: b1.id } })
        await systemV1.storage.create('MigToOneA', { label: 'a-lone' })

        const v2 = mk(2)
        const systemV2 = new MonoSystem(db)
        systemV2.conceptClass = KlassByName
        const controllerV2 = new Controller({ system: systemV2, entities: [v2.A, v2.B] as any, relations: [v2.rel] as any })
        const approvedDiff = await approveGeneratedMigrationDiff(controllerV2)
        await controllerV2.migrate({ approvedDiff })

        const rows = await systemV2.storage.find('MigToOneA', undefined, undefined, ['label', 'outCount']) as Row[]
        const byLabel = new Map(rows.map(r => [r.label, r.outCount]))
        expect(byLabel.get('a-linked')).toBe(1)
        expect(byLabel.get('a-lone')).toBe(0)
        await systemV2.destroy()
    }, 60000)
})
