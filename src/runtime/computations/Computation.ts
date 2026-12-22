import {
    EntityInstance, RelationInstance, PropertyInstance,
    DictionaryInstance,
    type ComputationRecord
} from "@core";
import { Controller } from "../Controller";
import type { AtomicStorage } from "../System.js";
import { AttributeQueryData, LINK_SYMBOL, MatchExp, MatchExpressionData, ModifierData } from "@storage";
import { type ComputationPhase, PHASE_AFTER_ALL, PHASE_BEFORE_ALL, PHASE_NORMAL} from "../ComputationSourceMap";
import type { EtityMutationEvent } from "../ComputationSourceMap.js";
import { ComputationProtocolError } from "../errors/ComputationErrors.js";

/**
 * Unified `this` for Transform / Custom computation callbacks.
 * `atomic` is always `controller.system.storage.atomic`.
 * Custom callbacks may also receive `state` / `getState`.
 */
export type ComputationActionContext = {
    controller: Controller
    atomic: AtomicStorage
    state?: {[key: string]: RecordBoundState<any>|GlobalBoundState<any>}
    getState?: (key: string) => RecordBoundState<any>|GlobalBoundState<any>|undefined
}

// Types from ComputationHandle.ts
export type GlobalDataContext = {
    type: 'global',
    id: DictionaryInstance
}

export type EntityDataContext = {
    type: 'entity',
    id: EntityInstance
}

export type RelationDataContext = {
    type: 'relation',
    id: RelationInstance
}

export type PropertyDataContext = {
    type: 'property',
    host: EntityInstance |  RelationInstance,
    id: PropertyInstance
}

export type DataContext = GlobalDataContext|EntityDataContext|RelationDataContext|PropertyDataContext

export type ComputedEffect = {
    type: 'create' | 'update' | 'delete';
    recordName: string;
    data: Record<string, unknown>;
} | null

export type ComputeEffectResult= ComputedEffect|ComputedEffect[]|undefined

type HandlesForType = {
    global?: { new(...args: any[]): Computation },
    entity?: { new(...args: any[]): Computation },
    relation?: { new(...args: any[]): Computation },
    property?: { new(...args: any[]): Computation },
}


export type ComputationResultPatch = {
    type: 'insert' | 'update' | 'delete'
    data?: unknown
    affectedId?: unknown
}



export class ComputationResult{
    static skip = () => new ComputationResultSkip()
    static resolved = (result: unknown, args?: unknown) => new ComputationResultResolved(result, args)
    static async = (args?: unknown) => new ComputationResultAsync(args)
    static fullRecompute = (reason?: unknown) => new ComputationResultFullRecompute(reason)
}

export class ComputationResultSkip extends ComputationResult{

}

export class ComputationResultFullRecompute extends ComputationResult{
    constructor(public reason?: unknown) {
        super()
    }
}

export class ComputationResultAsync extends ComputationResult{
    constructor(public args?: unknown) {
        super()
    }
}

export class ComputationResultResolved extends ComputationResult{
    constructor(public result: unknown, public args?: unknown) {
        super()
    }
}


export class RecordBoundState<T> {
    key!: string
    controller!: Controller
    constructor(public defaultValue: T | null, public record?:string) { 

    }
    async set(record: Record<string, unknown> | undefined, value: T): Promise<T> {
        await this.controller.system.storage.update(this.record!, MatchExp.atom({key: 'id', value: ['=', record!.id]}), {[this.key]: value})
        return value
    }
    async setInternal(record: Record<string, unknown> | undefined, value: T): Promise<T> {
        try {
            await this.replace(record, value)
        } catch (error) {
            if (!(error instanceof Error) || !error.message.includes('Atomic replace target not found')) {
                throw error
            }
        }
        return value
    }
    async get(record: Record<string, unknown> | undefined):Promise<T> {
        if (!record || record[this.key] === undefined) {
            const fullRecord = record ? await this.controller.system.storage.findOne(this.record!, MatchExp.atom({key: 'id', value: ['=', record.id]}), undefined, [this.key]) : undefined
            const value = fullRecord?.[this.key]
            return (value !== undefined ? value : this.defaultValue) as T
        }
        return record[this.key] as T
    }
    async increment(record: Record<string, unknown> | undefined, delta: number): Promise<number> {
        return this.controller.system.storage.atomic.increment({
            recordName: this.record!,
            id: record!.id as string,
            field: this.key
        }, delta)
    }
    async replace(record: Record<string, unknown> | undefined, value: T): Promise<{ oldValue: T | null, newValue: T }> {
        return this.controller.system.storage.atomic.replace({
            recordName: this.record!,
            id: record!.id as string,
            field: this.key
        }, value)
    }
    async compareAndSet(record: Record<string, unknown> | undefined, expected: T, next: T): Promise<boolean> {
        return this.controller.system.storage.atomic.compareAndSet({
            recordName: this.record!,
            id: record!.id as string,
            field: this.key
        }, expected, next, { defaultValue: this.defaultValue as T })
    }
    async lock(record: Record<string, unknown> | undefined, attributeQuery: AttributeQueryData = ['*']): Promise<Record<string, unknown> | undefined> {
        return this.controller.system.storage.atomic.lockRecord(this.record!, record!.id as string, attributeQuery)
    }
}


export class GlobalBoundState<T> {
    key!:string
    controller!: Controller
    constructor(public defaultValue?: T | null) {

    }
    async set(value: T):Promise<T> {
        await this.controller.system.storage.atomic.replace({
            key: this.key,
            valueType: this.getValueType(value),
            defaultValue: this.defaultValue
        }, value)
        await this.controller.system.storage.dict.set(this.key, value)
        return value
    }
    async setInternal(value: T): Promise<T> {
        await this.controller.system.storage.atomic.replace({
            key: this.key,
            valueType: this.getValueType(value),
            defaultValue: this.defaultValue
        }, value)
        await this.controller.system.storage.dict.setInternal?.(this.key, value)
        return value
    }
    async get():Promise<T> {
        const value = await this.controller.system.storage.atomic.get<T>({
            key: this.key,
            valueType: this.getValueType(),
            defaultValue: this.defaultValue
        })
        return (value ?? this.defaultValue) as T
    }
    async increment(delta: number): Promise<number> {
        return this.controller.system.storage.atomic.increment({
            key: this.key,
            valueType: 'number',
            defaultValue: this.defaultValue
        }, delta)
    }
    async replace(value: T): Promise<{ oldValue: T | null, newValue: T }> {
        return this.controller.system.storage.atomic.replace({
            key: this.key,
            valueType: this.getValueType(value),
            defaultValue: this.defaultValue
        }, value)
    }
    async compareAndSet(expected: T, next: T): Promise<boolean> {
        return this.controller.system.storage.atomic.compareAndSet({
            key: this.key,
            valueType: this.getValueType(next),
            defaultValue: this.defaultValue
        }, expected, next, { defaultValue: this.defaultValue as T })
    }
    async lock(): Promise<T | null> {
        return this.controller.system.storage.atomic.lockGlobal<T>({
            key: this.key,
            valueType: this.getValueType(),
            defaultValue: this.defaultValue
        })
    }
    private getValueType(value: unknown = this.defaultValue): 'number' | 'boolean' | 'string' | 'json' {
        const valueType = typeof value
        if (valueType === 'number' || valueType === 'boolean' || valueType === 'string') return valueType
        return 'json'
    }
}

export { ComputationPhase, PHASE_BEFORE_ALL, PHASE_NORMAL, PHASE_AFTER_ALL }


export type RecordsDataDep = {
    type: 'records',
    source: ComputationRecord,
    match?: MatchExpressionData,
    modifier?: ModifierData,
    attributeQuery?: AttributeQueryData
    phase?: ComputationPhase
}

export type GlobalDataDep = {
    type: 'global',
    source: DictionaryInstance
    phase?: ComputationPhase
}

// 同一 record 的 property 依赖
export type PropertyDataDep = {
    type: 'property',
    attributeQuery?: AttributeQueryData
    phase?: ComputationPhase
}


export type DataDep = RecordsDataDep|PropertyDataDep|GlobalDataDep

export type LastValuePolicy =
    | { mode: 'none' }
    | { mode: 'normal' }
    | { mode: 'fullOutput', reason: string }

export type IncrementalPlan =
    | {
        type: 'incremental',
        dataDepKeys: string[],
        needsLastValue?: boolean | LastValuePolicy,
        reason?: string
    }
    | {
        type: 'fullRecompute',
        reason: string
    }
    | {
        type: 'skip',
        reason: string
    }

export type ComputationExecutionResult =
    | { mode: 'skip' }
    | { mode: 'full', result: unknown }
    | { mode: 'incremental', result: unknown }
    | { mode: 'patch', result: ComputationResult|ComputationResultPatch|ComputationResultPatch[]|undefined|unknown }

export type DataDepEventContext = {
    depKey?: string,
    dep?: DataDep,
    depRole: 'primary' | 'external' | 'self' | 'unknown',
    membershipChange: 'none' | 'entered' | 'left' | 'maybe' | 'unknown',
    requiresFullRecompute: boolean,
    skip?: boolean,
    requiresFullOutputLastValue?: boolean,
    reason?: string
}

export function externalDataDepKeys(dataDeps: Record<string, DataDep>, primaryKeys: string[]) {
    const primary = new Set(primaryKeys)
    return Object.keys(dataDeps).filter(key => !primary.has(key))
}

export function describeDataContext(dataContext: DataContext): string {
    if (dataContext.type === 'property') {
        return `${dataContext.host.name}.${dataContext.id.name}`
    }
    return `${dataContext.type} '${dataContext.id.name}'`
}

/**
 * CAUTION fail fast（与 Custom 的 records dataDep 校验对齐）：声明了 callback 却没有 attributeQuery 时，
 *  full compute 的取数是 id-only（callback 读字段静默拿到 undefined），且字段 update 不会注册任何监听——
 *  聚合结果静默错误或永久冻结，必须在 setup 阶段拒绝。
 *  显式声明 attributeQuery: [] 表示 "callback 只依赖 id / 关系成员资格 / dataDeps"，仍然允许。
 */
export function assertCallbackAttributeQueryDeclared(
    computationName: string,
    dataContext: DataContext,
    attributeQuery: AttributeQueryData | undefined
): void {
    if (attributeQuery === undefined) {
        throw new ComputationProtocolError(
            `${computationName} computation of ${describeDataContext(dataContext)} declares a callback but no attributeQuery. ` +
            `Without attributeQuery the callback receives id-only records (fields read as undefined) and field updates never re-trigger the computation. ` +
            `Declare the fields your callback reads (e.g. attributeQuery: ['status']), ` +
            `or explicitly pass attributeQuery: [] if the callback only depends on record membership (create/delete) or external dataDeps.`,
            {
                computationName,
                dataContext,
                computationPhase: 'callback-attribute-query-validation'
            }
        )
    }
}

/**
 * property 级增量计算处理 update 事件时，需要把「从当前 dataContext 出发」的 relatedAttribute
 * 转换成「从关联关系出发」的 match key，用 relatedMutationEvent.oldRecord.id 反查关系记录。
 * 三种形态：
 *  - relatedAttribute[1] 是 LINK_SYMBOL('&')：更新发生在关系自身的字段上，去掉前两段即为关系上的路径；
 *  - 长度为 1（如 ['students']）：更新发生在关联实体自身的字段上，用 `source/target.id` 匹配；
 *  - 更长：更新发生在关联实体再关联的记录上，用 `source/target.<剩余路径>.id` 匹配。
 */
export function buildRelationSideMatchKey(relatedAttribute: string[], relationSide: 'source' | 'target'): string {
    if (relatedAttribute[1] === LINK_SYMBOL) {
        return relatedAttribute.slice(2).concat('id').join('.')
    }
    if (relatedAttribute.length === 1) {
        return `${relationSide}.id`
    }
    return `${relationSide}.${relatedAttribute.slice(1).concat('id').join('.')}`
}

export function defaultDataBasedIncrementalPlan(
    dataDeps: Record<string, DataDep>,
    primaryKeys: string[],
    context: DataDepEventContext,
    options: { needsLastValue?: boolean | LastValuePolicy } = {}
): IncrementalPlan {
    if (context.requiresFullRecompute) {
        return { type: 'fullRecompute', reason: context.reason || 'data dependency requires full recompute' }
    }
    if (context.skip) {
        return { type: 'skip', reason: context.reason || 'data dependency event does not affect computation' }
    }
    if (context.depRole !== 'primary') {
        return { type: 'fullRecompute', reason: `event is not from a primary data dependency: ${context.depKey || 'unknown'}` }
    }
    return {
        type: 'incremental',
        dataDepKeys: externalDataDepKeys(dataDeps, primaryKeys),
        needsLastValue: options.needsLastValue
    }
}



export interface DataBasedComputation {
    dataContext: DataContext
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each computation type has different args (Count, Every, Transform, etc.)
    args: any
    state: {[key: string]: RecordBoundState<unknown>|GlobalBoundState<unknown>}
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    compute?: (...args: any[]) => Promise<ComputationResult|unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    incrementalCompute?: (...args: any[]) => Promise<ComputationResult|unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    incrementalPatchCompute?: (...args: any[]) => Promise<ComputationResult|ComputationResultPatch|ComputationResultPatch[]|undefined>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createState?: (...args: any[]) => {[key: string]: RecordBoundState<unknown>|GlobalBoundState<unknown>}
    dataDeps: {[key: string]: DataDep}
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getInitialValue?: (...args: any[]) => unknown
    /**
     * property computation 声明：getInitialValue 不读取传入记录上其他属性的值
     * （经 storage 查询不受限制，框架会先写入在它之前求出的初始值）。
     * 声明为 true 的初始值与同一条新记录的其他此类初始值合并为一次写入（见
     * Scheduler.buildPropertyInitialValueListener）；未声明的按声明顺序单独写入，
     * 能看到之前的初始值写入结果。
     */
    initialValueIndependent?: boolean
    useLastValue?: boolean
    primaryDataDepKeys?: string[]
    planIncremental?: (
        event: EtityMutationEvent,
        record: unknown | undefined,
        context: DataDepEventContext
    ) => IncrementalPlan
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    asyncReturn?: (...args: any[]) => Promise<ComputationResultSkip|unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createStateData?: (...args: any[]) => Promise<Record<string, unknown>>
}


export type EventDep = {
    recordName:string,
    type: 'create'|'delete'|'update',
    phase?: ComputationPhase,
    // 「本次更新触及了字段 X」（子集语义，仅 update 事件携带 keys）——与 StateTransfer.trigger.keys 同一契约
    keys?: string[],
    record?: Record<string, unknown>,
    oldRecord?: Record<string, unknown>
}

export interface EventBasedComputation {
    dataContext: DataContext
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each computation type has different args
    args: any
    useMutationEvent: boolean
    state: {[key: string]: RecordBoundState<unknown>|GlobalBoundState<unknown>}
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    incrementalCompute?: (...args: any[]) => Promise<ComputationResult|unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    incrementalPatchCompute?: (...args: any[]) => Promise<ComputationResult|ComputationResultPatch|ComputationResultPatch[]|undefined>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createState?: (...args: any[]) => {[key: string]: RecordBoundState<unknown>|GlobalBoundState<unknown>}
    eventDeps?: {[key: string]: EventDep}
    useLastValue?: boolean
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getInitialValue?: (...args: any[]) => unknown
    /**
     * property computation 声明：getInitialValue 不读取传入记录上其他属性的值
     * （经 storage 查询不受限制，框架会先写入在它之前求出的初始值）。
     * 声明为 true 的初始值与同一条新记录的其他此类初始值合并为一次写入（见
     * Scheduler.buildPropertyInitialValueListener）；未声明的按声明顺序单独写入，
     * 能看到之前的初始值写入结果。
     */
    initialValueIndependent?: boolean
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    computeDirtyRecords?: (...args: any[]) => Promise<Record<string, unknown>[]|undefined>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    asyncReturn?: (...args: any[]) => Promise<ComputationResultSkip|unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createStateData?: (...args: any[]) => Promise<Record<string, unknown>>
}

export type Computation = DataBasedComputation|EventBasedComputation

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ComputationClass = new(...args: any[]) => Computation
