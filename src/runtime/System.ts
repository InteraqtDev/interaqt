import { Entity, Property, UniqueConstraint } from "@core";
import { GlobalBoundState } from "./computations/Computation.js";
import { RecordBoundState } from "./computations/Computation.js";
import { EntityInstance, RelationInstance } from "@core";
import { DataContext } from "./computations/Computation.js";
import type { AttributeQueryData, ConstraintSchemaItem, MatchExpressionData, SchemaDialect } from "@storage";
import type { OldRecordExclusions } from "../storage/erstorage/oldRecordExclusion.js";
import { TransactionCapability, TransactionIsolation, TransactionOptions } from "./transaction.js";
import type { MigrationManifest, MigrationPhase, MigrationRunState, MigrationSchemaPlan } from "./migration.js";
import type { SchemaSupersetViolation } from "./setupAcceptance.js";
export type SystemCallback = (...arg: unknown[]) => unknown
export type RecordMutationCallback = (mutationEvents:RecordMutationEvent[]) => Promise<{ events?: RecordMutationEvent[] } |undefined|void>
export const SYSTEM_RECORD = '_System_'
export const DICTIONARY_RECORD = '_Dictionary_'

export type AtomicRecordTarget = {
    recordName: string
    id: string | number
    field: string
}

export type AtomicGlobalTarget = {
    key: string
    valueType?: 'number' | 'boolean' | 'string' | 'json'
    defaultValue?: unknown
}

export type AtomicTarget = AtomicRecordTarget | AtomicGlobalTarget

export type AtomicSequenceScopeValue =
    | string
    | number
    | boolean
    | null
    | { type: 'ref'; entity: string; id: string }

export type AtomicSequenceScopeItem = {
    name: string
    type: 'string' | 'number' | 'boolean' | 'null' | 'ref'
    value: AtomicSequenceScopeValue
}

export type AtomicSequenceScope = AtomicSequenceScopeItem[]

export type AtomicSequenceTarget = {
    sequenceName: string
    scope: AtomicSequenceScope
    initialValue: number
    step: number
}

/**
 * Target for reserving a contiguous block of sequence values in one atomic
 * upsert. `count` is the number of values on the step grid (N ≥ 1).
 */
export type ReserveSequenceRangeTarget = AtomicSequenceTarget & {
    count: number
}

/**
 * Contiguous closed range on the sequence step grid.
 * Writable values are `start + i * step` for `i = 0 .. count - 1`.
 * When step is 1, `end === start + count - 1`.
 */
export type SequenceRange = {
    start: number
    count: number
    end: number
    step: number
}

export type AtomicSequenceCapability = {
    requiresActiveTransaction: true
    transactional: boolean
    crossConnection: boolean
    crossProcess: boolean
    returning: boolean
    equivalentSafeReturning?: boolean
    productionSafe: boolean
}

export type ScopedSequenceDeclarationManifest = {
    computationId: string
    hostRecord: string
    property: string
    sequenceName: string
    scopeSignature?: string
    allocationSignature?: string
}

export type InternalSchemaRequirement =
    | {
        kind: 'scoped-sequence-table'
        declarations: ScopedSequenceDeclarationManifest[]
    }

export type SystemSchemaOptions = {
    install?: boolean
    internalRequirements?: InternalSchemaRequirement[]
    /**
     * Set by Controller.setup when the stored manifest was admitted without an exact match
     * (declared compatible by its migration, or listed in `acceptModelHashes`): its modelHash and
     * how it was admitted. Only changes the wording of attach-time constraint mismatch errors.
     */
    acceptedModelHash?: string
    acceptedManifestMode?: 'declared-compatible' | 'accepted'
}

/**
 * Row shape of the internal `_DispatchIdempotency_` ledger.
 * UNIQUE (namespace, idempotencyKey).
 */
export type DispatchIdempotencyRow = {
    namespace: string
    idempotencyKey: string
    state: 'in_flight' | 'succeeded'
    data?: unknown
    context?: Record<string, unknown>
    createdAt: number
}

export type AtomicStorage = {
    get<T>(target: AtomicTarget): Promise<T | null>
    increment(target: AtomicTarget, delta: number): Promise<number>
    replace<T>(target: AtomicTarget, value: T): Promise<{ oldValue: T | null, newValue: T }>
    compareAndSet<T>(target: AtomicTarget, expected: T, next: T, options?: { defaultValue?: T }): Promise<boolean>
    lockGlobal<T>(target: AtomicGlobalTarget): Promise<T | null>
    nextSequenceValue(target: AtomicSequenceTarget): Promise<number>
    /**
     * Atomically advances the scoped sequence by `count * step` and returns the
     * contiguous closed range of newly reserved values. Shares the same
     * `_ScopedSequence_` row and upsert kernel as `nextSequenceValue`
     * (`nextSequenceValue` is equivalent to `reserveSequenceRange(..., count: 1)`
     * then reading `start`). Must run inside an active storage transaction.
     */
    reserveSequenceRange(target: ReserveSequenceRangeTarget): Promise<SequenceRange>
    seedSequenceValue(target: AtomicSequenceTarget & { value: number; mode?: 'max' | 'replace' }): Promise<void>
    readSequenceValue(target: Pick<AtomicSequenceTarget, 'sequenceName' | 'scope'>): Promise<number | undefined>
    updateGlobalFields(
        target: AtomicGlobalTarget,
        deltas: Record<string, number>,
        defaults?: Record<string, number>
    ): Promise<Record<string, number>>
    lockRecord(recordName: string, id: string | number, attributeQuery?: AttributeQueryData): Promise<Record<string, unknown> | undefined>
    lockRows(recordName: string, match: MatchExpressionData, attributeQuery?: AttributeQueryData): Promise<Record<string, unknown>[]>
}

export type StorageSchemaRecordItem = {
    recordName: string,
    tableName: string,
    isRelation: boolean,
    isFiltered: boolean,
    attributes: readonly string[],
    resolvedBaseRecordName?: string,
    resolvedMatchExpression?: MatchExpressionData,
    attributeDetails?: readonly StorageSchemaAttributeItem[],
}

export type StorageSchemaTableItem = {
    tableName: string,
    columns: readonly string[],
    columnDetails?: readonly StorageSchemaColumnItem[],
}

export type StorageSchemaAttributeItem = {
    name: string,
    kind: 'value' | 'record',
    tableName?: string,
    fieldName?: string,
    type?: string,
    fieldType?: string,
    collection?: boolean,
    computed?: boolean,
    linkName?: string,
    sourceField?: string,
    targetField?: string,
    resolvedBaseRecordName?: string,
}

export type StorageSchemaColumnItem = {
    columnName: string,
    fieldType: string,
    ownerRecords: readonly string[],
}

export type StorageSchemaMetadata = {
    dialect: SchemaDialect,
    records: readonly StorageSchemaRecordItem[],
    tables: readonly StorageSchemaTableItem[],
    constraints: readonly ConstraintSchemaItem[],
}

export type Storage = {
    map: unknown
    schema: StorageSchemaMetadata
    getOldRecordExclusions?: () => OldRecordExclusions | undefined
    runInTransaction: <T>(options: TransactionOptions, fn: () => Promise<T>) => Promise<T>
    getTransactionIsolation: () => TransactionIsolation | undefined
    getTransactionCapability: () => TransactionCapability
    /**
     * True while MonoStorage / driver transaction ALS reports an active transaction
     * (depth > 0). Used by business-transaction ownership checks (A2).
     */
    isInTransaction: () => boolean
    /**
     * Whether the active driver can execute SAVEPOINT / RELEASE / ROLLBACK TO for
     * business-transaction per-dispatch attempt boundaries. Independent of the public
     * nestedStrategy capability bit (which stays 'reuse' for global nested runInTransaction).
     */
    supportsSavepoint: () => boolean
    /**
     * Create a SAVEPOINT on the active transaction connection. Requires isInTransaction().
     * Name must be a simple SQL identifier (letters, digits, underscore).
     */
    createSavepoint: (name: string) => Promise<void>
    releaseSavepoint: (name: string) => Promise<void>
    /**
     * ROLLBACK TO SAVEPOINT. Also truncates any caller event arrays registered against
     * the active transaction baseline map back to their pre-attempt lengths when the
     * caller supplies `effects` / event arrays that were pushed during the attempt —
     * MonoStorage truncates all baselines recorded for this outer transaction context.
     */
    rollbackToSavepoint: (name: string) => Promise<void>

    atomic: AtomicStorage

    /**
     * Internal ledger for dispatch idempotency (`_DispatchIdempotency_`).
     * Reads/writes must run inside the active dispatch storage transaction.
     */
    dispatchIdempotency: {
        load: (namespace: string, idempotencyKey: string) => Promise<DispatchIdempotencyRow | null>
        claim: (namespace: string, idempotencyKey: string) => Promise<void>
        finish: (
            namespace: string,
            idempotencyKey: string,
            payload: { data?: unknown; context?: Record<string, unknown>; createdAt: number },
        ) => Promise<void>
    }

    dict: {
        get: (key: string) => Promise<unknown>
        set: (key: string, value: unknown) => Promise<void>
        setInternal?: (key: string, value: unknown) => Promise<void>
        // 声明驱动的读回退：key 无存储行时返回注册的默认值（声明的 defaultValue 工厂
        // 由 Scheduler 求值一次后注册，见 MonoStorage.dict.get）。
        registerDefaults?: (defaults: Map<string, unknown>) => void
    }

    get: (itemName: string, id: string, initialValue?: unknown) => Promise<unknown>
    set: (itemName: string, id: string, value: unknown, events?: RecordMutationEvent[]) => Promise<unknown>,
    setup: (entities: EntityInstance[], relations: RelationInstance[], createTables?: boolean, options?: SystemSchemaOptions) => unknown
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- spread params vary per implementation
    findOne: (entityName: string, ...arg: any[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    update: (entityName: string, ...arg: any[]) => Promise<EntityIdRef>
    // Internal write path (record-level counterpart of dict.setInternal): the updated record's own
    // update events are not dispatched to mutation listeners (the write is not a business mutation,
    // e.g. computed initial-value backfill on create). Derived events (filtered-entity membership
    // changes, etc.) are still dispatched. All events are pushed into the caller-provided array.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    updateInternal: (entityName: string, ...arg: any[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    find: (entityName: string, ...arg: any[]) => Promise<EntityIdRef[]>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    create: (entityName: string, data: any,  events?: RecordMutationEvent[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete: (entityName: string, data: any,  events?: RecordMutationEvent[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    findOneRelationByName: (relationName: string, ...arg: any[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    findRelationByName: (relationName: string, ...arg: any[]) => Promise<EntityIdRef[]>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    updateRelationByName: (relationName: string, matchExpressionData: any, rawData: any, events?: RecordMutationEvent[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    removeRelationByName: (relationName: string, matchExpressionData: any, events?: RecordMutationEvent[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    addRelationByNameById: (relationName: string, sourceEntityId: string, targetEntityId: string, rawData?: any, events?: RecordMutationEvent[]) => Promise<EntityIdRef>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getRelationName: (...arg: any[]) => string
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getEntityName: (...arg: any[]) => string
    listen: (callback: RecordMutationCallback) => void
    unlisten: (callback: RecordMutationCallback) => void
    destroy: () => Promise<void>
}

export type RecordMutationEvent = {
    recordName:  string,
    type: 'create' | 'update' | 'delete',
    keys?: string[],
    record?: EntityIdRef,
    oldRecord?: EntityIdRef,
}

export type SystemLogger = {
    error: (arg: SystemLogType) => void,
    info: (arg: SystemLogType) => void,
    debug: (arg: SystemLogType) => void,
    child:(fixed: object) => SystemLogger,
}

export type SystemLogType = {
    label: string,
    message: string,
    [k: string]: unknown
}

export type ComputationState = {dataContext: DataContext, state: {[key: string]: RecordBoundState<unknown>|GlobalBoundState<unknown>}}

export interface System {
    conceptClass: Map<string, unknown>
    storage: Storage
    logger: SystemLogger
    setup: (entities: EntityInstance[], relations: RelationInstance[], states: ComputationState[], options?: boolean | SystemSchemaOptions) => Promise<void>
    migrateSchema?: (entities: EntityInstance[], relations: RelationInstance[], states: ComputationState[], options?: SystemSchemaOptions) => Promise<void>
    prepareMigrationSchema?: (entities: EntityInstance[], relations: RelationInstance[], states: ComputationState[], options?: SystemSchemaOptions) => Promise<MigrationSchemaPlan>
    applyMigrationSchema?: (plan: MigrationSchemaPlan, migrationId?: string) => Promise<void>
    verifyMigrationSchema?: (plan: MigrationSchemaPlan) => Promise<void>
    applyMigrationPostSchema?: (plan: MigrationSchemaPlan, migrationId?: string) => Promise<void>
    /** Drops constraint objects the model no longer declares; runs in the migration transaction before recompute. */
    applyMigrationConstraintCleanup?: (plan: MigrationSchemaPlan, migrationId?: string) => Promise<void>
    hasExistingData?: () => Promise<boolean>
    /**
     * Read-only check used by setup in accepted mode (`acceptModelHashes`): the tables,
     * columns, and column types of the compiled model in `plan` that the live database
     * catalog lacks or types incompatibly. Empty when the database is a superset.
     */
    findSchemaSupersetViolations?: (plan: MigrationSchemaPlan) => Promise<SchemaSupersetViolation[]>
    beginMigration?: (modelHash: string, approvedDiffHash?: string, approvedDiffSummary?: unknown, decisionCount?: number) => Promise<MigrationRunState>
    updateMigrationPhase?: (migrationId: string, phase: Exclude<MigrationPhase, 'pending' | 'succeeded' | 'failed'>) => Promise<void>
    finishMigration?: (migrationId: string, status: 'succeeded' | 'failed', error?: unknown) => Promise<void>
    /** Records success and releases the lock inside the migration transaction (commits with the manifest). */
    completeMigration?: (migrationId: string) => Promise<void>
    releaseMigrationLock?: () => Promise<void>
    readMigrationManifest?: () => Promise<MigrationManifest | undefined>
    writeMigrationManifest?: (manifest: MigrationManifest) => Promise<void>
}

export type EntityIdRef = {
    id: string,
    [ROW_ID_ATTR]? : string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- records have dynamic fields accessed throughout
    [k:string]: any
}

export const ID_ATTR = 'id'
export const ROW_ID_ATTR = '_rowId'

export type DatabaseLogger = {
    info: (arg: {type: string, name: string, sql: string, params?: unknown[]}) => void,
    error: (arg: {type: string, name: string, sql: string, params?: unknown[], error: string}) => void,
    child:(fixed: object) => DatabaseLogger,
}

export type SchemaDialectConfig = {
    name: 'postgres' | 'sqlite' | 'mysql',
    maxIdentifierLength?: number,
    supportsCreateIndexIfNotExists?: boolean,
    encodeLiteral?: (value: string | number | boolean | null) => string,
    constraints?: {
        unique?: boolean,
        filteredUnique?: boolean,
    },
}

// FIXME 这里应该继承自 storage？
export type Database = {
    open: (forceDrop?:boolean) => Promise<void>
    openForSchemaRead?: () => Promise<void>
    logger: DatabaseLogger
    schemaDialect?: SchemaDialectConfig
    scheme: (sql:string, name?:string) => Promise<unknown>
    query: <T>(sql: string, values: unknown[],name?:string) => Promise<T[]>
    delete: <T>(sql: string, where: unknown[], name?:string) => Promise<T[]>
    insert: (sql: string, values: unknown[], name?:string) => Promise<EntityIdRef>
    update: (sql: string, values: unknown[], idField?: string, name?:string) => Promise<EntityIdRef[]>
    getAutoId: (recordName: string) => Promise<string>,
    /**
     * After a create that used a caller-supplied logical id, advance the record's auto-id
     * counter so a later getAutoId cannot reissue that value (INT sequence drivers).
     * No-op / omit on UUID drivers (PGLite). Non-finite / non-positive ids should be ignored
     * by the driver (type must still be compatible with the column).
     */
    noteAllocatedId?: (recordName: string, id: unknown) => Promise<void>,
    parseMatchExpression?: (key: string, value: [string, any], fieldName: string, fieldType: string, isReferenceValue: boolean, getReferenceFieldValue:(v: string) => string, genPlaceholder: (name?: string) => string) => { fieldValue: string, fieldParams: unknown[] } | undefined
    getPlaceholder?: () => (name?:string) => string,
    supportsSelectForUpdate?: boolean,
    // 单条 SQL 允许的最大绑定参数数量（如 SQLite 的 SQLITE_MAX_VARIABLE_NUMBER、PG wire protocol 的 Int16 上限）。
    // 声明后，MatchExp 会在编译期对超限的 IN/NOT IN 列表抛出带指引的受控错误，而不是留给驱动抛裸错误。
    maxQueryParams?: number,
    // 驱动是否把 JSON 列的值解析后返回（node-postgres/PGlite/mysql2 会，better-sqlite3 返回原始文本）。
    // 读路径靠它区分「已解析的 JSON 字符串值」与「未解析的 JSON 文本」：不声明（默认 false）时
    // 字符串一律按 JSON 文本解析——对返回已解析值的驱动，字符串类型的 JSON 值会被错误地二次
    // JSON.parse 直接抛错。
    returnsParsedJSON?: boolean,
    setupInternalComputationState?: () => Promise<void>,
    setupScopedSequenceState?: () => Promise<void>,
    /**
     * Creates `_DispatchIdempotency_` (IF NOT EXISTS). Always installed on MonoSystem
     * setup / migration paths that support dispatch — not gated on whether any
     * EventSource declares idempotency.
     */
    setupDispatchIdempotencyState?: () => Promise<void>,
    atomicSequenceCapability?: AtomicSequenceCapability,
    setupRecordSequences?: (records: Array<{ recordName: string, tableName: string, idField: string }>) => Promise<void>,
    mapToDBFieldType: (type: string, collection?: boolean) => string
    close: () => Promise<void>
    transactionCapability?: TransactionCapability
    runInTransaction?: <T>(options: TransactionOptions, fn: () => Promise<T>) => Promise<T>
} // activity 数据
// state 等系统配置数据的实体化
// FIXME 应该独立到外部
export const SystemEntity = Entity.create({
    name: SYSTEM_RECORD,
    properties: [
        Property.create({
            name: 'concept',
            type: 'string',
            collection: false,
        }),
        Property.create({
            name: 'key',
            type: 'string',
            collection: false,
        }),
        Property.create({
            name: 'value',
            type: 'string',
            collection: false,
        })
    ],
    // CAUTION (concept, key) 唯一是 kv 语义的守恒律（r12-I-1 的 _Dictionary_ 兄弟轨，r31 登记）：
    //  set(concept, key) 的 find-then-create 竞态会写出同键双行——之后 findOne 非确定、
    //  update 只改一行留幽灵。唯一索引把静默双行变成数据库层冲突；写路径（MonoSystem.set）
    //  把该冲突转成可重试事务错误，重试后 findOne 命中已提交行并走 update 轨（收敛）。
    constraints: [
        UniqueConstraint.create({ name: 'interaqt_system_concept_key_unique', properties: ['concept', 'key'] })
    ]
})

export const DictionaryEntity = Entity.create({
    name: DICTIONARY_RECORD,
    properties: [
        Property.create({
            name: 'key',
            type: 'string',
            collection: false,
        }),
        Property.create({
            name: 'value',
            type: 'json',
            collection: false,
        })
    ],
    // CAUTION key 唯一是 dict 语义的守恒律（r12-I-1，r31 收口）：并发 dispatch 的
    //  find-then-create 竞态会写出同 key 双行——之后 findOne 非确定、update 只改一行留幽灵。
    //  唯一索引把静默双行变成数据库层冲突；写路径（setDictionaryValue）把该冲突转成
    //  可重试事务错误，重试后 findOne 命中已提交行并走 update 轨（收敛）。
    constraints: [
        UniqueConstraint.create({ name: 'interaqt_dictionary_key_unique', properties: ['key'] })
    ]
})

type EntityType = {
    name: string,
    properties: {
        name: string,
        type: string,
        collection: boolean,
        required?: boolean
    }[]
}

type InferType<T> = T extends { type: 'string' } ? string :
    T extends { type: 'number' } ? number :
        // 添加更多类型映射
        unknown;

