import { projectOldRecord } from "../storage/erstorage/oldRecordExclusion.js";
import type { Controller } from "./Controller.js";
import type { Computation, ComputationResultPatch, DataBasedComputation, DataContext, EventBasedComputation, GlobalBoundState, RecordBoundState } from "./computations/Computation.js";
import { ComputationResultAsync, ComputationResultFullRecompute, ComputationResultResolved, ComputationResultSkip } from "./computations/Computation.js";
import type { AtomicSequenceScope, RecordMutationEvent, ScopedSequenceDeclarationManifest, StorageSchemaMetadata, System } from "./System.js";
import { DICTIONARY_RECORD } from "./System.js";
import { EntityQueryHandle, EntityToTableMap, getSchemaDialect, LINK_SYMBOL, MatchExp, quoteIdentifier, type ManagedConstraintKind } from "@storage";
import { BoolExp } from "@core";
import { createHash } from "node:crypto";
import { ComputationSourceMapManager, type DataBasedEntityEventsSourceMap, type EntityEventSourceMap, type EventBasedEntityEventsSourceMap, type EtityMutationEvent } from "./ComputationSourceMap.js";
import { canonicalizeScopedSequenceScopeFromValues, readScopedSequencePath } from "./scopedSequenceScope.js";
import { createScopedSequenceSignatures } from "./scopedSequenceManifest.js";
import { matchesScopedSequenceRecord, scopedSequenceMatchAttributeQuery, scopedSequenceMatchFromUnknown } from "./scopedSequenceMatch.js";

export const MIGRATION_MANIFEST_CONCEPT = "_MigrationManifest_";
export const MIGRATION_MANIFEST_CURRENT_KEY = "current";
// Generator "1" did not collect StateNode.computeValue / StateTransfer.computeTarget
// into computation function signatures. Generator "2" did not collect plain-value args
// (StateMachine trigger patterns/state-graph topology, Every.notEmpty, Transform eventDep
// record patterns, ...) into structural signatures (argsSignature). Generator "3"
// serialized explicit-undefined keys as invalid JSON fragments and collapsed NaN/Infinity
// to null in stableStringify/canonicalizeArgsForSignature (undefined-vs-absent keys signed
// differently; NaN collided with null; manifest objects with undefined-valued fields made
// modelHash depend on that accident). Generator "4" collapsed Date/Set/Map/RegExp args to
// `{}` (changing e.g. a Date literal in a trigger pattern was signature-invisible —
// migration silently skipped); "5" adds tagged codecs for them.
// Bump when signature collection semantics change.
const MIGRATION_MANIFEST_GENERATOR_VERSION = "5";
const HARD_DELETION_PROPERTY_NAME = "_isDeleted_";

export class MigrationError extends Error {
    constructor(message: string, public details?: Record<string, unknown>) {
        super(message);
        this.name = new.target.name;
    }
}

export class MigrationBaselineError extends MigrationError {}
export class PhysicalLayoutChangeError extends MigrationError {}
export class UnrebuildableComputationError extends MigrationError {}
export class AsyncMigrationComputationError extends MigrationError {}
export class DestructiveComputedOutputError extends MigrationError {}
export class AmbiguousComputationSignatureError extends MigrationError {}

export type MigrationIdentity = {
    key: string;
    kind: "entity" | "relation" | "property" | "dictionary" | "computation";
    namePath: string;
    uuid?: string;
};

export type ComputationFunctionSignature = {
    hasFunction: boolean;
    hash?: string;
    text?: string;
    callbackPaths: string[];
};

export type MigrationDiffSummary = {
    changeCount: number;
    requiredDecisionCount: number;
    blockingChangeCount: number;
    computationTakeovers?: Array<{
        dataContext: string;
        computationId: string;
        targetType: "property" | "entity" | "relation";
        expectedExistingCount: number;
        expectedHostCount?: number;
    }>;
};

export type MigrationChange =
    | {
        kind: "computation";
        id: string;
        dataContext: string;
        computationType: string;
        changeType: "added" | "removed" | "changed" | "state-only" | "possibly-changed" | "unchanged";
        detected: {
            dataDepsChanged?: boolean;
            eventDepsChanged?: boolean;
            outputSignatureChanged?: boolean;
            stateSignatureChanged?: boolean;
            stateGraphChanged?: boolean;
            functionTextChanged?: boolean;
            functionHash?: string;
            previousFunctionHash?: string;
            hasFunction?: boolean;
            hasClosureRisk?: boolean;
            needsEventRebuildHandler?: boolean;
            needsAsyncCompletionHandler?: boolean;
        };
        recommendation: "rebuild" | "ignore" | "needs-review" | "blocked";
        reason: string;
    }
    | {
        kind: "computation-takeover";
        id: string;
        dataContext: string;
        computationId: string;
        targetType: "property" | "entity" | "relation";
        previousAuthority: "fact";
        nextAuthority: "computation";
        expectedExistingCount: number;
        expectedHostCount?: number;
        reason: string;
    }
    | {
        kind: "storage";
        id: string;
        changeType: "added" | "removed" | "changed" | "blocked";
        dataContext: string;
        reason: string;
    }
    | {
        kind: "empty-fact-record-removal";
        id: string;
        recordName: string;
        tableName: string;
        expectedCount: 0;
        reason: string;
    }
    | {
        kind: "record";
        id: string;
        changeType: "added" | "removed" | "changed";
        dataContext: string;
        reason: string;
    }
    | {
        kind: "property";
        id: string;
        changeType: "added" | "removed" | "changed";
        dataContext: string;
        reason: string;
    }
    | {
        kind: "relation";
        id: string;
        changeType: "added" | "removed" | "changed";
        dataContext: string;
        reason: string;
    }
    | {
        kind: "dictionary";
        id: string;
        changeType: "added" | "removed" | "changed" | "unchanged";
        dataContext: string;
        reason: string;
    }
    | {
        // 数据库目录中由框架管理的约束对象（UniqueConstraint / NonNullConstraint /
        // Entity.identity / 逻辑 id / Transform 唯一索引）与声明的差异。id 是物理名。
        kind: "constraint";
        id: string;
        changeType: "added" | "removed" | "changed";
        dataContext: string;
        constraintKind: ManagedConstraintKind;
        tableName: string;
        physicalName: string;
        previousDefinition?: string;
        nextDefinition?: string;
        reason: string;
    };

export type MigrationDecisionRequirement =
    | {
        kind: "computation";
        id: string;
        dataContext: string;
        recommendedDecision: "changed" | "unchanged" | "state-only" | "unrebuildable";
        reason: string;
    }
    | {
        kind: "computation-takeover";
        dataContext: string;
        computationId: string;
        targetType: "property" | "entity" | "relation";
        previousAuthority: "fact";
        nextAuthority: "computation";
        oldDataStrategy: "discard-and-rebuild";
        expectedExistingCount: number;
        expectedHostCount?: number;
        destructiveScopeRef?: string;
        reason: string;
    }
    | {
        kind: "event-rebuild-handler";
        dataContext: string;
        reason: string;
    }
    | {
        // StateMachine 状态图节点集合/初始态在迁移中变化时，持久化 currentState 的旧名
        // 必须被显式映射到新图合法名（null = 映射到新初始态，用于「状态被删除」的显式
        // 降级决策）。removedStateNames 恰好是决策 mapping 必须覆盖的键集合；value 必须
        // 属于 nextNodeNames（null 除外）。未提供该决策时 migrate() 在 validateApprovedDiff
        // 阶段 fail-fast，而不是静默放行非法状态名。
        kind: "state-graph-mapping";
        dataContext: string;
        removedStateNames: string[];
        addedStateNames: string[];
        nextNodeNames: string[];
        nextInitialStateName: string;
        reason: string;
    }
    | {
        kind: "async-completion-handler";
        dataContext: string;
        reason: string;
    }
    | {
        kind: "destructive-scope";
        dataContext: string;
        recordName?: string;
        ids: string[];
        reason: string;
    }
    | {
        kind: "empty-fact-record-removal";
        recordName: string;
        tableName: string;
        expectedCount: 0;
        reason: string;
    }
    | {
        kind: "scoped-sequence-seed";
        id: string;
        dataContext: string;
        sequenceName: string;
        hostRecord: string;
        targetProperty: string;
        scopeSignature?: string;
        valuePath: string;
        aggregate: "max";
        mode: "max" | "replace";
        reason: string;
    }
    | {
        kind: "scoped-sequence-no-seed";
        id: string;
        dataContext: string;
        sequenceName: string;
        hostRecord: string;
        targetProperty: string;
        scopeSignature?: string;
        expectedHostCount: 0;
        reason: string;
    }
    | ConstraintRemovalReview;

/**
 * 删除或改定义一条已声明的保证（UniqueConstraint / NonNullConstraint / Entity.identity）
 * 需要显式批准。批准固定被删除的物理对象：表、物理名与数据库目录给出的定义文本；
 * 审阅后数据库中的对象发生变化，批准即失效。
 */
export type ConstraintRemovalReview = {
    kind: "constraint-removal";
    tableName: string;
    physicalName: string;
    constraintKind: ManagedConstraintKind;
    previousDefinition: string;
    recordName?: string;
    constraintName?: string;
    reason: string;
};

export type MigrationDecision =
    | {
        kind: "computation";
        id: string;
        dataContext: string;
        decision: "changed" | "unchanged" | "state-only" | "unrebuildable";
        reason: string;
    }
    | {
        kind: "computation-takeover";
        dataContext: string;
        computationId: string;
        targetType: "property" | "entity" | "relation";
        previousAuthority: "fact";
        nextAuthority: "computation";
        oldDataStrategy: "discard-and-rebuild";
        expectedExistingCount: number;
        expectedHostCount?: number;
        destructiveScopeRef?: string;
        reason: string;
    }
    | {
        kind: "event-rebuild-handler";
        dataContext: string;
        handlerRef: string;
        reason: string;
    }
    | {
        // 对 requirement（kind: "state-graph-mapping"）的批准：mapping 的键必须恰好
        // 覆盖 requirement.removedStateNames（所有不再合法的旧名），value 是新图合法名
        // 或 null（映射到新初始态）。调度器据此对持久化 currentState 施加逐记录映射。
        kind: "state-graph-mapping";
        dataContext: string;
        mapping: Record<string, string | null>;
        reason: string;
    }
    | {
        kind: "async-completion-handler";
        dataContext: string;
        handlerRef: string;
        reason: string;
    }
    | {
        kind: "destructive-scope";
        dataContext: string;
        recordName?: string;
        ids: string[];
        reason: string;
    }
    | {
        kind: "empty-fact-record-removal";
        recordName: string;
        tableName: string;
        expectedCount: 0;
        reason: string;
    }
    | {
        kind: "rename-candidate-reviewed";
        from: string;
        to: string;
        decision: "not-accepted" | "accepted-for-future-primitive";
        reason: string;
    }
    | {
        kind: "scoped-sequence-seed";
        id: string;
        dataContext: string;
        sequenceName: string;
        hostRecord: string;
        targetProperty: string;
        scopeSignature?: string;
        valuePath: string;
        aggregate: "max";
        mode: "max" | "replace";
        reason: string;
    }
    | {
        kind: "scoped-sequence-no-seed";
        id: string;
        dataContext: string;
        sequenceName: string;
        hostRecord: string;
        targetProperty: string;
        scopeSignature?: string;
        expectedHostCount: 0;
        reason: string;
    }
    | ConstraintRemovalReview;

export type MigrationSafetyReview = {
    blockingChanges: StorageBlockingChange[];
    destructiveScopes: Array<{ dataContext: string; recordName?: string; ids?: string[]; count?: number; reason: string }>;
};

export type MigrationDiffFile = {
    kind: "interaqt-migration-diff";
    version: 2;
    status: "generated" | "approved";
    fromModelHash: string;
    toModelHash: string;
    generatedAt: string;
    generatorVersion: string;
    summary: MigrationDiffSummary;
    changes: MigrationChange[];
    requiredDecisions: MigrationDecisionRequirement[];
    decisions: MigrationDecision[];
    safety: MigrationSafetyReview;
    /**
     * Provisional read-compatibility classification at generation time (before decisions: a
     * changed existing computation counts as semantic). Informational only — migrate recomputes
     * it from the approved decisions and records the result in the manifest.
     */
    compatibility?: MigrationCompatibility;
};

export type GenerateMigrationDiffOptions = {
    includeFunctionText?: boolean;
    includeDestructiveScope?: boolean;
    /**
     * Reviewed `computation` decisions to estimate the destructive scope under; other decision
     * kinds are ignored. The scope is then the one migrate() checks for the same decisions: a
     * computation decided `unchanged` or `unrebuildable` starts no rebuild, so its dependents are
     * rebuilt only when something else they depend on is. A changed computation without a
     * decision is assumed to rebuild its output, which is also the assumption when this option
     * is absent.
     */
    decisions?: MigrationDecision[];
};

export type MigrationEventRebuildHandler = (context: {
    controller: Controller;
    dataContext: DataContext;
    record?: Record<string, unknown>;
    mutationEvent?: RecordMutationEvent;
}) => unknown | Promise<unknown>;

export type MigrationAsyncCompletionHandler = (context: {
    controller: Controller;
    dataContext: DataContext;
    record?: Record<string, unknown>;
    args: unknown;
    result: ComputationResultAsync;
}) => unknown | Promise<unknown>;

export type MigrationHandlers = {
    eventRebuild?: Record<string, MigrationEventRebuildHandler>;
    asyncCompletion?: Record<string, MigrationAsyncCompletionHandler>;
};

export type MigrationOptions = {
    dryRun?: boolean;
    approvedDiff?: MigrationDiffFile;
    handlers?: MigrationHandlers;
};

export type SetupOptions = {
    install?: boolean;
    migrate?: boolean | MigrationOptions;
    /**
     * Explicit N-1 override, object form only and only for attach (install not true, no
     * migrate). The primary path needs no option: a migration classified compatible records
     * `compatibleFrom: [previous modelHash]` in the manifest, and setup admits that code by
     * default (`manifestMode: 'declared-compatible'`). This option additionally admits stored
     * manifests whose modelHash is listed here (`manifestMode: 'accepted'`) — for databases
     * whose manifest carries no declaration (written by interaqt 4.12.x or earlier) or as a
     * deliberate operator override.
     *
     * At most 2 entries (the current release and the previous one); more is an error.
     * When the stored hash differs from the declared one, is not declared compatible by the
     * manifest, and is not listed here, setup throws the usual "Model manifest mismatch" error.
     * The text is exactly the 4.12.0 text when the manifest has no declaration and this list is
     * empty; otherwise it also lists the actual hash, the manifest's `compatibleFrom`, this
     * list, and the reasons the migration was classified incompatible.
     *
     * Read compatibility only: an accepted hash means the current code may read a database
     * whose schema is a superset of what it maps to (see `requireSchemaSuperset`). Passing the
     * superset check does not make writes safe. Not checked and not guaranteed:
     * - A fact property the newer model added has no database-level DEFAULT, so rows this code
     *   inserts hold NULL there; when the newer release attaches again the hashes are equal and
     *   nothing backfills them.
     * - A computed property the newer model added is not maintained by this code while it runs.
     * - A computation the newer migration rebuilt keeps being maintained incrementally by this
     *   code with its old semantics.
     * Applications keep write compatibility through expand/contract releases.
     *
     * Constraint objects: an extra constraint the newer model installed on a table this code
     * uses (for example a UniqueConstraint or NonNullConstraint) can reject this code's writes,
     * so it counts as incompatible — reported by the superset check, and by the attach-time
     * constraint reconciliation when the superset check is skipped.
     */
    acceptModelHashes?: string[];
    /**
     * Default true. Consulted only when the stored modelHash differs from the declared one
     * and is admitted (declared compatible by the manifest, or listed in `acceptModelHashes`).
     * Before attaching, setup refuses to start
     * (`SchemaSupersetError`, `details.violations` listing each problem) when
     * - the database's manifest model lacks, moves, or retypes a record or attribute the
     *   current model maps to (the migration planner's blocking-change rules, declared model
     *   as "old", database model as "new"), or
     * - the live database catalog lacks a table or column the current model maps to, types a
     *   column incompatibly, or holds a constraint object that differs from the declared ones.
     * `false` skips this check and trusts the declaration; attach-time constraint
     * reconciliation still runs.
     */
    requireSchemaSuperset?: boolean;
};

export type ComputationManifest = {
    id: string;
    identity: MigrationIdentity;
    type: string;
    dataContext: string;
    outputRecord?: string;
    outputProperty?: string;
    deps: Array<{ type: string; source?: string; phase?: unknown; attributeQuery?: unknown }>;
    eventDeps: Array<{ recordName: string; type: string; phase?: unknown }>;
    stateKeys: string[];
    boundStates: BoundStateManifest[];
    asyncReturn: boolean;
    owner?: "exclusive" | "shared" | "unknown";
    ownershipProof?: {
        kind: "computed-output";
        owner: "exclusive";
        ownerComputationId: string;
        dataContext: string;
        outputRecord: string;
    };
    outputSignature: string;
    stateSignature: string;
    structuralSignature: string;
    argsSignature: string;
    /**
     * StateMachine state graph (node names + initial state name), present only
     * on StateMachine-typed computations. This is diff-detection input, NOT
     * signature input: it is excluded from modelHash (hashComputations strips
     * it, like functionSignature.text) so deployed modelHash values stay
     * stable. Persisted StateMachine `currentState` values are constrained
     * facts — when the node set changes, migration must map them explicitly
     * (state-graph-mapping decision) instead of silently leaving stale names.
     */
    stateGraph?: {
        nodeNames: string[];
        initialStateName: string;
    };
    functionSignature?: ComputationFunctionSignature;
    allocation?: {
        kind: "scoped-sequence";
        timing: "post-create-pre-commit";
        rebuildable: false;
        sequenceName: string;
        scope: unknown[];
        initialValue: number;
        step: number;
        allowManualValue: boolean;
        initializeFrom?: unknown;
    };
    allocationSignature?: string;
    scopeSignature?: string;
    signature: string;
};

export type BoundStateManifest = {
    key: string;
    scope: "global" | "record";
    hostRecord?: string;
    defaultSignature: string;
    valueType?: string;
};

/**
 * A migration's read-compatibility classification (one2x-ai/mesh#2826): whether code built for
 * `fromModelHash` can keep reading the database after the migration. Computed from the approved
 * diff when migrate runs; generateMigrationDiff reports a provisional one before decisions exist.
 */
export type MigrationCompatibility = {
    fromModelHash: string;
    compatible: boolean;
    /** Why the migration is not compatible; empty when compatible. */
    reasons: string[];
};

export type MigrationManifest = {
    version: 2;
    frameworkVersion: string;
    modelHash: string;
    /**
     * Model hashes whose code may attach to this database without migrating it, declared by the
     * migration that wrote this manifest: `[previous modelHash]` when that migration was
     * classified compatible, `[]` when it was not. Absent on manifests written by install,
     * createMigrationBaseline, or interaqt 4.12.x and earlier — setup then requires strict
     * equality. Not part of modelHash. setup() honors it by default, subject to the schema
     * superset check (see SetupOptions).
     */
    compatibleFrom?: string[];
    /** The classification of the migration that wrote this manifest, kept for diagnostics. */
    compatibility?: MigrationCompatibility;
    records: Array<{
        id: string;
        identity: MigrationIdentity;
        name: string;
        kind: "entity" | "relation";
        properties: Array<{
            id: string;
            identity: MigrationIdentity;
            name: string;
            type: string;
            collection: boolean;
            computed: boolean;
            /**
             * Extended Property type parameters (e.g. vector dimensions).
             * Present only when Property.args !== undefined; participates in
             * modelHash and property change detection so args drift is never silent.
             */
            args?: object;
        }>;
        /**
         * Entity retention declaration (absent / forever / cap / ttl).
         * Included so retention policy changes participate in modelHash.
         */
        retention?: unknown;
        /**
         * Entity application identity declaration (absent / { name, properties }).
         * Named applicationIdentity so it does not overwrite MigrationIdentity `identity`.
         * Included so identity changes participate in modelHash.
         */
        applicationIdentity?: unknown;
    }>;
    relations: Array<{
        id: string;
        identity: MigrationIdentity;
        name: string;
        source: string;
        target: string;
        sourceProperty?: string;
        targetProperty?: string;
        type: string;
    }>;
    dictionaries: Array<{
        id: string;
        identity: MigrationIdentity;
        name: string;
        type: string;
        collection: boolean;
        computed: boolean;
        /**
         * Dictionary declaration args (metadata only — Dictionary remains JSON KV).
         * Present only when Dictionary.args !== undefined; logical signature only.
         */
        args?: object;
    }>;
    computations: ComputationManifest[];
    sequences: ScopedSequenceDeclarationManifest[];
    storage: StorageSchemaMetadata;
};

export type AdditiveDDLOperation = {
    kind: "create-table" | "add-column" | "create-constraint" | "annotate-constraint" | "verify";
    sql?: string;
    tableName?: string;
    columnName?: string;
    logicalPath?: string;
    description: string;
};

export type DestructiveCleanupOperation = {
    kind: "drop-empty-fact-table";
    tableName: string;
    logicalPath: string;
    description: string;
    precondition: {
        kind: "empty-table";
        recordName: string;
        expectedCount: 0;
    };
};

/**
 * 删除已安装的框架约束对象（声明删除、改定义的旧对象、无法核对定义而重建的对象）。
 * 在迁移重算事务开始时、重算之前执行：放宽后的约束必须在重算写入之前生效。
 */
export type ConstraintCleanupOperation = {
    kind: "drop-constraint";
    sql: string;
    tableName: string;
    logicalPath: string;
    description: string;
};

export type MigrationDDLOperation = AdditiveDDLOperation | DestructiveCleanupOperation | ConstraintCleanupOperation;

/** 约束对账给审阅面的一条变化（由 schema plan 产出，buildMigrationDiff 列入 diff）。 */
export type MigrationConstraintChange = {
    changeType: "added" | "removed" | "changed";
    constraintKind: ManagedConstraintKind;
    tableName: string;
    physicalName: string;
    recordName?: string;
    constraintName?: string;
    previousDefinition?: string;
    nextDefinition?: string;
    requiresApproval: boolean;
    reason: string;
    /** The catalog reconciliation status behind the change; 'undecidable' means a rebuild of an unchanged declaration. */
    reconciliation?: "missing" | "extra" | "different" | "undecidable";
};

export type StorageBlockingChange = {
    kind: "physical-path-move" | "unsupported-destructive-schema-change" | "unrebuildable-computation" | "destructive-computed-output" | "async-computation";
    logicalPath: string;
    oldPhysicalPath?: string;
    newPhysicalPath?: string;
    reason: string;
};

export type MigrationSchemaPlan = {
    schema: StorageSchemaMetadata;
    preRecomputeDDL: AdditiveDDLOperation[];
    /** Runs inside the migration transaction before recompute. */
    constraintCleanupDDL: ConstraintCleanupOperation[];
    postRecomputeDDL: MigrationDDLOperation[];
    verificationDDL: AdditiveDDLOperation[];
    constraintChanges: MigrationConstraintChange[];
    blockingChanges: StorageBlockingChange[];
    internal?: unknown;
};

export type MigrationPhase = "pending" | "schema-applied" | "computation-applied" | "constraints-applied" | "manifest-written" | "succeeded" | "failed";

export type MigrationRunState = {
    id: string;
    phase: MigrationPhase;
};

export type ComputationRebuildItem = {
    computationId: string;
    dataContext: string;
    rebuildState: boolean;
    rebuildOutput: boolean;
    propagateOutputEvents: boolean;
    isSeed: boolean;
};

export type MigrationPlan = {
    mode: "compute";
    dryRun: boolean;
    changedComputations: ComputationManifest[];
    rebuildPlan: ComputationRebuildItem[];
    scopedSequenceSeedOperations: ScopedSequenceSeedOperation[];
    scopedSequenceNoSeedOperations: ScopedSequenceNoSeedOperation[];
    factPropertyBackfills: FactPropertyBackfill[];
    schemaPlan?: Omit<MigrationSchemaPlan, "internal">;
    blockingChanges: string[];
    deletionScope: Array<{ dataContext: string; recordName?: string; ids?: string[]; count?: number; reason: string }>;
    approvedDiffHash?: string;
    /** The classification recorded in the manifest this migration writes. */
    compatibility?: MigrationCompatibility;
};

export type FactPropertyBackfill = {
    recordName: string;
    propertyName: string;
};

export type ScopedSequenceSeedOperation = {
    id: string;
    dataContext: string;
    sequenceName: string;
    hostRecord: string;
    targetProperty: string;
    scopeSignature?: string;
    valuePath: string;
    aggregate: "max";
    mode: "max" | "replace";
    reason: string;
};

export type ScopedSequenceNoSeedOperation = {
    id: string;
    dataContext: string;
    sequenceName: string;
    hostRecord: string;
    targetProperty: string;
    scopeSignature?: string;
    expectedHostCount: 0;
    reason: string;
};

function hash(value: unknown) {
    return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function hashMigrationDiff(diff: MigrationDiffFile) {
    return hash(diff);
}

// Date/Set/Map/RegExp 的规范编码（r26 遗留收口）：此前这些类型经对象分支坍缩为 `{}`——
//  改一个 trigger 模式里的 Date 字面量对签名不可见，迁移静默跳过。带标签字符串/结构保持
//  可区分且跨进程稳定（Set 成员、Map 条目按规范化 JSON 排序，与声明顺序无关）。
function encodeExoticValue(value: object): unknown | undefined {
    if (value instanceof Date) {
        return `[Date:${Number.isNaN(value.getTime()) ? "NaN" : value.toISOString()}]`;
    }
    if (value instanceof RegExp) {
        return `[RegExp:${value.toString()}]`;
    }
    if (value instanceof Set) {
        return { "[Set]": [...value].map(item => stableStringify(item)).sort() };
    }
    if (value instanceof Map) {
        return { "[Map]": [...value.entries()].map(([key, item]) => [stableStringify(key), stableStringify(item)] as const).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) };
    }
    return undefined;
}

function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") {
        if (typeof value === "function") return "[Function]";
        // r24：JSON.stringify(undefined) 返回 undefined（非字符串），模板拼接成非法片段
        //  `"key":undefined`；NaN/±Infinity 全部坍缩为 "null"（与真 null 碰撞签名）。
        //  undefined 在对象分支已按「键缺席」跳过（见下），这里兜底独立出现的场景；
        //  非有限数字用带标签的字符串保持可区分。
        if (value === undefined) return '"[undefined]"';
        if (typeof value === "number" && !Number.isFinite(value)) return `"[${String(value)}]"`;
        return JSON.stringify(value);
    }
    const exotic = encodeExoticValue(value);
    if (exotic !== undefined) return stableStringify(exotic);
    if (Array.isArray(value)) {
        return `[${value.map(stableStringify).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    // 显式 undefined 键与键缺席按 JSON 语义等价（JSON.stringify({a:undefined}) === '{}'）；
    //  否则同一声明的两种自然书写（`match: maybeUndefined` vs 不写 match）产生不同签名。
    return `{${Object.keys(record).sort().filter(key => record[key] !== undefined).map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

function identityKey(identity: MigrationIdentity) {
    return identity.namePath;
}

function createIdentity(kind: MigrationIdentity["kind"], namePath: string, uuid?: string): MigrationIdentity {
    return {
        key: namePath,
        kind,
        namePath,
        uuid,
    };
}

function stripIdentityUUID<T>(value: T): T {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(item => stripIdentityUUID(item)) as T;
    const record = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
        if (key === "uuid" && "kind" in record && "namePath" in record && "key" in record) continue;
        output[key] = stripIdentityUUID(record[key]);
    }
    return output as T;
}

function assertUniqueIdentities(identities: MigrationIdentity[]) {
    const seen = new Map<string, MigrationIdentity>();
    for (const identity of identities) {
        const key = `${identity.kind}:${identity.namePath}`;
        const existing = seen.get(key);
        if (existing) {
            throw new AmbiguousComputationSignatureError(`Migration identity is ambiguous for ${identity.namePath}`);
        }
        seen.set(key, identity);
    }
}

export function dataContextPath(dataContext: DataContext): string {
    if (dataContext.type === "property") {
        return `property:${dataContext.host.name}.${dataContext.id.name}`;
    }
    return `${dataContext.type}:${dataContext.id.name}`;
}

// Migration identity must never depend on class names: minifiers rewrite them,
// which would make computation ids differ between builds of the same code.
// Only explicitly declared names are accepted; anything else fails fast.
function computationSemanticType(computation: { constructor?: { computationType?: { displayName?: string; name?: string }; displayName?: string; name?: string }; args: { _type?: string; constructor?: { displayName?: string; name?: string } }; dataContext?: DataContext }) {
    const semanticType = computation.constructor?.computationType?.displayName ||
        computation.args._type ||
        computation.args.constructor?.displayName ||
        computation.constructor?.displayName;
    if (!semanticType) {
        const contextHint = computation.dataContext ? ` for ${dataContextPath(computation.dataContext)}` : "";
        throw new AmbiguousComputationSignatureError(
            `Cannot derive a stable migration identity${contextHint}: the computation type must declare an explicit name. ` +
            `Set a static 'displayName' on the computation type (or handle class), or an '_type' string on the computation args. ` +
            `Class names are not accepted because minified builds rewrite them.`,
        );
    }
    return semanticType;
}

export function computationManifestId(computation: { constructor?: { computationType?: { displayName?: string; name?: string }; displayName?: string; name?: string }; args: { uuid?: string; _type?: string; constructor?: { displayName?: string; name?: string } }; dataContext: DataContext }) {
    return `computation:${dataContextPath(computation.dataContext)}:${computationSemanticType(computation)}`;
}

function createScopedSequenceSeedRequirement(computation: ComputationManifest): Extract<MigrationDecisionRequirement, { kind: "scoped-sequence-seed" }> | undefined {
    if (computation.allocation?.kind !== "scoped-sequence" || !computation.allocation.initializeFrom) return undefined;
    const initializer = computation.allocation.initializeFrom as {
        record?: unknown;
        valuePath?: unknown;
        aggregate?: unknown;
    };
    const propertyPath = computation.dataContext.startsWith("property:") ? computation.dataContext.slice("property:".length) : "";
    const lastDot = propertyPath.lastIndexOf(".");
    return {
        kind: "scoped-sequence-seed",
        id: computation.id,
        dataContext: computation.dataContext,
        sequenceName: computation.allocation.sequenceName,
        hostRecord: computation.outputRecord || (lastDot >= 0 ? propertyPath.slice(0, lastDot) : ""),
        targetProperty: computation.outputProperty || (lastDot >= 0 ? propertyPath.slice(lastDot + 1) : ""),
        scopeSignature: computation.scopeSignature,
        valuePath: String(initializer.valuePath),
        aggregate: "max",
        mode: "max",
        reason: `ScopedSequence ${computation.allocation.sequenceName} requires explicit approval to seed sequence state from ${String(initializer.record)}.${String(initializer.valuePath)}`,
    };
}

function scopedSequenceHostAndProperty(computation: ComputationManifest) {
    const propertyPath = computation.dataContext.startsWith("property:") ? computation.dataContext.slice("property:".length) : "";
    const lastDot = propertyPath.lastIndexOf(".");
    return {
        hostRecord: computation.outputRecord || (lastDot >= 0 ? propertyPath.slice(0, lastDot) : ""),
        targetProperty: computation.outputProperty || (lastDot >= 0 ? propertyPath.slice(lastDot + 1) : ""),
    };
}

function createScopedSequenceNoSeedRequirement(
    computation: ComputationManifest,
): Extract<MigrationDecisionRequirement, { kind: "scoped-sequence-no-seed" }> | undefined {
    if (computation.allocation?.kind !== "scoped-sequence" || computation.allocation.initializeFrom) return undefined;
    const { hostRecord, targetProperty } = scopedSequenceHostAndProperty(computation);
    if (!hostRecord || !targetProperty) return undefined;
    return {
        kind: "scoped-sequence-no-seed",
        id: computation.id,
        dataContext: computation.dataContext,
        sequenceName: computation.allocation.sequenceName,
        hostRecord,
        targetProperty,
        scopeSignature: computation.scopeSignature,
        expectedHostCount: 0,
        reason: `ScopedSequence ${computation.allocation.sequenceName} has no initializeFrom; approve only because host record ${hostRecord} is empty`,
    };
}

function createScopedSequenceDeclarationManifests(computations: ComputationManifest[]): ScopedSequenceDeclarationManifest[] {
    return computations
        .filter(computation => computation.allocation?.kind === "scoped-sequence")
        .map(computation => {
            const { hostRecord, targetProperty } = scopedSequenceHostAndProperty(computation);
            return {
                computationId: computation.id,
                hostRecord,
                property: targetProperty,
                sequenceName: computation.allocation!.sequenceName,
                scopeSignature: computation.scopeSignature,
                allocationSignature: computation.allocationSignature,
            };
        });
}

function serializeDataDeps(computation: Partial<DataBasedComputation>) {
    return Object.entries(computation.dataDeps || {}).map(([name, dep]) => {
        if (dep.type === "records") {
            return {
                name,
                type: dep.type,
                source: dep.source.name,
                match: dep.match,
                modifier: dep.modifier,
                attributeQuery: dep.attributeQuery,
                phase: dep.phase,
            };
        }
        if (dep.type === "global") {
            return {
                name,
                type: dep.type,
                source: dep.source.name,
                phase: dep.phase,
            };
        }
        return { name, ...dep };
    });
}

function serializeEventDeps(computation: Partial<EventBasedComputation>) {
    return Object.values(computation.eventDeps || {}).map(dep => ({
        recordName: dep.recordName,
        type: dep.type,
        phase: dep.phase,
    }));
}

function serializeState(computation: Computation): BoundStateManifest[] {
    return Object.values(computation.state || {}).map(state => {
        const isRecordState = "record" in state;
        const defaultValue = (state as RecordBoundState<unknown> | GlobalBoundState<unknown>).defaultValue;
        // CAUTION 函数型 defaultValue 不能折叠成常量 "[Function]"：那样任何函数变更都不会进入
        //  stateSignature/modelHash，state-only 迁移会带着错误初始状态静默放行。用函数文本哈希区分。
        const defaultSignature = typeof defaultValue === "function"
            ? `[Function:${hash(String(defaultValue))}]`
            : stableStringify(defaultValue);
        return {
            key: state.key,
            scope: isRecordState ? "record" : "global",
            hostRecord: isRecordState ? (state as RecordBoundState<unknown>).record : undefined,
            defaultSignature,
            valueType: typeof defaultValue,
        };
    });
}

// Model-graph references must not be traversed when collecting a computation's
// own functions: they carry their own computations and would explode the walk
// into the whole model.
const MODEL_REFERENCE_TYPES = ["Entity", "Relation", "Property", "Dictionary"];
// StateNode/StateTransfer belong to the computation itself, but their
// `current`/`next`/`trigger` fields reference other model objects. Only their
// own function-valued fields define the computation's semantics.
const OWN_FUNCTION_FIELDS: Record<string, readonly string[]> = {
    StateNode: ["computeValue"],
    StateTransfer: ["computeTarget"],
};

function hasFunctionDeep(value: unknown, seen = new WeakSet<object>(), isRoot = true): boolean {
    if (typeof value === "function") return true;
    if (value === null || typeof value !== "object") return false;
    if (seen.has(value)) return false;
    seen.add(value);
    const record = value as Record<string, unknown>;
    if (!isRoot && typeof record._type === "string") {
        if (MODEL_REFERENCE_TYPES.includes(record._type)) return false;
        const ownFunctionFields = OWN_FUNCTION_FIELDS[record._type];
        if (ownFunctionFields) return ownFunctionFields.some(field => typeof record[field] === "function");
    }
    if (Array.isArray(value)) return value.some(item => hasFunctionDeep(item, seen, false));
    return Object.values(record).some(item => hasFunctionDeep(item, seen, false));
}

function collectFunctionText(value: unknown, path = "args", seen = new WeakSet<object>()): Array<{ path: string; text: string }> {
    if (typeof value === "function") {
        return [{ path, text: value.toString() }];
    }
    if (value === null || typeof value !== "object") return [];
    if (seen.has(value)) return [];
    seen.add(value);
    const record = value as Record<string, unknown>;
    if (typeof record._type === "string") {
        if (MODEL_REFERENCE_TYPES.includes(record._type)) return [];
        const ownFunctionFields = OWN_FUNCTION_FIELDS[record._type];
        if (ownFunctionFields) {
            return ownFunctionFields
                .filter(field => typeof record[field] === "function")
                .map(field => ({ path: `${path}.${field}`, text: (record[field] as Function).toString() }));
        }
    }
    if (Array.isArray(value)) {
        return value.flatMap((item, index) => collectFunctionText(item, `${path}[${index}]`, seen));
    }
    return Object.keys(record).sort().flatMap(key => collectFunctionText(record[key], `${path}.${key}`, seen));
}

function createFunctionSignature(args: Record<string, unknown>, includeText = false): ComputationFunctionSignature | undefined {
    const functions = collectFunctionText(args);
    if (!functions.length && !hasFunctionDeep(args)) return undefined;
    return {
        hasFunction: functions.length > 0,
        hash: hash(functions.map(item => ({ path: item.path, text: item.text }))),
        text: includeText ? functions.map(item => `// ${item.path}\n${item.text}`).join("\n\n") : undefined,
        callbackPaths: functions.map(item => item.path),
    };
}

// 实例级字段：逐进程随机（uuid）或纯注册用途，进签名会让未变更的模型被误判为变更。
const INSTANCE_ONLY_ARG_FIELDS = new Set(["uuid", "_type", "_options"]);

/**
 * 计算语义的"普通值参数"规范化（argsSignature 的输入）。
 *
 * functionSignature 覆盖了回调函数体、deps/eventDeps 覆盖了数据/事件依赖的
 * recordName/type/attributeQuery，但除此之外的普通值参数此前不进入任何签名：
 * StateMachine 的 trigger.keys / trigger.record 模式与状态图拓扑（current/next）、
 * Every 的 notEmpty、Transform eventDeps 的 record 模式、Count 的 direction 等。
 * 改这些参数会改变存量数据的语义，而迁移零感知——静默放行是对「审阅即契约」的破坏。
 *
 * 规范化规则：
 *  - 函数 → 位置标记 `[Function]`（不含文本哈希！函数文本由 functionSignature 单独覆盖，
 *    进入 signature 而不进入 structuralSignature——函数文本变更必须走 "possibly-changed"/
 *    state-only 分类，混入这里会把 createState 等状态函数的文本变化误判为结构变更）；
 *  - 模型引用（Entity/Relation/Property/Dictionary）→ `[<type>:<name>]`：身份已由
 *    deps/dataContext 覆盖，深入遍历会把整个模型图卷进来（含循环）；
 *  - 其他 klass 实例（StateNode/StateTransfer/BoolExp 节点等）→ 遍历其自有语义字段；
 *  - uuid/_type/_options 一律剔除（uuid 逐进程随机）；
 *  - 对象键排序 + 循环守卫，保证跨进程稳定。
 */
function canonicalizeArgsForSignature(value: unknown, seen = new WeakSet<object>()): unknown {
    if (typeof value === "function") return "[Function]";
    if (value === null || typeof value !== "object") {
        // r24：非有限数字此前经 stableStringify 坍缩为 "null"（NaN 与 null 同签名）；
        //  规范化为带标签字符串保持可区分。undefined 键在对象分支按「缺席」跳过。
        if (typeof value === "number" && !Number.isFinite(value)) return `[${String(value)}]`;
        return value;
    }
    // Date/Set/Map/RegExp（r26）：此前坍缩为 `{}`，值变更对签名不可见。
    const exotic = encodeExoticValue(value);
    if (exotic !== undefined) return exotic;
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    if (Array.isArray(value)) return value.map(item => canonicalizeArgsForSignature(item, seen));
    const record = value as Record<string, unknown>;
    if (typeof record._type === "string" && MODEL_REFERENCE_TYPES.includes(record._type)) {
        return `[${record._type}:${(record as { name?: unknown }).name ?? ""}]`;
    }
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
        if (INSTANCE_ONLY_ARG_FIELDS.has(key)) continue;
        // 显式 undefined 与键缺席等价（`match: maybeUndefined` 是最常见的意外形态）：
        //  两者必须产生同一签名，否则同一语义的声明会被判为计算变更。
        if (record[key] === undefined) continue;
        output[key] = canonicalizeArgsForSignature(record[key], seen);
    }
    return output;
}

function createArgsSignature(args: Record<string, unknown>): string {
    return hash(canonicalizeArgsForSignature(args));
}

// StateMachine 的持久化 currentState 受状态图约束（合法值集合 = states[].name）。
// manifest 层为 diff 检测保留节点集合与初始态名；该字段不进入任何签名（见
// hashComputations 的显式排除）。提取自活 handle 的 args（StateNode.name /
// args.initialState.name），Custom 等其它类型不填充——它们的 bound state 值域是
// 应用语义，框架不解释（设计 §3.1 的界定）。
function createStateGraphManifest(computation: Computation): ComputationManifest["stateGraph"] | undefined {
    const args = computation.args as Record<string, unknown> | undefined;
    const semanticType = computation.constructor
        ? (computation.constructor as unknown as { computationType?: { displayName?: string } }).computationType?.displayName
        : undefined;
    if (semanticType !== "StateMachine" && args?._type !== "StateMachine") return undefined;
    const states = args?.states as unknown[] | undefined;
    const initialState = args?.initialState as { name?: unknown } | undefined;
    const nodeNames = (states || []).map(node => (node as { name?: unknown } | null)?.name).filter((name): name is string => typeof name === "string");
    const initialStateName = initialState?.name;
    if (!nodeNames.length || typeof initialStateName !== "string") return undefined;
    return { nodeNames, initialStateName };
}

function createComputationManifest(computation: Computation, includeFunctionText = false): ComputationManifest {
    const args = computation.args as Record<string, unknown>;
    const deps = serializeDataDeps(computation as Partial<DataBasedComputation>);
    const eventDeps = serializeEventDeps(computation as Partial<EventBasedComputation>);
    const boundStates = serializeState(computation);
    const stateKeys = boundStates.map(state => state.key);
    const id = computationManifestId(computation);
    const dataContext = dataContextPath(computation.dataContext);
    const outputRecord = computation.dataContext.type === "entity" || computation.dataContext.type === "relation" ? computation.dataContext.id.name : undefined;
    const type = computationSemanticType(computation);
    const identity = createIdentity("computation", id, computation.args.uuid);
    const functionSignature = createFunctionSignature(args, includeFunctionText);
    const argsSignature = createArgsSignature(args);
    const { allocation, scopeSignature, allocationSignature } = createScopedSequenceSignatures(args);
    const outputSignature = hash({
        type,
        dataContext,
        dataDeps: deps,
        eventDeps,
        allocationSignature,
        hasCompute: typeof (computation as DataBasedComputation).compute === "function",
        hasIncrementalCompute: typeof computation.incrementalCompute === "function",
        hasIncrementalPatchCompute: typeof computation.incrementalPatchCompute === "function",
    });
    const stateSignature = hash({ stateKeys, boundStates });
    const structuralSignature = hash({
        type,
        dataContext,
        outputRecord,
        outputProperty: computation.dataContext.type === "property" ? computation.dataContext.id.name : undefined,
        deps,
        eventDeps,
        allocationSignature,
        // 普通值参数（trigger 模式、状态图拓扑、notEmpty、direction 等）的规范化签名，
        // 见 canonicalizeArgsForSignature。缺失时改这些参数迁移零感知（存量数据静默陈旧）。
        argsSignature,
        callbackPaths: functionSignature?.callbackPaths || [],
        hasFunction: functionSignature?.hasFunction === true,
        hasCompute: typeof (computation as DataBasedComputation).compute === "function",
        hasIncrementalCompute: typeof computation.incrementalCompute === "function",
        hasIncrementalPatchCompute: typeof computation.incrementalPatchCompute === "function",
    });
    const signature = hash({ structuralSignature, stateSignature, functionHash: functionSignature?.hash, allocationSignature });

    return {
        id,
        identity,
        type,
        dataContext,
        outputRecord,
        outputProperty: computation.dataContext.type === "property" ? computation.dataContext.id.name : undefined,
        deps: deps.map(dep => ({ type: String(dep.type), source: (dep as { source?: string }).source, phase: (dep as { phase?: unknown }).phase, attributeQuery: (dep as { attributeQuery?: unknown }).attributeQuery })),
        eventDeps,
        stateKeys,
        boundStates,
        asyncReturn: typeof (computation as DataBasedComputation).asyncReturn === "function",
        owner: computation.dataContext.type === "entity" || computation.dataContext.type === "relation" ? "exclusive" : undefined,
        ownershipProof: outputRecord ? {
            kind: "computed-output",
            owner: "exclusive",
            ownerComputationId: id,
            dataContext,
            outputRecord,
        } : undefined,
        outputSignature,
        stateSignature,
        structuralSignature,
        argsSignature,
        stateGraph: createStateGraphManifest(computation),
        functionSignature,
        allocation,
        allocationSignature,
        scopeSignature,
        signature,
    };
}

/**
 * Property/Dictionary.args for migration logical signatures.
 * Omitted when undefined so absent vs present stays distinguishable via key presence
 * (stableStringify already drops undefined-valued keys).
 * Deep-stable comparison uses isEqualValue / stableStringify elsewhere.
 */
function migrationDeclarationArgs(args: unknown): object | undefined {
    if (args === undefined) return undefined;
    // Callers only pass plain objects from Klass create; still reject non-objects
    // so accidental functions never enter modelHash.
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        throw new MigrationError(`Migration declaration args must be a plain object when present`);
    }
    return args as object;
}

export function createMigrationManifest(controller: Controller, storageSchema: StorageSchemaMetadata = controller.system.storage.schema, options: { includeFunctionText?: boolean } = {}): MigrationManifest {
    const records = [
        ...controller.entities.map(entity => {
            const identity = createIdentity("entity", `entity:${entity.name}`, entity.uuid);
            return ({
            id: identityKey(identity),
            identity,
            name: entity.name,
            kind: "entity" as const,
            properties: (entity.properties || []).map(property => {
                const propertyIdentity = createIdentity("property", `property:${entity.name}.${property.name}`, property.uuid);
                const args = migrationDeclarationArgs((property as { args?: unknown }).args);
                return ({
                id: identityKey(propertyIdentity),
                identity: propertyIdentity,
                name: property.name,
                type: property.type,
                collection: property.collection === true,
                computed: !!property.computation,
                ...(args !== undefined ? { args } : {}),
            });
            }),
            // Minimal signature extension: retention policy is part of the entity declaration.
            // forever and omitted both mean "this mechanism does not delete"; include the
            // concrete object when present so mode/cap/ttl changes invalidate modelHash.
            ...(entity.retention !== undefined ? { retention: entity.retention } : {}),
            // Entity.identity cannot reuse the key `identity`: that field is the
            // MigrationIdentity of this record. Hash the application identity under
            // a sibling name so declaration changes still invalidate modelHash.
            ...(entity.identity !== undefined ? { applicationIdentity: entity.identity } : {}),
        });
        }),
        ...controller.relations.map(relation => {
            const identity = createIdentity("relation", `relation:${relation.name}`, relation.uuid);
            return ({
            id: identityKey(identity),
            identity,
            name: relation.name!,
            kind: "relation" as const,
            properties: (relation.properties || []).map(property => {
                const propertyIdentity = createIdentity("property", `property:${relation.name}.${property.name}`, property.uuid);
                const args = migrationDeclarationArgs((property as { args?: unknown }).args);
                return ({
                id: identityKey(propertyIdentity),
                identity: propertyIdentity,
                name: property.name,
                type: property.type,
                collection: property.collection === true,
                computed: !!property.computation,
                ...(args !== undefined ? { args } : {}),
            });
            }),
        });
        }),
    ];
    const relations = controller.relations.map(relation => {
        const identity = createIdentity("relation", `relation:${relation.name}`, relation.uuid);
        return ({
        id: identityKey(identity),
        identity,
        name: relation.name!,
        source: relation.source.name!,
        target: relation.target.name!,
        sourceProperty: relation.sourceProperty,
        targetProperty: relation.targetProperty,
        type: relation.type,
    });
    });
    const dictionaries = controller.dict.map(dictionary => {
        const identity = createIdentity("dictionary", `dictionary:${dictionary.name}`, dictionary.uuid);
        const args = migrationDeclarationArgs((dictionary as { args?: unknown }).args);
        return {
            id: identityKey(identity),
            identity,
            name: dictionary.name,
            type: dictionary.type,
            collection: dictionary.collection === true,
            computed: !!dictionary.computation,
            ...(args !== undefined ? { args } : {}),
        };
    });
    const computations = Array.from(controller.scheduler.computationsHandles.values())
        .map(computation => createComputationManifest(computation, options.includeFunctionText === true));
    const sequences = createScopedSequenceDeclarationManifests(computations);
    assertUniqueIdentities([
        ...records.flatMap(record => [record.identity, ...record.properties.map(property => property.identity)]),
        ...dictionaries.map(dictionary => dictionary.identity),
        ...computations.map(computation => computation.identity),
    ]);
    const hashComputations = computations.map(computation => ({
        ...computation,
        // stateGraph 是 diff 检测输入，不是签名输入：与 functionSignature.text 同一排除
        //  模式。填充与否不得影响 modelHash（否则升级后首次重新生成 manifest 会让全部
        //  未变更模型被判为变更）。
        stateGraph: undefined,
        functionSignature: computation.functionSignature ? {
            ...computation.functionSignature,
            text: undefined,
        } : undefined,
    }));
    const model = stripIdentityUUID({ records, relations, dictionaries, computations: hashComputations, sequences, storage: storageSchema });

    return {
        version: 2,
        frameworkVersion: MIGRATION_MANIFEST_GENERATOR_VERSION,
        modelHash: hash(model),
        records,
        relations,
        dictionaries,
        computations,
        sequences,
        storage: storageSchema,
    };
}

export function getChangedComputations(oldManifest: MigrationManifest, newManifest: MigrationManifest) {
    const oldById = new Map(oldManifest.computations.map(item => [item.id, item]));
    return newManifest.computations.filter(item => {
        const oldItem = oldById.get(item.id);
        return !oldItem || oldItem.signature !== item.signature;
    });
}

export type StateGraphChange = {
    removedStateNames: string[];
    addedStateNames: string[];
    previousInitialStateName: string;
    nextInitialStateName: string;
};

/**
 * 状态图节点集合比较（StateMachine 的迁移期映射合同触发面）。
 *
 * 旧侧 manifest 缺 stateGraph 字段（框架升级后的首次迁移，见 MIGRATION_MANIFEST_GENERATOR_VERSION
 * 注释）时定义为「不比较」：返回 undefined，不产生 renamed/removed/added 判定、不生成映射
 * 要求——防止把升级后首次迁移变成全体 StateMachine 的映射要求噪声。该残余暴露由迁移
 * 执行路径的合法性不变量兜住（宽口径扫描，M-04）。新侧没有 stateGraph（computation
 * 不再是 StateMachine）时同理不比较：类型变更由 structuralSignature/removed+added 覆盖。
 */
export function getStateGraphChange(previous: ComputationManifest | undefined, next: ComputationManifest): StateGraphChange | undefined {
    if (!previous?.stateGraph || !next.stateGraph) return undefined;
    const previousNames = new Set(previous.stateGraph.nodeNames);
    const nextNames = new Set(next.stateGraph.nodeNames);
    const removedStateNames = [...previousNames].filter(name => !nextNames.has(name)).sort();
    const addedStateNames = [...nextNames].filter(name => !previousNames.has(name)).sort();
    return {
        removedStateNames,
        addedStateNames,
        previousInitialStateName: previous.stateGraph.initialStateName,
        nextInitialStateName: next.stateGraph.initialStateName,
    };
}

/**
 * 状态图变化是否要求显式映射决策。初始态改名时旧初始名仍在合法集合中，但持久化语义上
 * 它对应的是「新的初始态」——bisect 判据：旧名集合 ∩ 新名集合的补集 ∪ {旧初始名（若改
 * 名）}。仅新增节点（无移除、初始态不变）不需要映射：既有持久化名仍全部合法。
 */
export function requiresStateGraphMapping(change: StateGraphChange): boolean {
    return change.removedStateNames.length > 0 || change.previousInitialStateName !== change.nextInitialStateName;
}

function createStateGraphMappingRequirement(computation: ComputationManifest, change: StateGraphChange): Extract<MigrationDecisionRequirement, { kind: "state-graph-mapping" }> {
    return {
        kind: "state-graph-mapping",
        dataContext: computation.dataContext,
        removedStateNames: change.removedStateNames,
        addedStateNames: change.addedStateNames,
        nextNodeNames: computation.stateGraph!.nodeNames,
        nextInitialStateName: change.nextInitialStateName,
        reason: `StateMachine state graph changed (removed: [${change.removedStateNames.join(", ")}], added: [${change.addedStateNames.join(", ")}], initialState: ${change.previousInitialStateName} -> ${change.nextInitialStateName}); persisted currentState names require an explicit mapping to the new graph`,
    };
}

// No backward compatibility: manifests written by a different generator version
// are rejected outright. Signature collection semantics differ between
// generators, so silently comparing or adopting them would hide real changes.
// The explicit recovery path is controller.createMigrationBaseline() after
// verifying that the current definitions match the existing schema.
export function assertManifestGeneratorCurrent(manifest: MigrationManifest) {
    if (manifest.frameworkVersion !== MIGRATION_MANIFEST_GENERATOR_VERSION) {
        throw new MigrationBaselineError(
            `Migration manifest was written by an incompatible interaqt manifest generator (found '${manifest.frameworkVersion}', expected '${MIGRATION_MANIFEST_GENERATOR_VERSION}'). ` +
            `Verify that the current definitions match the existing schema, then re-baseline with controller.createMigrationBaseline().`,
            { foundGeneratorVersion: manifest.frameworkVersion, expectedGeneratorVersion: MIGRATION_MANIFEST_GENERATOR_VERSION },
        );
    }
}

function requirementKey(requirement: MigrationDecisionRequirement) {
    if (requirement.kind === "computation") return `${requirement.kind}:${requirement.id}`;
    if (requirement.kind === "scoped-sequence-seed") return `${requirement.kind}:${requirement.id}`;
    if (requirement.kind === "scoped-sequence-no-seed") return `${requirement.kind}:${requirement.id}`;
    const recordName = requirement.kind === "destructive-scope" ? requirement.recordName || "" : "";
    if (requirement.kind === "empty-fact-record-removal") return `${requirement.kind}:${requirement.recordName}`;
    if (requirement.kind === "constraint-removal") return constraintRemovalKey(requirement);
    return `${requirement.kind}:${requirement.dataContext}:${recordName}`;
}

function decisionKey(decision: MigrationDecision) {
    if (decision.kind === "computation") return `${decision.kind}:${decision.id}`;
    if (decision.kind === "scoped-sequence-seed") return `${decision.kind}:${decision.id}`;
    if (decision.kind === "scoped-sequence-no-seed") return `${decision.kind}:${decision.id}`;
    if (decision.kind === "rename-candidate-reviewed") return `${decision.kind}:${decision.from}:${decision.to}`;
    const recordName = decision.kind === "destructive-scope" ? decision.recordName || "" : "";
    if (decision.kind === "empty-fact-record-removal") return `${decision.kind}:${decision.recordName}`;
    if (decision.kind === "constraint-removal") return constraintRemovalKey(decision);
    return `${decision.kind}:${decision.dataContext}:${recordName}`;
}

function constraintRemovalKey(review: ConstraintRemovalReview) {
    return `${review.kind}:${review.tableName}:${review.physicalName}:${review.previousDefinition}`;
}

function changeKey(change: MigrationChange) {
    if (change.kind === "computation") return `computation:${change.id}`;
    if (change.kind === "computation-takeover") return `computation-takeover:${change.dataContext}`;
    if (change.kind === "empty-fact-record-removal") return `empty-fact-record-removal:${change.recordName}`;
    if (change.kind === "dictionary") return `dictionary:${change.id}`;
    if (change.kind === "record") return `record:${change.id}`;
    if (change.kind === "property") return `property:${change.id}`;
    if (change.kind === "relation") return `relation:${change.id}`;
    if (change.kind === "constraint") return `constraint:${change.id}`;
    return `storage:${change.dataContext}`;
}

function hasDecision(diff: MigrationDiffFile | undefined, predicate: (decision: MigrationDecision) => boolean) {
    return (diff?.decisions || []).some(predicate);
}

function getDecision(diff: MigrationDiffFile | undefined, predicate: (decision: MigrationDecision) => boolean) {
    return (diff?.decisions || []).find(predicate);
}

function handlerForDecision<THandler>(handlers: Record<string, THandler> | undefined, handlerRef: string | undefined) {
    return handlerRef ? handlers?.[handlerRef] : undefined;
}

function getEventRebuildHandler(options: MigrationOptions | undefined, dataContext: string) {
    const decision = getDecision(options?.approvedDiff, item => item.kind === "event-rebuild-handler" && item.dataContext === dataContext) as Extract<MigrationDecision, { kind: "event-rebuild-handler" }> | undefined;
    return handlerForDecision(options?.handlers?.eventRebuild, decision?.handlerRef);
}

/**
 * 以 handle 的静态 computationType 判定「StateMachine 语义」——不猜测 Custom 等
 * createState 计算的状态语义（值域是应用语义，框架不解释）。
 */
function isStateMachineComputation(computation: Computation) {
    return (computation.constructor as { computationType?: { displayName?: string } }).computationType?.displayName === "StateMachine";
}

/**
 * 状态图映射决策的调度器侧读取：按 dataContext 取已批准的 state-graph-mapping 决策。
 * 仅当计算确实是 StateMachine（以其 handle 的 computationType 为准——不猜测 Custom 的
 * 状态语义）时才生效；映射施加时机以此决策的存在为触发面（机制 B 的计划项
 * rebuildState=false，标志触发面会漏掉它）。
 */
function getStateGraphMappingDecision(options: MigrationOptions | undefined, computation: Computation) {
    if (!isStateMachineComputation(computation)) return undefined;
    const decision = getDecision(options?.approvedDiff, item => item.kind === "state-graph-mapping" && item.dataContext === dataContextPath(computation.dataContext)) as Extract<MigrationDecision, { kind: "state-graph-mapping" }> | undefined;
    if (!decision) return decision;
    const nextInitialStateName = (computation as unknown as { initialState?: { name?: string } }).initialState?.name;
    if (!nextInitialStateName) return undefined;
    return { ...decision, nextInitialStateName };
}

/**
 * 状态所有权路由（设计 §3.2，机制 D 的收口）：compute handle 以静态声明
 * `ownsStateOnRebuild = true` 表明自己的全部 bound state 由输出重建路径拥有（Transform 的
 * sourceRecordId/transformIndex、聚合家族的聚合值/逐项贡献、RealTime 的时间戳）。
 * 迁移对这些计算不做「重置为默认值」——输出重建每次重写它们，重置要么冗余、要么破坏性
 * （Transform 的键坍缩）。StateMachine 的 currentState 不属于此类（持久化事实，走映射）；
 * Custom 的状态语义由应用自决（默认重置，M-02 已覆盖）。
 */
function stateOwnedByOutputPath(computation: Computation) {
    return (computation.constructor as { ownsStateOnRebuild?: boolean }).ownsStateOnRebuild === true;
}

function getAsyncCompletionHandler(options: MigrationOptions | undefined, dataContext: string) {
    const decision = getDecision(options?.approvedDiff, item => item.kind === "async-completion-handler" && item.dataContext === dataContext) as Extract<MigrationDecision, { kind: "async-completion-handler" }> | undefined;
    return handlerForDecision(options?.handlers?.asyncCompletion, decision?.handlerRef);
}

function computationDecision(diff: MigrationDiffFile, id: string) {
    return diff.decisions.find((decision): decision is Extract<MigrationDecision, { kind: "computation" }> =>
        decision.kind === "computation" && decision.id === id
    );
}

function takeoverDecision(diff: MigrationDiffFile | undefined, dataContext: string) {
    return diff?.decisions.find((decision): decision is Extract<MigrationDecision, { kind: "computation-takeover" }> =>
        decision.kind === "computation-takeover" && decision.dataContext === dataContext
    );
}

function isFactToComputationTakeover(previousManifest: MigrationManifest, nextManifest: MigrationManifest, computation: ComputationManifest) {
    const dataContext = computation.dataContext;
    if (dataContext.startsWith("property:")) {
        const match = dataContext.match(/^property:([^.]*)\.([^.]*)$/);
        if (!match) return false;
        const [, hostName, propertyName] = match;
        const oldRecord = previousManifest.records.find(record => record.name === hostName);
        const nextRecord = nextManifest.records.find(record => record.name === hostName);
        const oldProperty = oldRecord?.properties.find(property => property.name === propertyName);
        const nextProperty = nextRecord?.properties.find(property => property.name === propertyName);
        return oldProperty?.computed === false && nextProperty?.computed === true;
    }
    if (dataContext.startsWith("entity:") || dataContext.startsWith("relation:")) {
        const [targetType, recordName] = dataContext.split(":") as ["entity" | "relation", string];
        const oldRecord = previousManifest.records.find(record => record.kind === targetType && record.name === recordName);
        const nextRecord = nextManifest.records.find(record => record.kind === targetType && record.name === recordName);
        if (!oldRecord || !nextRecord) return false;
        const oldComputedOwner = previousManifest.computations.some(item => item.dataContext === dataContext);
        const nextComputedOwner = nextManifest.computations.some(item =>
            item.id === computation.id &&
            item.dataContext === dataContext &&
            item.ownershipProof?.kind === "computed-output"
        );
        return !oldComputedOwner && nextComputedOwner;
    }
    return false;
}

function takeoverTargetType(dataContext: string): "property" | "entity" | "relation" {
    if (dataContext.startsWith("property:")) return "property";
    if (dataContext.startsWith("entity:")) return "entity";
    return "relation";
}

type MigrationReadHandle = Pick<EntityQueryHandle, "find" | "findOne">;

function dbQuery(controller: Controller) {
    return (controller.system.storage as unknown as { db?: { query?: Function } }).db ||
        (controller.system as unknown as { db?: { query?: Function } }).db;
}

async function readStorageRecordCount(controller: Controller, tableName: string) {
    const db = dbQuery(controller);
    if (typeof db?.query !== "function") {
        throw new MigrationError(`Cannot verify empty fact record removal because database query is unavailable for table ${tableName}`);
    }
    const rows = await db.query(`SELECT COUNT(*) AS ${quoteIdentifier("count", getSchemaDialect(db as never))} FROM ${quoteIdentifier(tableName, getSchemaDialect(db as never))}`, []);
    const count = (rows[0] as { count?: number | string | bigint } | undefined)?.count ?? 0;
    return Number(count);
}

async function readOldStorageRecordCount(controller: Controller, previousManifest: MigrationManifest, recordName: string) {
    const oldRecord = previousManifest.storage.records.find(record => record.recordName === recordName);
    if (!oldRecord?.tableName) {
        throw new MigrationError(`Cannot find old storage record for empty fact record removal: ${recordName}`);
    }
    return readStorageRecordCount(controller, oldRecord.tableName);
}

function canReviewEmptyFactRecordRemoval(previousManifest: MigrationManifest, nextManifest: MigrationManifest, recordName: string) {
    const oldRecord = previousManifest.storage.records.find(record => record.recordName === recordName);
    if (!oldRecord?.tableName || oldRecord.isFiltered) return false;
    const oldTableRecords = previousManifest.storage.records.filter(record => record.tableName === oldRecord.tableName);
    const newTableRecords = nextManifest.storage.records.filter(record => record.tableName === oldRecord.tableName);
    return oldTableRecords.length === 1 && newTableRecords.length === 0;
}

function isRemovedFactRecordBlocking(change: StorageBlockingChange) {
    return change.kind === "unsupported-destructive-schema-change" &&
        change.reason === "fact record was removed from the new schema" &&
        change.oldPhysicalPath !== undefined;
}

export async function addEmptyFactRecordRemovalReview(
    controller: Controller,
    diff: MigrationDiffFile,
    previousManifest: MigrationManifest,
    nextManifest: MigrationManifest,
) {
    const removedEmptyFactRecordNames = new Set<string>();
    const changes = new Map(diff.changes.map(change => [changeKey(change), change]));
    const requirements = new Map(diff.requiredDecisions.map(requirement => [requirementKey(requirement), requirement]));

    for (const blockingChange of diff.safety.blockingChanges) {
        if (!isRemovedFactRecordBlocking(blockingChange)) continue;
        const recordName = blockingChange.logicalPath;
        if (nextManifest.storage.records.some(record => record.recordName === recordName)) continue;
        if (!canReviewEmptyFactRecordRemoval(previousManifest, nextManifest, recordName)) continue;
        const count = await readOldStorageRecordCount(controller, previousManifest, recordName);
        if (count !== 0) continue;
        const tableName = blockingChange.oldPhysicalPath!;
        removedEmptyFactRecordNames.add(recordName);
        const reason = "empty fact record was removed from the new schema and requires explicit approval before cleanup";
        changes.set(`empty-fact-record-removal:${recordName}`, {
            kind: "empty-fact-record-removal",
            id: `empty-fact-record-removal:${recordName}`,
            recordName,
            tableName,
            expectedCount: 0,
            reason,
        });
        requirements.set(`empty-fact-record-removal:${recordName}`, {
            kind: "empty-fact-record-removal",
            recordName,
            tableName,
            expectedCount: 0,
            reason,
        });
    }

    if (!removedEmptyFactRecordNames.size) return diff;

    diff.changes = Array.from(changes.values());
    diff.requiredDecisions = Array.from(requirements.values());
    diff.safety = {
        ...diff.safety,
        blockingChanges: diff.safety.blockingChanges.filter(change => !removedEmptyFactRecordNames.has(change.logicalPath)),
    };
    diff.summary = {
        ...diff.summary,
        changeCount: diff.changes.length,
        requiredDecisionCount: diff.requiredDecisions.length,
        blockingChangeCount: diff.safety.blockingChanges.length,
    };
    return diff;
}

export async function addScopedSequenceNoSeedReview(
    controller: Controller,
    diff: MigrationDiffFile,
    previousManifest: MigrationManifest,
    nextManifest: MigrationManifest,
    readHandle?: MigrationReadHandle,
) {
    const requirements = new Map(diff.requiredDecisions.map(requirement => [requirementKey(requirement), requirement]));
    let changed = false;
    for (const change of diff.changes) {
        if (change.kind !== "computation" || change.recommendation !== "needs-review") continue;
        const computationRequirement = diff.requiredDecisions.find(item =>
            item.kind === "computation" &&
            item.id === change.id &&
            item.recommendedDecision === "unrebuildable"
        );
        if (!computationRequirement) continue;
        const computation = nextManifest.computations.find(item => item.id === change.id);
        const noSeedRequirement = computation ? createScopedSequenceNoSeedRequirement(computation) : undefined;
        if (!noSeedRequirement) continue;
        const rows = await readManifestRecords(controller, previousManifest, noSeedRequirement.hostRecord, ["id"], readHandle);
        if (rows.length !== 0) continue;
        requirements.set(requirementKey(noSeedRequirement), noSeedRequirement);
        changed = true;
    }
    if (!changed) return diff;
    diff.requiredDecisions = Array.from(requirements.values());
    diff.summary = {
        ...diff.summary,
        requiredDecisionCount: diff.requiredDecisions.length,
    };
    return diff;
}

export async function getApprovedEmptyFactRecordRemovals(controller: Controller, approvedDiff: MigrationDiffFile | undefined, previousManifest: MigrationManifest) {
    const removals = (approvedDiff?.decisions || [])
        .filter((decision): decision is Extract<MigrationDecision, { kind: "empty-fact-record-removal" }> => decision.kind === "empty-fact-record-removal");
    const approved = new Set<string>();
    for (const removal of removals) {
        if (removal.expectedCount !== 0) {
            throw new MigrationError(`Invalid empty fact record removal expectedCount for ${removal.recordName}`);
        }
        const oldRecord = previousManifest.storage.records.find(record => record.recordName === removal.recordName);
        if (!oldRecord || oldRecord.tableName !== removal.tableName) {
            throw new MigrationError(`Empty fact record removal decision does not match previous manifest: ${removal.recordName}`);
        }
        const count = await readStorageRecordCount(controller, oldRecord.tableName);
        if (count !== 0) {
            throw new DestructiveComputedOutputError(`Empty fact record removal count mismatch for ${removal.recordName}`);
        }
        approved.add(removal.recordName);
    }
    return approved;
}

export async function assertScopedSequenceNoSeedDecisions(
    controller: Controller,
    approvedDiff: MigrationDiffFile | undefined,
    previousManifest: MigrationManifest,
    readHandle?: MigrationReadHandle,
) {
    const decisions = (approvedDiff?.decisions || [])
        .filter((decision): decision is Extract<MigrationDecision, { kind: "scoped-sequence-no-seed" }> => decision.kind === "scoped-sequence-no-seed");
    for (const decision of decisions) {
        if (decision.expectedHostCount !== 0) {
            throw new MigrationError(`Invalid scoped sequence no-seed expectedHostCount for ${decision.dataContext}`);
        }
        const rows = await readManifestRecords(controller, previousManifest, decision.hostRecord, ["id"], readHandle);
        if (rows.length !== 0) {
            throw new MigrationError(`ScopedSequence ${decision.sequenceName} no-seed decision requires empty host record ${decision.hostRecord}`);
        }
    }
}

export async function assertApprovedEmptyFactRecordRemovalsStillEmpty(controller: Controller, approvedDiff: MigrationDiffFile | undefined, previousManifest: MigrationManifest) {
    await getApprovedEmptyFactRecordRemovals(controller, approvedDiff, previousManifest);
}

export function createEmptyFactRecordRemovalOperations(previousManifest: MigrationManifest, recordNames: Set<string>): DestructiveCleanupOperation[] {
    return previousManifest.storage.records
        .filter(record => recordNames.has(record.recordName))
        .map(record => ({
            kind: "drop-empty-fact-table" as const,
            tableName: record.tableName,
            logicalPath: record.recordName,
            description: `migration drop empty fact table ${record.tableName}`,
            precondition: {
                kind: "empty-table" as const,
                recordName: record.recordName,
                expectedCount: 0 as const,
            },
        }));
}

export function createMigrationReadHandle(controller: Controller, schemaPlan: MigrationSchemaPlan): MigrationReadHandle | undefined {
    const dbSetup = (schemaPlan.internal as { dbSetup?: { map: ConstructorParameters<typeof EntityToTableMap>[0]; aliasManager?: ConstructorParameters<typeof EntityToTableMap>[1] } } | undefined)?.dbSetup;
    if (!dbSetup) return undefined;
    const db = (controller.system.storage as unknown as { db?: ConstructorParameters<typeof EntityQueryHandle>[1] }).db ||
        (controller.system as unknown as { db?: ConstructorParameters<typeof EntityQueryHandle>[1] }).db;
    if (!db) return undefined;
    return new EntityQueryHandle(new EntityToTableMap(dbSetup.map, dbSetup.aliasManager), db);
}

/**
 * Whether the pre-migration storage schema (the previous manifest) contains `recordName`.
 * An unknown source schema counts as containing it, so callers fall back to the database.
 * A record the source schema does not contain has no stored rows: the migration creates its
 * table or columns, and the read handles compile queries from the next model, so a query for it
 * before the schema is applied fails with "relation does not exist" / "no such table".
 */
function sourceSchemaContainsRecord(manifest: MigrationManifest | undefined, recordName: string) {
    return !manifest || manifest.storage.records.some(item => item.recordName === recordName);
}

/**
 * Reads the stored rows of `recordName` as they exist before the migration applies its schema.
 * Readers: the ScopedSequence no-seed review (diff) and its apply-side check, and the
 * computation takeover scope (diff and apply).
 */
async function readManifestRecords(controller: Controller, manifest: MigrationManifest | undefined, recordName: string, attributes: string[], readHandle?: MigrationReadHandle) {
    if (!sourceSchemaContainsRecord(manifest, recordName)) return [];
    if (readHandle) {
        return readHandle.find(recordName, undefined, undefined, attributes);
    }
    if ((controller.system.storage as unknown as { queryHandle?: unknown }).queryHandle) {
        return controller.system.storage.find(recordName, undefined, undefined, attributes);
    }
    if (manifest) {
        throw new MigrationError(`Cannot read migration takeover scope for ${recordName} before storage query handle is initialized`);
    }
    return [];
}

async function readTakeoverScope(controller: Controller, dataContext: string, manifest?: MigrationManifest, readHandle?: MigrationReadHandle) {
    if (dataContext.startsWith("property:")) {
        const match = dataContext.match(/^property:([^.]*)\.([^.]*)$/);
        if (!match) throw new MigrationError(`Invalid property data context for computation takeover: ${dataContext}`);
        const [, hostName, propertyName] = match;
        const records = await readManifestRecords(controller, manifest, hostName, ["id", propertyName], readHandle);
        return {
            expectedExistingCount: records.filter(record => record[propertyName] !== undefined && record[propertyName] !== null).length,
            expectedHostCount: records.length,
        };
    }
    const [, recordName] = dataContext.split(":");
    const records = await readManifestRecords(controller, manifest, recordName, ["id"], readHandle);
    return {
        expectedExistingCount: records.length,
        ids: records.map(record => String(record.id)).sort(),
    };
}

export async function addComputationTakeoverReview(
    controller: Controller,
    diff: MigrationDiffFile,
    previousManifest: MigrationManifest,
    nextManifest: MigrationManifest,
    readHandle?: MigrationReadHandle,
) {
    const changes = new Map(diff.changes.map(change => [changeKey(change), change]));
    const requirements = new Map(diff.requiredDecisions.map(requirement => [requirementKey(requirement), requirement]));
    const destructiveScopes = new Map(diff.safety.destructiveScopes.map(scope => [`${scope.dataContext}:${scope.recordName || ""}`, scope]));

    for (const computation of nextManifest.computations) {
        if (!isFactToComputationTakeover(previousManifest, nextManifest, computation)) continue;
        const targetType = takeoverTargetType(computation.dataContext);
        const scope = await readTakeoverScope(controller, computation.dataContext, previousManifest, readHandle);
        const requirement: Extract<MigrationDecisionRequirement, { kind: "computation-takeover" }> = {
            kind: "computation-takeover",
            dataContext: computation.dataContext,
            computationId: computation.id,
            targetType,
            previousAuthority: "fact",
            nextAuthority: "computation",
            oldDataStrategy: "discard-and-rebuild",
            expectedExistingCount: scope.expectedExistingCount,
            expectedHostCount: scope.expectedHostCount,
            destructiveScopeRef: targetType === "property" ? undefined : `${computation.dataContext}:${computation.outputRecord || computation.dataContext.split(":")[1]}`,
            reason: `${computation.dataContext} changes from fact authority to computation authority and existing output must be discarded before rebuild`,
        };
        changes.set(`computation-takeover:${computation.dataContext}`, {
            kind: "computation-takeover",
            id: `computation-takeover:${computation.dataContext}`,
            dataContext: computation.dataContext,
            computationId: computation.id,
            targetType,
            previousAuthority: "fact",
            nextAuthority: "computation",
            expectedExistingCount: scope.expectedExistingCount,
            expectedHostCount: scope.expectedHostCount,
            reason: requirement.reason,
        });
        requirements.set(requirementKey(requirement), requirement);
        if (targetType !== "property") {
            const recordName = computation.outputRecord || computation.dataContext.split(":")[1];
            const key = `${computation.dataContext}:${recordName}`;
            if (!destructiveScopes.has(key)) {
                const destructiveScope = {
                    dataContext: computation.dataContext,
                    recordName,
                    ids: scope.ids || [],
                    count: scope.expectedExistingCount,
                    reason: "fact output records will be discarded during computation takeover",
                };
                destructiveScopes.set(key, destructiveScope);
                requirements.set(requirementKey({ kind: "destructive-scope", ...destructiveScope }), {
                    kind: "destructive-scope",
                    dataContext: destructiveScope.dataContext,
                    recordName: destructiveScope.recordName,
                    ids: destructiveScope.ids,
                    reason: destructiveScope.reason,
                });
            }
        }
    }

    diff.changes = Array.from(changes.values());
    diff.requiredDecisions = Array.from(requirements.values());
    diff.safety = {
        ...diff.safety,
        destructiveScopes: Array.from(destructiveScopes.values()),
    };
    diff.summary = {
        ...diff.summary,
        changeCount: diff.changes.length,
        requiredDecisionCount: diff.requiredDecisions.length,
        computationTakeovers: diff.requiredDecisions
            .filter((requirement): requirement is Extract<MigrationDecisionRequirement, { kind: "computation-takeover" }> => requirement.kind === "computation-takeover")
            .map(requirement => ({
                dataContext: requirement.dataContext,
                computationId: requirement.computationId,
                targetType: requirement.targetType,
                expectedExistingCount: requirement.expectedExistingCount,
                expectedHostCount: requirement.expectedHostCount,
            })),
    };
    return diff;
}

export function buildMigrationDiff(
    previousManifest: MigrationManifest,
    nextManifest: MigrationManifest,
    schemaPlan: MigrationSchemaPlan,
    safety: MigrationSafetyReview,
): MigrationDiffFile {
    const changes: MigrationChange[] = [];
    const requiredDecisions: MigrationDecisionRequirement[] = [];
    const oldById = new Map(previousManifest.computations.map(item => [item.id, item]));
    const newById = new Map(nextManifest.computations.map(item => [item.id, item]));
    const oldRecords = new Map(previousManifest.records.map(item => [item.id, item]));
    const newRecords = new Map(nextManifest.records.map(item => [item.id, item]));
    const oldRelations = new Map(previousManifest.relations.map(item => [item.id, item]));
    const newRelations = new Map(nextManifest.relations.map(item => [item.id, item]));
    const oldDictionaries = new Map((previousManifest.dictionaries || []).map(item => [item.id, item]));
    const newDictionaries = new Map((nextManifest.dictionaries || []).map(item => [item.id, item]));

    for (const oldRecord of previousManifest.records) {
        if (!newRecords.has(oldRecord.id)) {
            changes.push({
                kind: "record",
                id: oldRecord.id,
                changeType: "removed",
                dataContext: `${oldRecord.kind}:${oldRecord.name}`,
                reason: `${oldRecord.kind} no longer exists in the new model`,
            });
        }
    }

    for (const record of nextManifest.records) {
        const old = oldRecords.get(record.id);
        if (!old) {
            changes.push({
                kind: "record",
                id: record.id,
                changeType: "added",
                dataContext: `${record.kind}:${record.name}`,
                reason: `${record.kind} was added`,
            });
        } else if (old.kind !== record.kind || old.name !== record.name) {
            changes.push({
                kind: "record",
                id: record.id,
                changeType: "changed",
                dataContext: `${record.kind}:${record.name}`,
                reason: "record kind or name changed",
            });
        } else if (!isEqualValue(old.applicationIdentity, record.applicationIdentity)) {
            changes.push({
                kind: "record",
                id: record.id,
                changeType: "changed",
                dataContext: `${record.kind}:${record.name}`,
                reason: "entity application identity changed",
            });
        }

        const oldProperties = new Map((old?.properties || []).map(property => [property.id, property]));
        const newProperties = new Map(record.properties.map(property => [property.id, property]));
        for (const oldProperty of old?.properties || []) {
            if (!newProperties.has(oldProperty.id)) {
                changes.push({
                    kind: "property",
                    id: oldProperty.id,
                    changeType: "removed",
                    dataContext: `property:${old?.name}.${oldProperty.name}`,
                    reason: "property no longer exists in the new model",
                });
            }
        }
        for (const property of record.properties) {
            const oldProperty = oldProperties.get(property.id);
            if (!oldProperty) {
                changes.push({
                    kind: "property",
                    id: property.id,
                    changeType: "added",
                    dataContext: `property:${record.name}.${property.name}`,
                    reason: "property was added",
                });
            } else if (
                oldProperty.name !== property.name ||
                oldProperty.type !== property.type ||
                oldProperty.collection !== property.collection ||
                oldProperty.computed !== property.computed ||
                !isEqualValue(oldProperty.args, property.args)
            ) {
                changes.push({
                    kind: "property",
                    id: property.id,
                    changeType: "changed",
                    dataContext: `property:${record.name}.${property.name}`,
                    reason: "property name, type, collection, computed flag, or args changed",
                });
            }
        }
    }

    for (const oldRelation of previousManifest.relations) {
        if (!newRelations.has(oldRelation.id)) {
            changes.push({
                kind: "relation",
                id: oldRelation.id,
                changeType: "removed",
                dataContext: `relation:${oldRelation.name}`,
                reason: "relation no longer exists in the new model",
            });
        }
    }

    for (const relation of nextManifest.relations) {
        const old = oldRelations.get(relation.id);
        if (!old) {
            changes.push({
                kind: "relation",
                id: relation.id,
                changeType: "added",
                dataContext: `relation:${relation.name}`,
                reason: "relation was added",
            });
        } else if (
            old.name !== relation.name ||
            old.source !== relation.source ||
            old.target !== relation.target ||
            old.sourceProperty !== relation.sourceProperty ||
            old.targetProperty !== relation.targetProperty ||
            old.type !== relation.type
        ) {
            changes.push({
                kind: "relation",
                id: relation.id,
                changeType: "changed",
                dataContext: `relation:${relation.name}`,
                reason: "relation endpoints, properties, or type changed",
            });
        }
    }

    for (const oldDictionary of previousManifest.dictionaries || []) {
        if (!newDictionaries.has(oldDictionary.id)) {
            changes.push({
                kind: "dictionary",
                id: oldDictionary.id,
                changeType: "removed",
                dataContext: `global:${oldDictionary.name}`,
                reason: "dictionary no longer exists in the new model",
            });
        }
    }

    for (const dictionary of nextManifest.dictionaries || []) {
        const old = oldDictionaries.get(dictionary.id);
        let changeType: Extract<MigrationChange, { kind: "dictionary" }>["changeType"] = "unchanged";
        let reason = "dictionary is unchanged";
        if (!old) {
            changeType = "added";
            reason = "dictionary was added";
        } else if (
            old.type !== dictionary.type ||
            old.collection !== dictionary.collection ||
            old.computed !== dictionary.computed ||
            !isEqualValue(old.args, dictionary.args)
        ) {
            changeType = "changed";
            reason = "dictionary type, collection, computed flag, or args changed";
        }
        if (changeType !== "unchanged") {
            changes.push({
                kind: "dictionary",
                id: dictionary.id,
                changeType,
                dataContext: `global:${dictionary.name}`,
                reason,
            });
        }
    }

    for (const oldComputation of previousManifest.computations) {
        if (!newById.has(oldComputation.id)) {
            changes.push({
                kind: "computation",
                id: oldComputation.id,
                dataContext: oldComputation.dataContext,
                computationType: oldComputation.type,
                changeType: "removed",
                detected: {},
                recommendation: "ignore",
                reason: "computation no longer exists in the new model",
            });
        }
    }

    for (const computation of nextManifest.computations) {
        const old = oldById.get(computation.id);
        const stateGraphChange = getStateGraphChange(old, computation);
        const detected = {
            dataDepsChanged: old ? !isEqualValue(old.deps, computation.deps) : true,
            eventDepsChanged: old ? !isEqualValue(old.eventDeps, computation.eventDeps) : true,
            outputSignatureChanged: old ? old.outputSignature !== computation.outputSignature : true,
            stateSignatureChanged: old ? old.stateSignature !== computation.stateSignature : true,
            stateGraphChanged: stateGraphChange ? requiresStateGraphMapping(stateGraphChange) : false,
            allocationSignatureChanged: old ? old.allocationSignature !== computation.allocationSignature : computation.allocationSignature !== undefined,
            allocationSignature: computation.allocationSignature,
            previousAllocationSignature: old?.allocationSignature,
            functionTextChanged: old ? old.functionSignature?.hash !== computation.functionSignature?.hash : computation.functionSignature?.hasFunction === true,
            functionHash: computation.functionSignature?.hash,
            previousFunctionHash: old?.functionSignature?.hash,
            hasFunction: computation.functionSignature?.hasFunction === true,
            hasClosureRisk: computation.functionSignature?.hasFunction === true,
            needsEventRebuildHandler: computation.eventDeps.length > 0,
            needsAsyncCompletionHandler: computation.asyncReturn,
        };
        let changeType: Extract<MigrationChange, { kind: "computation" }>["changeType"] = "unchanged";
        let recommendation: Extract<MigrationChange, { kind: "computation" }>["recommendation"] = "ignore";
        let recommendedDecision: Extract<MigrationDecisionRequirement, { kind: "computation" }>["recommendedDecision"] = "unchanged";
        let reason = "computation is structurally unchanged";

        if (!old) {
            changeType = "added";
            recommendation = computation.allocation?.kind === "scoped-sequence" ? "needs-review" : "rebuild";
            recommendedDecision = computation.allocation?.kind === "scoped-sequence" ? "unrebuildable" : "changed";
            reason = computation.allocation?.kind === "scoped-sequence" ? "new scoped allocation computation requires approved sequence initialization" : "new computation requires approved rebuild";
        } else if (old.allocationSignature !== computation.allocationSignature) {
            changeType = "changed";
            recommendation = "needs-review";
            recommendedDecision = "unrebuildable";
            reason = "scoped allocation args changed";
        } else if (old.structuralSignature !== computation.structuralSignature) {
            changeType = "changed";
            recommendation = "needs-review";
            recommendedDecision = "changed";
            reason = "computation structure changed";
        } else if (old.stateSignature !== computation.stateSignature && old.outputSignature === computation.outputSignature) {
            changeType = "state-only";
            recommendation = "needs-review";
            recommendedDecision = "state-only";
            reason = "computation state changed without output structure changes";
        } else if (old.functionSignature?.hash !== computation.functionSignature?.hash) {
            changeType = "possibly-changed";
            recommendation = "needs-review";
            recommendedDecision = "changed";
            reason = "function text changed and requires human semantic review";
        } else if (computation.functionSignature?.hasFunction) {
            recommendation = "needs-review";
            reason = "function callback has closure risk and requires human review";
        }

        changes.push({
            kind: "computation",
            id: computation.id,
            dataContext: computation.dataContext,
            computationType: computation.type,
            changeType,
            detected,
            recommendation,
            reason,
        });

        if (recommendation !== "ignore") {
            requiredDecisions.push({
                kind: "computation",
                id: computation.id,
                dataContext: computation.dataContext,
                recommendedDecision,
                reason,
            });
            const seedRequirement = createScopedSequenceSeedRequirement(computation);
            if (seedRequirement) {
                requiredDecisions.push(seedRequirement);
            }
        }
        // 状态图映射要求独立于 computation 推荐决策追加（与 event-rebuild-handler 要求
        // 可并存）：节点集合/初始态变化即使分类为 state-only / possibly-changed 也必须
        // 给出映射。旧 manifest 缺 stateGraph 字段时 getStateGraphChange 返回 undefined
        // （「不比较」降级），不产生要求。
        if (stateGraphChange && requiresStateGraphMapping(stateGraphChange)) {
            requiredDecisions.push(createStateGraphMappingRequirement(computation, stateGraphChange));
        }
        // Handler requirements (event rebuild / async completion) are added later
        // from the provisional rebuild plan: only computations whose output will
        // actually be rebuilt need migration handlers. Requiring handlers for
        // untouched computations only breeds dangerous placeholder handlers.
    }

    // filtered entity/relation 的谓词变更必须在审阅文件里可见：
    //  查询侧立即生效，但成员资格 diff 与下游 rebuild 都取决于这次迁移，审阅者需要看到语义变化。
    for (const filteredChange of getFilteredRecordChanges(previousManifest, nextManifest)) {
        if (filteredChange.changeType !== "predicate-changed") continue;
        changes.push({
            kind: "storage",
            id: `filtered-predicate:${filteredChange.recordName}`,
            changeType: "changed",
            dataContext: `${filteredChange.isRelation ? "relation" : "entity"}:${filteredChange.recordName}`,
            reason: `filtered-predicate-changed: matchExpression of filtered ${filteredChange.isRelation ? "relation" : "entity"} "${filteredChange.recordName}" changed from ${stableStringify(filteredChange.oldRecord?.resolvedMatchExpression ?? null)} to ${stableStringify(filteredChange.newRecord.resolvedMatchExpression ?? null)}; existing memberships will be re-evaluated and downstream computations rebuilt`,
        });
    }

    for (const operation of schemaPlan.preRecomputeDDL) {
        changes.push({
            kind: "storage",
            id: operation.logicalPath || operation.description,
            changeType: "added",
            dataContext: operation.logicalPath || operation.tableName || operation.description,
            reason: operation.description,
        });
    }
    for (const change of safety.blockingChanges) {
        changes.push({
            kind: "storage",
            id: change.logicalPath,
            changeType: "blocked",
            dataContext: change.logicalPath,
            reason: change.reason,
        });
    }
    for (const planned of schemaPlan.constraintChanges || []) {
        // 已删除的约束不在新声明里：从上一个 manifest 取回它的记录名与约束名，便于审阅。
        const previousItem = previousManifest.storage.constraints.find(item => item.physicalName === planned.physicalName);
        const change = {
            ...planned,
            recordName: planned.recordName ?? previousItem?.recordName,
            constraintName: planned.constraintName ?? (previousItem && previousItem.constraintName !== previousItem.physicalName ? previousItem.constraintName : undefined),
        };
        changes.push({
            kind: "constraint",
            id: change.physicalName,
            changeType: change.changeType,
            dataContext: `constraint:${change.recordName ?? change.tableName}.${change.constraintName ?? change.physicalName}`,
            constraintKind: change.constraintKind,
            tableName: change.tableName,
            physicalName: change.physicalName,
            previousDefinition: change.previousDefinition,
            nextDefinition: change.nextDefinition,
            reason: change.reason,
        });
        if (change.requiresApproval) {
            requiredDecisions.push({
                kind: "constraint-removal",
                tableName: change.tableName,
                physicalName: change.physicalName,
                constraintKind: change.constraintKind,
                previousDefinition: change.previousDefinition!,
                recordName: change.recordName,
                constraintName: change.constraintName,
                reason: change.reason,
            });
        }
    }
    for (const scope of safety.destructiveScopes) {
        requiredDecisions.push({
            kind: "destructive-scope",
            dataContext: scope.dataContext,
            recordName: scope.recordName,
            ids: scope.ids || [],
            reason: scope.reason,
        });
    }

    const uniqueRequirements = Array.from(new Map(requiredDecisions.map(item => [requirementKey(item), item])).values());
    return {
        kind: "interaqt-migration-diff",
        version: 2,
        status: "generated",
        fromModelHash: previousManifest.modelHash,
        toModelHash: nextManifest.modelHash,
        generatedAt: new Date().toISOString(),
        generatorVersion: "phase-1.5",
        summary: {
            changeCount: changes.length,
            requiredDecisionCount: uniqueRequirements.length,
            blockingChangeCount: safety.blockingChanges.length,
        },
        changes,
        requiredDecisions: uniqueRequirements,
        decisions: [],
        safety,
    };
}

// Handler requirements are derived from the rebuild plan so that only
// computations whose output is actually rebuilt demand migration handlers.
// The predicates must mirror getRecomputeBlockingChanges, which gates
// execution on the same conditions.
export function addMissingRebuildHandlerRequirements(diff: MigrationDiffFile, controller: Controller, rebuildPlan: ComputationRebuildItem[]) {
    const handles = computationById(controller);
    const requirements = new Map(diff.requiredDecisions.map(requirement => [requirementKey(requirement), requirement]));
    for (const item of rebuildPlan) {
        if (!item.rebuildOutput) continue;
        const computation = handles.get(item.computationId);
        if (!computation) continue;
        if ((computation.args as { _type?: string } | undefined)?._type === "ScopedSequence") continue;
        const eventBased = typeof (computation as EventBasedComputation).eventDeps === "object";
        const lacksCompute = typeof (computation as DataBasedComputation).compute !== "function";
        if (eventBased || lacksCompute) {
            const requirement: MigrationDecisionRequirement = {
                kind: "event-rebuild-handler",
                dataContext: item.dataContext,
                reason: eventBased
                    ? "event-based computation needs an external migration rebuild handler"
                    : "computation without full compute support needs an external migration rebuild handler",
            };
            requirements.set(requirementKey(requirement), requirement);
        }
        if (typeof (computation as DataBasedComputation).asyncReturn === "function") {
            const requirement: MigrationDecisionRequirement = {
                kind: "async-completion-handler",
                dataContext: item.dataContext,
                reason: "async computation needs an external migration completion handler",
            };
            requirements.set(requirementKey(requirement), requirement);
        }
    }
    diff.requiredDecisions = Array.from(requirements.values());
    diff.summary = {
        ...diff.summary,
        requiredDecisionCount: diff.requiredDecisions.length,
    };
    return diff;
}

export function validateApprovedDiff(
    approvedDiff: MigrationDiffFile | undefined,
    previousManifest: MigrationManifest,
    nextManifest: MigrationManifest,
    handlers: MigrationHandlers | undefined,
    expectedDiff?: MigrationDiffFile,
) {
    if (!approvedDiff) {
        throw new MigrationError("Migration requires an approved diff. Call controller.generateMigrationDiff(), review it, set status to 'approved', then pass it as migrate({ approvedDiff }).");
    }
    if (approvedDiff.kind !== "interaqt-migration-diff" || approvedDiff.version !== 2) {
        throw new MigrationError("Invalid migration approvedDiff kind or version");
    }
    if (approvedDiff.status !== "approved") {
        throw new MigrationError("Migration approvedDiff must have status 'approved'");
    }
    if (approvedDiff.fromModelHash !== previousManifest.modelHash || approvedDiff.toModelHash !== nextManifest.modelHash) {
        throw new MigrationError("Migration approvedDiff is stale: model hash does not match current database and code");
    }
    const expectedReview = expectedDiff || approvedDiff;
    const approvedRequirementKeys = new Set(approvedDiff.requiredDecisions.map(requirementKey));
    const requirementKeys = new Set([
        ...expectedReview.requiredDecisions.map(requirementKey),
        ...approvedRequirementKeys,
    ]);
    const changeKeys = new Set(expectedReview.changes.map(changeKey));
    const decisionKeys = new Set<string>();
    for (const decision of approvedDiff.decisions) {
        const key = decisionKey(decision);
        if (decisionKeys.has(key)) {
            throw new MigrationError(`Duplicate migration decision: ${key}`);
        }
        decisionKeys.add(key);
        if (decision.kind === "computation" && !changeKeys.has(`computation:${decision.id}`)) {
            throw new MigrationError(`Migration decision references a computation that is not present in the approved diff: ${decision.id}`);
        }
        if (decision.kind === "computation-takeover") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration computation takeover decision does not match a required review item: ${decision.dataContext}`);
            }
            if (decision.oldDataStrategy !== "discard-and-rebuild" || decision.previousAuthority !== "fact" || decision.nextAuthority !== "computation") {
                throw new MigrationError(`Invalid computation takeover decision for ${decision.dataContext}`);
            }
            if (!Number.isInteger(decision.expectedExistingCount) || decision.expectedExistingCount < 0) {
                throw new MigrationError(`Invalid computation takeover expectedExistingCount for ${decision.dataContext}`);
            }
            if (decision.expectedHostCount !== undefined && (!Number.isInteger(decision.expectedHostCount) || decision.expectedHostCount < 0)) {
                throw new MigrationError(`Invalid computation takeover expectedHostCount for ${decision.dataContext}`);
            }
            const computation = nextManifest.computations.find(item => item.id === decision.computationId);
            if (!computation || computation.dataContext !== decision.dataContext) {
                throw new MigrationError(`Migration computation takeover references unknown output computation: ${decision.computationId}`);
            }
            if (takeoverTargetType(decision.dataContext) !== decision.targetType) {
                throw new MigrationError(`Migration computation takeover target type does not match data context: ${decision.dataContext}`);
            }
            if (!isFactToComputationTakeover(previousManifest, nextManifest, computation)) {
                throw new MigrationError(`Migration computation takeover can only discard previous fact output: ${decision.dataContext}`);
            }
            const scopedSequenceMigrationDecision = computation.allocation?.kind === "scoped-sequence" && approvedDiff.decisions.find(item =>
                (item.kind === "scoped-sequence-seed" || item.kind === "scoped-sequence-no-seed") &&
                item.id === decision.computationId &&
                item.dataContext === decision.dataContext
            );
            const computationReview = approvedDiff.decisions.find(item =>
                item.kind === "computation" &&
                item.id === decision.computationId &&
                (item.decision === "changed" || (scopedSequenceMigrationDecision && item.decision === "unrebuildable"))
            );
            if (!computationReview) {
                throw new MigrationError(`Migration computation takeover requires an approved changed computation decision: ${decision.computationId}`);
            }
            if (decision.targetType !== "property") {
                const recordName = computation.outputRecord || decision.dataContext.split(":")[1];
                const destructiveReview = approvedDiff.decisions.find(item =>
                    item.kind === "destructive-scope" &&
                    item.dataContext === decision.dataContext &&
                    item.recordName === recordName
                );
                if (!destructiveReview) {
                    throw new MigrationError(`Migration computation takeover requires an approved destructive-scope decision: ${decision.dataContext}`);
                }
            }
            if (decision.targetType === "property" && computation.type.includes("StateMachine") && computation.boundStates.length > 0) {
                throw new MigrationError(`StateMachine computation takeover requires a state rebuild handler, which is not supported in this migration phase: ${decision.dataContext}`);
            }
        }
        if (decision.kind === "scoped-sequence-seed") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration scoped sequence seed decision does not match a required review item: ${decision.dataContext}`);
            }
            const computation = nextManifest.computations.find(item => item.id === decision.id);
            if (!computation || computation.dataContext !== decision.dataContext || computation.allocation?.kind !== "scoped-sequence") {
                throw new MigrationError(`Migration scoped sequence seed references unknown scoped sequence computation: ${decision.id}`);
            }
            const requirement = expectedReview.requiredDecisions.find((item): item is Extract<MigrationDecisionRequirement, { kind: "scoped-sequence-seed" }> =>
                item.kind === "scoped-sequence-seed" && item.id === decision.id
            );
            if (!requirement ||
                decision.sequenceName !== requirement.sequenceName ||
                decision.hostRecord !== requirement.hostRecord ||
                decision.targetProperty !== requirement.targetProperty ||
                decision.scopeSignature !== requirement.scopeSignature ||
                decision.valuePath !== requirement.valuePath ||
                decision.aggregate !== requirement.aggregate ||
                decision.mode !== requirement.mode
            ) {
                throw new MigrationError(`Migration scoped sequence seed decision does not match the generated seed operation: ${decision.dataContext}`);
            }
        }
        if (decision.kind === "scoped-sequence-no-seed") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration scoped sequence no-seed decision does not match a required review item: ${decision.dataContext}`);
            }
            const computation = nextManifest.computations.find(item => item.id === decision.id);
            if (!computation || computation.dataContext !== decision.dataContext || computation.allocation?.kind !== "scoped-sequence" || computation.allocation.initializeFrom) {
                throw new MigrationError(`Migration scoped sequence no-seed references unknown scoped sequence computation: ${decision.id}`);
            }
            const requirement = expectedReview.requiredDecisions.find((item): item is Extract<MigrationDecisionRequirement, { kind: "scoped-sequence-no-seed" }> =>
                item.kind === "scoped-sequence-no-seed" && item.id === decision.id
            );
            if (!requirement ||
                decision.sequenceName !== requirement.sequenceName ||
                decision.hostRecord !== requirement.hostRecord ||
                decision.targetProperty !== requirement.targetProperty ||
                decision.scopeSignature !== requirement.scopeSignature ||
                decision.expectedHostCount !== requirement.expectedHostCount
            ) {
                throw new MigrationError(`Migration scoped sequence no-seed decision does not match the generated no-seed operation: ${decision.dataContext}`);
            }
        }
        if (decision.kind === "event-rebuild-handler") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration event rebuild decision does not match a required review item: ${decision.dataContext}`);
            }
            if (!handlers?.eventRebuild?.[decision.handlerRef]) {
                throw new MigrationError(`Missing migration event rebuild handler '${decision.handlerRef}' for ${decision.dataContext}`);
            }
        }
        if (decision.kind === "state-graph-mapping") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration state graph mapping decision does not match a required review item: ${decision.dataContext}`);
            }
            const requirement = expectedReview.requiredDecisions.find((item): item is Extract<MigrationDecisionRequirement, { kind: "state-graph-mapping" }> =>
                item.kind === "state-graph-mapping" && item.dataContext === decision.dataContext
            );
            if (!requirement) {
                throw new MigrationError(`Migration state graph mapping decision does not match a required review item: ${decision.dataContext}`);
            }
            const mappedKeys = Object.keys(decision.mapping);
            const requiredKeys = new Set(requirement.removedStateNames);
            if (mappedKeys.some(mappedKey => !requiredKeys.has(mappedKey))) {
                throw new MigrationError(
                    `Migration state graph mapping for ${decision.dataContext} maps state names that remain legal in the new graph: ${mappedKeys.filter(mappedKey => !requiredKeys.has(mappedKey)).join(", ")}. Only [${requirement.removedStateNames.join(", ")}] require mapping.`,
                );
            }
            const missingKeys = requirement.removedStateNames.filter(removed => !mappedKeys.includes(removed));
            if (missingKeys.length) {
                throw new MigrationError(
                    `Migration state graph mapping for ${decision.dataContext} is missing entries for state names that no longer exist in the new graph: [${missingKeys.join(", ")}]. Map each to a legal name (${requirement.nextNodeNames.join(", ")}) or null to fall back to the new initial state "${requirement.nextInitialStateName}".`,
                );
            }
            const legalTargets = new Set(requirement.nextNodeNames);
            const illegalTargets = mappedKeys.filter(mappedKey => {
                const target = decision.mapping[mappedKey];
                return target !== null && !legalTargets.has(target);
            });
            if (illegalTargets.length) {
                throw new MigrationError(
                    `Migration state graph mapping for ${decision.dataContext} maps to names outside the new state graph: ${illegalTargets.map(mappedKey => `${mappedKey} -> ${String(decision.mapping[mappedKey])}`).join(", ")}. Legal targets: ${requirement.nextNodeNames.join(", ")} (or null for the new initial state).`,
                );
            }
            // 映射只能搭载进入 rebuild 计划的计算：getChangedComputationsFromApprovedDiff
            // 只为 changed/state-only 播种计划，unchanged 不会进入调度器，已批准的映射会被
            // 静默丢弃（持久化 currentState 停留旧名，后续交互静默 skip）。矛盾组合必须在
            // 审批对账阶段 fail-fast，而不是替审批者改主意。
            const mappedComputation = nextManifest.computations.find(item => item.dataContext === decision.dataContext);
            if (mappedComputation) {
                const computationDecision = approvedDiff.decisions.find(item =>
                    item.kind === "computation" && item.id === mappedComputation.id
                ) as Extract<MigrationDecision, { kind: "computation" }> | undefined;
                if (computationDecision && (computationDecision.decision === "unchanged" || computationDecision.decision === "unrebuildable")) {
                    throw new MigrationError(
                        `Migration computation decision '${computationDecision.decision}' for ${decision.dataContext} contradicts the approved state graph mapping: the computation stays out of the rebuild plan, so the mapping would be silently dropped and persisted currentState names would remain outside the new graph. Approve 'changed' or 'state-only' for this computation.`,
                    );
                }
            }
        }
        if (decision.kind === "async-completion-handler") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration async completion decision does not match a required review item: ${decision.dataContext}`);
            }
            if (!handlers?.asyncCompletion?.[decision.handlerRef]) {
                throw new MigrationError(`Missing migration async completion handler '${decision.handlerRef}' for ${decision.dataContext}`);
            }
        }
        if (decision.kind === "empty-fact-record-removal") {
            if (!requirementKeys.has(key)) {
                throw new MigrationError(`Migration empty fact record removal decision does not match a required review item: ${decision.recordName}`);
            }
            const previousRecord = previousManifest.storage.records.find(record => record.recordName === decision.recordName);
            const nextRecord = nextManifest.storage.records.find(record => record.recordName === decision.recordName);
            if (!previousRecord || nextRecord || previousRecord.tableName !== decision.tableName || decision.expectedCount !== 0 || !canReviewEmptyFactRecordRemoval(previousManifest, nextManifest, decision.recordName)) {
                throw new MigrationError(`Invalid empty fact record removal decision for ${decision.recordName}`);
            }
        }
        if (decision.kind === "constraint-removal") {
            // 只对照本次重新生成的审阅面：数据库中的对象在审阅后变化时，旧批准不得放行删除。
            if (!expectedReview.requiredDecisions.some(requirement => requirementKey(requirement) === key)) {
                throw new MigrationError(`Migration constraint removal decision does not match a required review item: ${decision.physicalName} on ${decision.tableName}. The installed definition may have changed since review; regenerate the diff and review it again.`);
            }
        }
        if (decision.kind === "rename-candidate-reviewed") {
            throw new MigrationError(`Migration rename candidate decision does not match any Phase 1.5 executable review item: ${decision.from} -> ${decision.to}`);
        }
    }
    for (const requirement of expectedReview.requiredDecisions) {
        if (!decisionKeys.has(requirementKey(requirement))) {
            if (requirement.kind === "constraint-removal") {
                throw new MigrationError(
                    `Migration removes or redefines ${requirement.constraintKind} constraint ${requirement.physicalName} on "${requirement.tableName}" (installed: ${requirement.previousDefinition}) without an approved decision. ` +
                    `Review the "constraint-removal" item in the generated diff and add it to decisions.`,
                    { requirement },
                );
            }
            throw new MigrationError(`Missing migration decision for required review item: ${requirementKey(requirement)}`);
        }
    }
    const validComputationIds = new Set(nextManifest.computations.map(item => item.id));
    for (const decision of approvedDiff.decisions) {
        if (decision.kind === "computation" && !validComputationIds.has(decision.id)) {
            throw new MigrationError(`Migration decision references unknown computation: ${decision.id}`);
        }
    }
}

/**
 * The starting points of a migration's rebuild under reviewed `computation` decisions: `changed`
 * starts an output rebuild, `state-only` a state-only rebuild, `unchanged` and `unrebuildable`
 * start nothing (buildAffectedRebuildPlan still rebuilds such a computation when something it
 * depends on is rebuilt). migrate() executes this selection and the diff estimates its
 * destructive scope with it, so the scope a reviewer approves is the one the migration checks.
 */
function selectDecidedRebuild(nextManifest: MigrationManifest, decisions: MigrationDecision[]) {
    const changedComputations: ComputationManifest[] = [];
    const outputChangedIds = new Set<string>();
    const stateOnlyIds = new Set<string>();
    const newById = new Map(nextManifest.computations.map(item => [item.id, item]));
    for (const decision of decisions) {
        if (decision.kind !== "computation") continue;
        const computation = newById.get(decision.id);
        if (!computation) continue;
        if (decision.decision === "changed" || decision.decision === "state-only") {
            changedComputations.push(computation);
        }
        if (decision.decision === "changed") {
            outputChangedIds.add(decision.id);
        }
        if (decision.decision === "state-only") {
            stateOnlyIds.add(decision.id);
        }
    }
    return { changedComputations, outputChangedIds, stateOnlyIds };
}

/**
 * The rebuild plan the diff's destructive scope is estimated under. Without decisions every
 * changed computation is assumed to rebuild its output, so the review cannot miss a deletion.
 * With decisions, every decided computation follows the selection migrate() executes
 * (selectDecidedRebuild), including a computation whose signature did not change but which the
 * reviewer decided to rebuild; a changed computation without a decision keeps the assumption.
 * The plan then propagates to dependents exactly as in migrate() (buildAffectedRebuildPlan).
 */
export function buildDestructiveScopeRebuildPlan(
    previousManifest: MigrationManifest,
    nextManifest: MigrationManifest,
    changedComputations: ComputationManifest[],
    changedDataContexts: string[],
    decisions: MigrationDecision[] = [],
): ComputationRebuildItem[] {
    const decided = decisions.filter((decision): decision is Extract<MigrationDecision, { kind: "computation" }> => decision.kind === "computation");
    const decidedIds = new Set(decided.map(decision => decision.id));
    const assumed: MigrationDecision[] = [
        ...decided,
        ...changedComputations.filter(computation => !decidedIds.has(computation.id)).map(computation => ({
            kind: "computation" as const,
            id: computation.id,
            dataContext: computation.dataContext,
            decision: "changed" as const,
            reason: "no reviewed decision: assumed to rebuild its output",
        })),
    ];
    const selection = selectDecidedRebuild(nextManifest, assumed);
    return buildAffectedRebuildPlan(previousManifest, nextManifest, selection.changedComputations, changedDataContexts, {
        outputChangedIds: selection.outputChangedIds,
        stateOnlyIds: selection.stateOnlyIds,
    });
}

export function getChangedComputationsFromApprovedDiff(previousManifest: MigrationManifest, nextManifest: MigrationManifest, approvedDiff: MigrationDiffFile) {
    const { changedComputations, outputChangedIds, stateOnlyIds } = selectDecidedRebuild(nextManifest, approvedDiff.decisions);
    const newById = new Map(nextManifest.computations.map(item => [item.id, item]));
    const hasApprovedScopedSequenceSeed = (computation: ComputationManifest) => approvedDiff.decisions.some(decision =>
        decision.kind === "scoped-sequence-seed" &&
        decision.id === computation.id &&
        computation.allocation?.kind === "scoped-sequence" &&
        computation.allocation.initializeFrom
    );
    const hasApprovedScopedSequenceNoSeed = (computation: ComputationManifest) => approvedDiff.decisions.some(decision =>
        decision.kind === "scoped-sequence-no-seed" &&
        decision.id === computation.id &&
        computation.allocation?.kind === "scoped-sequence" &&
        !computation.allocation.initializeFrom
    );
    for (const computation of nextManifest.computations) {
        if (!previousManifest.computations.some(item => item.id === computation.id) && !changedComputations.some(item => item.id === computation.id)) {
            const approvedUnrebuildable = approvedDiff.decisions.some(decision =>
                decision.kind === "computation" &&
                decision.id === computation.id &&
                decision.decision === "unrebuildable"
            );
            if (approvedUnrebuildable && (hasApprovedScopedSequenceSeed(computation) || hasApprovedScopedSequenceNoSeed(computation))) continue;
            throw new MigrationError(`New computation requires approved changed decision: ${computation.id}`);
        }
    }
    const blocking = approvedDiff.decisions
        .filter((decision): decision is Extract<MigrationDecision, { kind: "computation" }> => decision.kind === "computation" && decision.decision === "unrebuildable")
        .filter(decision => {
            const computation = newById.get(decision.id);
            return !(computation && (hasApprovedScopedSequenceSeed(computation) || hasApprovedScopedSequenceNoSeed(computation)));
        })
        .map(decision => ({ kind: "unrebuildable-computation" as const, logicalPath: decision.dataContext, reason: decision.reason }));
    return { changedComputations, outputChangedIds, stateOnlyIds, blocking };
}

export function getScopedSequenceSeedOperations(approvedDiff: MigrationDiffFile): ScopedSequenceSeedOperation[] {
    return approvedDiff.decisions
        .filter((decision): decision is Extract<MigrationDecision, { kind: "scoped-sequence-seed" }> => decision.kind === "scoped-sequence-seed")
        .map(decision => ({
            id: decision.id,
            dataContext: decision.dataContext,
            sequenceName: decision.sequenceName,
            hostRecord: decision.hostRecord,
            targetProperty: decision.targetProperty,
            scopeSignature: decision.scopeSignature,
            valuePath: decision.valuePath,
            aggregate: decision.aggregate,
            mode: decision.mode,
            reason: decision.reason,
        }));
}

export function getScopedSequenceNoSeedOperations(approvedDiff: MigrationDiffFile): ScopedSequenceNoSeedOperation[] {
    return approvedDiff.decisions
        .filter((decision): decision is Extract<MigrationDecision, { kind: "scoped-sequence-no-seed" }> => decision.kind === "scoped-sequence-no-seed")
        .map(decision => ({
            id: decision.id,
            dataContext: decision.dataContext,
            sequenceName: decision.sequenceName,
            hostRecord: decision.hostRecord,
            targetProperty: decision.targetProperty,
            scopeSignature: decision.scopeSignature,
            expectedHostCount: decision.expectedHostCount,
            reason: decision.reason,
        }));
}

function computationById(controller: Controller) {
    return new Map(Array.from(controller.scheduler.computationsHandles.values()).map(computation => [computationManifestId(computation), computation]));
}

function outputNode(computation: ComputationManifest) {
    return computation.dataContext;
}

function relationForAttribute(manifest: MigrationManifest, hostName: string, attributeName: string) {
    return manifest.relations.find(relation =>
        (relation.source === hostName && relation.sourceProperty === attributeName) ||
        (relation.target === hostName && relation.targetProperty === attributeName)
    );
}

function recordOutputNode(manifest: MigrationManifest, recordName: string): string {
    const storageRecord = manifest.storage.records.find(item => item.recordName === recordName);
    const isRelation = storageRecord
        ? storageRecord.isRelation
        : manifest.relations.some(relation => relation.name === recordName);
    return `${isRelation ? "relation" : "entity"}:${recordName}`;
}

// A dependency on a filtered record is fed by its base record's output, so the
// dependency must be registered on the whole resolved base chain as well.
function recordChainNames(manifest: MigrationManifest, recordName: string): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    let current: string | undefined = recordName;
    while (current && !seen.has(current)) {
        seen.add(current);
        names.push(current);
        const storageRecord = manifest.storage.records.find(item => item.recordName === current);
        current = storageRecord?.isFiltered ? storageRecord.resolvedBaseRecordName : undefined;
    }
    return names;
}

function recordDepNodes(manifest: MigrationManifest, recordName: string): string[] {
    return recordChainNames(manifest, recordName).map(name => recordOutputNode(manifest, name));
}

// A records dependency reads the queried properties too, so it must also be
// registered on their (possibly computed) property nodes and on relation
// nodes reachable through the attribute query.
function recordAttributeDepNodes(manifest: MigrationManifest, recordName: string, attributes: unknown[]): string[] {
    return recordChainNames(manifest, recordName).flatMap(name => {
        const record = manifest.records.find(item => item.name === name);
        const propertyNodes = attributes.includes("*")
            ? (record?.properties || []).map(property => `property:${name}.${property.name}`)
            : attributes
                .filter((item): item is string => typeof item === "string" && item !== "*" && item !== "id")
                .map(attribute => `property:${name}.${attribute}`);
        return [...propertyNodes, ...relationDepNodes(manifest, name, attributes)];
    });
}

function relationDepNodes(manifest: MigrationManifest, hostName: string, attributes: unknown[]): string[] {
    return attributes.flatMap(attribute => {
        if (!Array.isArray(attribute) || typeof attribute[0] !== "string") return [];
        const relation = relationForAttribute(manifest, hostName, attribute[0]);
        if (!relation) return [];
        const relatedRecordName = relation.source === hostName ? relation.target : relation.source;
        const subQuery = attribute[1] as { attributeQuery?: unknown };
        const subAttributes = Array.isArray(subQuery?.attributeQuery) ? subQuery.attributeQuery : [];
        const nestedNodes = subAttributes.flatMap(subAttribute => {
            if (typeof subAttribute === "string" && subAttribute !== "*" && subAttribute !== LINK_SYMBOL) {
                return [`property:${relatedRecordName}.${subAttribute}`];
            }
            if (Array.isArray(subAttribute) && subAttribute[0] === LINK_SYMBOL) {
                return [`relation:${relation.name}`];
            }
            if (Array.isArray(subAttribute)) {
                return relationDepNodes(manifest, relatedRecordName, [subAttribute]);
            }
            return [];
        });
        return [`relation:${relation.name}`, ...nestedNodes];
    });
}

function depNodes(dep: { type: string; source?: string; attributeQuery?: unknown }, computation: ComputationManifest, manifest: MigrationManifest) {
    if (dep.type === "global" && dep.source) return [`global:${dep.source}`];
    if (dep.type === "records" && dep.source) {
        const attributes = Array.isArray(dep.attributeQuery) ? dep.attributeQuery : [];
        return [
            ...recordDepNodes(manifest, dep.source),
            ...recordAttributeDepNodes(manifest, dep.source, attributes),
        ];
    }
    if (dep.type === "property") {
        const match = computation.dataContext.match(/^property:([^.]*)\./);
        if (!match) return [];
        const hostName = match[1];
        const attributes = Array.isArray(dep.attributeQuery) ? dep.attributeQuery : [];
        const relationNodes = relationDepNodes(manifest, hostName, attributes);
        const propertyNodes = attributes
            .filter((item): item is string => typeof item === "string" && item !== "*")
            .map(attribute => `property:${hostName}.${attribute}`);
        const nodes = [...propertyNodes, ...relationNodes];
        return nodes.length ? nodes : recordDepNodes(manifest, hostName);
    }
    return [];
}

function eventDepNodes(eventDep: { recordName: string; type: string }, manifest: MigrationManifest) {
    const nodes = recordDepNodes(manifest, eventDep.recordName);
    if (eventDep.type === "update") {
        const record = manifest.records.find(item => item.name === eventDep.recordName);
        nodes.push(...(record?.properties || []).map(property => `property:${eventDep.recordName}.${property.name}`));
    }
    return nodes;
}

export function buildAffectedRebuildPlan(
    oldManifest: MigrationManifest,
    newManifest: MigrationManifest,
    changedComputations: ComputationManifest[],
    changedDataContexts: string[] = [],
    options: { outputChangedIds?: Set<string>; stateOnlyIds?: Set<string> } = {},
): ComputationRebuildItem[] {
    const byOutput = new Map(newManifest.computations.map(item => [outputNode(item), item]));
    const oldById = new Map(oldManifest.computations.map(item => [item.id, item]));
    const dependents = new Map<string, Set<string>>();
    for (const computation of newManifest.computations) {
        for (const dep of computation.deps) {
            for (const node of depNodes(dep, computation, newManifest)) {
                if (!dependents.has(node)) dependents.set(node, new Set());
                dependents.get(node)!.add(computation.id);
            }
        }
        for (const eventDep of computation.eventDeps) {
            for (const node of eventDepNodes(eventDep, newManifest)) {
                if (node === computation.dataContext) continue;
                if (!dependents.has(node)) dependents.set(node, new Set());
                dependents.get(node)!.add(computation.id);
            }
        }
    }

    // A hard-deletion property computation deletes its host records, so its
    // output also mutates the host record node itself.
    const hardDeletionHostNodes = (node: string) => {
        const match = node.match(/^property:([^.]*)\._isDeleted_$/);
        return match ? recordDepNodes(newManifest, match[1]) : [];
    };
    const hardDeletionByRecordNode = new Map<string, ComputationManifest>();
    for (const computation of newManifest.computations) {
        for (const node of hardDeletionHostNodes(computation.dataContext)) {
            hardDeletionByRecordNode.set(node, computation);
        }
    }
    const upstreamComputationsForNode = (node: string): ComputationManifest[] => {
        const upstream: ComputationManifest[] = [];
        const direct = byOutput.get(node);
        if (direct) upstream.push(direct);
        const hardDeletion = hardDeletionByRecordNode.get(node);
        if (hardDeletion && hardDeletion !== direct) upstream.push(hardDeletion);
        return upstream;
    };

    const affected = new Set(changedComputations.map(item => item.id));
    const outputChangedNodes = changedComputations
        .filter(item => {
            const old = oldById.get(item.id);
            return options.outputChangedIds?.has(item.id) || !old || old.outputSignature !== item.outputSignature;
        })
        .flatMap(item => [outputNode(item), ...hardDeletionHostNodes(outputNode(item))]);
    const queue = [...outputChangedNodes, ...changedDataContexts];
    while (queue.length) {
        const node = queue.shift()!;
        for (const dependentId of dependents.get(node) || []) {
            if (affected.has(dependentId)) continue;
            affected.add(dependentId);
            const dependent = newManifest.computations.find(item => item.id === dependentId);
            if (dependent) queue.push(outputNode(dependent));
        }
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const ordered: string[] = [];
    const visit = (id: string) => {
        if (visited.has(id)) return;
        if (visiting.has(id)) {
            throw new UnrebuildableComputationError(`Migration detected a derived computation cycle at ${id}`);
        }
        visiting.add(id);
        const computation = newManifest.computations.find(item => item.id === id);
        if (computation) {
            for (const dep of computation.deps) {
                for (const upstream of depNodes(dep, computation, newManifest)) {
                    for (const upstreamComputation of upstreamComputationsForNode(upstream)) {
                        if (upstreamComputation.id !== id && affected.has(upstreamComputation.id)) visit(upstreamComputation.id);
                    }
                }
            }
            for (const eventDep of computation.eventDeps) {
                for (const upstream of eventDepNodes(eventDep, newManifest)) {
                    if (upstream === computation.dataContext) continue;
                    for (const upstreamComputation of upstreamComputationsForNode(upstream)) {
                        if (upstreamComputation.id !== id && affected.has(upstreamComputation.id)) visit(upstreamComputation.id);
                    }
                }
            }
        }
        visiting.delete(id);
        visited.add(id);
        ordered.push(id);
    };
    affected.forEach(visit);

    return ordered.map(id => {
        const computation = newManifest.computations.find(item => item.id === id)!;
        const old = oldById.get(id);
        const stateOnly = options.stateOnlyIds?.has(id) === true;
        const outputChanged = options.outputChangedIds?.has(id) || !old || old.outputSignature !== computation.outputSignature;
        const stateChanged = !old || old.stateSignature !== computation.stateSignature;
        const seed = changedComputations.some(item => item.id === id);
        return {
            computationId: id,
            dataContext: computation.dataContext,
            rebuildState: (stateOnly || stateChanged) && computation.boundStates.length > 0,
            rebuildOutput: stateOnly ? false : outputChanged || !seed,
            propagateOutputEvents: stateOnly ? false : outputChanged || !seed,
            isSeed: seed,
        };
    });
}

function physicalPath(tableName?: string, fieldName?: string) {
    return `${tableName || "?"}.${fieldName || "?"}`;
}

export function getStorageBlockingChanges(oldManifest: MigrationManifest, newManifest: MigrationManifest) {
    const blocking: StorageBlockingChange[] = [];
    const oldRecords = new Map(oldManifest.storage.records.map(record => [record.recordName, record]));
    const newRecords = new Map(newManifest.storage.records.map(record => [record.recordName, record]));
    const oldLogicalRecords = new Map(oldManifest.records.map(record => [record.name, record]));
    const newLogicalRecords = new Map(newManifest.records.map(record => [record.name, record]));
    const isAsyncTaskRecord = (recordName: string) => recordName.startsWith("_ASYNC_TASK__");
    const isComputedOutputRecord = (recordName: string) =>
        oldManifest.computations.some(computation => computation.outputRecord === recordName);
    for (const oldRecord of oldManifest.storage.records) {
        if (!newRecords.has(oldRecord.recordName) && !oldRecord.isFiltered) {
            const reason = isAsyncTaskRecord(oldRecord.recordName)
                ? "framework-generated async task record cleanup is not supported by compute-route schema migration"
                : isComputedOutputRecord(oldRecord.recordName)
                    ? "computed output record physical cleanup is not supported by compute-route schema migration"
                    : "fact record was removed from the new schema";
            blocking.push({
                kind: "unsupported-destructive-schema-change",
                logicalPath: oldRecord.recordName,
                oldPhysicalPath: oldRecord.tableName,
                reason,
            });
        }
    }
    for (const newRecord of newManifest.storage.records) {
        const oldRecord = oldRecords.get(newRecord.recordName);
        if (!oldRecord) continue;
        if (oldRecord.tableName !== newRecord.tableName) {
            blocking.push({
                kind: "physical-path-move",
                logicalPath: newRecord.recordName,
                oldPhysicalPath: oldRecord.tableName,
                newPhysicalPath: newRecord.tableName,
                reason: "fact record table changed",
            });
        }
        const oldAttrs = new Map((oldRecord.attributeDetails || []).map(attr => [attr.name, attr]));
        const newAttrs = new Map((newRecord.attributeDetails || []).map(attr => [attr.name, attr]));
        const oldLogical = oldLogicalRecords.get(oldRecord.recordName);
        const newLogical = newLogicalRecords.get(newRecord.recordName);
        const isComputed = (recordName: string, attrName: string, manifest: MigrationManifest) => {
            const record = manifest.records.find(item => item.name === recordName);
            return record?.properties.find(prop => prop.name === attrName)?.computed === true;
        };
        for (const oldAttr of oldRecord.attributeDetails || []) {
            const newAttr = newAttrs.get(oldAttr.name);
            if (!newAttr && !oldAttr.name.startsWith("_")) {
                const oldComputed = isComputed(oldRecord.recordName, oldAttr.name, oldManifest);
                blocking.push({
                    kind: "unsupported-destructive-schema-change",
                    logicalPath: `${oldRecord.recordName}.${oldAttr.name}`,
                    oldPhysicalPath: physicalPath(oldAttr.tableName, oldAttr.fieldName || oldAttr.sourceField || oldAttr.targetField),
                    reason: oldComputed
                        ? "computed attribute physical cleanup is not supported by compute-route schema migration"
                        : "fact attribute was removed from the new schema",
                });
            }
        }
        for (const attr of newRecord.attributeDetails || []) {
            const oldAttr = oldAttrs.get(attr.name);
            if (!oldAttr) continue;
            const attrComputed = isComputed(oldRecord.recordName, attr.name, oldManifest) || isComputed(newRecord.recordName, attr.name, newManifest);
            // CAUTION 物理路径迁移的豁免只适用于 computed 属性（值由 rebuild 重算回填，
            //  新列 ADD 后回填即一致；旧列残留为惰值）。fact 属性的路径变更仍然阻塞。
            if (!attrComputed && (oldAttr.kind !== attr.kind || oldAttr.tableName !== attr.tableName || oldAttr.fieldName !== attr.fieldName || oldAttr.sourceField !== attr.sourceField || oldAttr.targetField !== attr.targetField)) {
                blocking.push({
                    kind: "physical-path-move",
                    logicalPath: `${newRecord.recordName}.${attr.name}`,
                    oldPhysicalPath: physicalPath(oldAttr.tableName, oldAttr.fieldName || oldAttr.sourceField || oldAttr.targetField),
                    newPhysicalPath: physicalPath(attr.tableName, attr.fieldName || attr.sourceField || attr.targetField),
                    reason: "fact attribute physical path changed",
                });
            }
            // CAUTION 类型/collection 变更对 computed 属性**不豁免**（r31）：compute-route DDL
            //  只有 ADD COLUMN、没有 ALTER COLUMN，重算会把新逻辑类型的值写进旧物理列——
            //  PG 系 loud 报错、SQLite 亲和静默收纳（读回类型漂移）。此前 isComputed 跳过整组
            //  对比，computed 属性的类型变更迁移零感知。（fact→computed 同型接管不受影响：
            //  类型相等不触发。）
            if (oldAttr.type !== attr.type || oldAttr.fieldType !== attr.fieldType || oldAttr.collection !== attr.collection) {
                blocking.push({
                    kind: "unsupported-destructive-schema-change",
                    logicalPath: `${newRecord.recordName}.${attr.name}`,
                    oldPhysicalPath: `${oldAttr.type || "?"}/${oldAttr.fieldType || "?"}/${oldAttr.collection === true}`,
                    newPhysicalPath: `${attr.type || "?"}/${attr.fieldType || "?"}/${attr.collection === true}`,
                    reason: attrComputed
                        ? "computed attribute type, field type, or collection flag changed — compute-route DDL cannot ALTER the existing column; migrate the column manually or add a new property"
                        : "fact attribute type, field type, or collection flag changed",
                });
            }
        }
    }
    return blocking;
}

function hasExclusiveOutputOwnershipProof(oldManifest: MigrationManifest, computationId: string, dataContext: string, outputRecord?: string) {
    const oldComputation = oldManifest.computations.find(computation => computation.id === computationId && computation.dataContext === dataContext);
    if (!oldComputation) {
        const oldRecordExists = outputRecord !== undefined && (
            oldManifest.records.some(record => record.name === outputRecord) ||
            oldManifest.storage.records.some(record => record.recordName === outputRecord)
        );
        return !oldRecordExists;
    }
    return oldComputation.owner === "exclusive" &&
        oldComputation.ownershipProof?.kind === "computed-output" &&
        oldComputation.ownershipProof.owner === "exclusive" &&
        oldComputation.ownershipProof.ownerComputationId === computationId &&
        oldComputation.ownershipProof.dataContext === dataContext &&
        oldComputation.ownershipProof.outputRecord === oldComputation.outputRecord;
}

function hasApprovedComputationTakeover(options: MigrationOptions, oldManifest: MigrationManifest | undefined, computationId: string, dataContext: string) {
    const decision = takeoverDecision(options.approvedDiff, dataContext);
    if (!decision || decision.computationId !== computationId || decision.oldDataStrategy !== "discard-and-rebuild") return false;
    return oldManifest === undefined || oldManifest.computations.every(item => item.dataContext !== dataContext);
}

export function getRecomputeBlockingChanges(controller: Controller, rebuildPlan: ComputationRebuildItem[], options: MigrationOptions = {}, oldManifest?: MigrationManifest) {
    const blockingChanges: StorageBlockingChange[] = [];
    // State-only rebuilds reset bound state defaults without touching output,
    // so output-related gates (handlers, compute contracts) only apply to
    // plan items that actually rebuild output.
    const outputRebuildIds = new Set(rebuildPlan.filter(item => item.rebuildOutput).map(item => item.computationId));
    for (const computation of controller.scheduler.computationsHandles.values()) {
        const computationId = computationManifestId(computation as DataBasedComputation);
        if (!outputRebuildIds.has(computationId)) continue;

        const dataContext = dataContextPath(computation.dataContext);
        if ((computation.args as { _type?: string; initializeFrom?: unknown })._type === "ScopedSequence") {
            const hasInitializer = Boolean((computation.args as { initializeFrom?: unknown }).initializeFrom);
            if (hasInitializer && hasDecision(options.approvedDiff, decision =>
                decision.kind === "scoped-sequence-seed" &&
                decision.id === computationId &&
                decision.dataContext === dataContext
            )) {
                continue;
            }
            if (!hasInitializer && hasDecision(options.approvedDiff, decision =>
                decision.kind === "scoped-sequence-no-seed" &&
                decision.id === computationId &&
                decision.dataContext === dataContext
            )) {
                continue;
            }
            blockingChanges.push({
                kind: "unrebuildable-computation",
                logicalPath: dataContext,
                reason: "ScopedSequence is an allocation computation and cannot be rebuilt; seed sequence state through an approved migration decision",
            });
            continue;
        }
        // Same applicability as the scope readers and the scheduler guard (getDestructiveScopeRecordName):
        // a hard-deletion host created by this migration has no stored rows to delete.
        if (computation.dataContext.type === "property" && getDestructiveScopeRecordName(computation as Computation, { rebuildOutput: true }, oldManifest) && !hasDecision(options.approvedDiff, decision => decision.kind === "destructive-scope" && decision.dataContext === dataContext)) {
            blockingChanges.push({ kind: "destructive-computed-output", logicalPath: dataContext, reason: "destructive computed output requires an approved destructive-scope decision" });
        }
        if ((computation as DataBasedComputation).asyncReturn && !getAsyncCompletionHandler(options, dataContext)) {
            blockingChanges.push({ kind: "async-computation", logicalPath: dataContext, reason: "async computation requires an approved async-completion-handler decision and runtime handler" });
        }
        if ((computation.dataContext.type === "entity" || computation.dataContext.type === "relation") && !(computation as DataBasedComputation).compute) {
            blockingChanges.push({ kind: "unrebuildable-computation", logicalPath: dataContext, reason: "entity/relation output lacks a full compute contract" });
        }
        if (computation.dataContext.type === "entity" || computation.dataContext.type === "relation") {
            const sourceKey = (computation.state as any)?.sourceRecordId?.key;
            const indexKey = (computation.state as any)?.transformIndex?.key;
            if (!sourceKey || !indexKey || typeof (computation as EventBasedComputation).eventDeps === "object") {
                blockingChanges.push({
                    kind: "unrebuildable-computation",
                    logicalPath: dataContext,
                    reason: "entity/relation output migration requires a data-based Transform with sourceRecordId and transformIndex state",
                });
            }
        }
        if (
            (computation.dataContext.type === "entity" || computation.dataContext.type === "relation") &&
            oldManifest &&
            !hasExclusiveOutputOwnershipProof(oldManifest, computationId, dataContext, computation.dataContext.id.name) &&
            !hasApprovedComputationTakeover(options, oldManifest, computationId, dataContext)
        ) {
            blockingChanges.push({
                kind: "destructive-computed-output",
                logicalPath: dataContext,
                reason: "entity/relation output replacement requires exclusive output ownership proof in the previous manifest",
            });
        }
        if (typeof (computation as EventBasedComputation).eventDeps === "object" && !getEventRebuildHandler(options, dataContext)) {
            blockingChanges.push({ kind: "unrebuildable-computation", logicalPath: dataContext, reason: "event-based computation requires an approved event-rebuild-handler decision and runtime handler" });
        }
    }
    return blockingChanges;
}

async function readScopedSequenceSeedGroupsFromStorage(
    controller: Controller,
    manifest: MigrationManifest | undefined,
    recordName: string,
    valuePath: string,
    initializerScopes: Array<{ name: string; path: string }>,
    declaredScope: Record<string, unknown>[],
    sequenceName: string,
    match: unknown,
) {
    const db = dbQuery(controller);
    if (typeof db?.query !== "function" || !manifest) return undefined;
    const record = manifest.storage.records.find(item => item.recordName === recordName);
    if (!record || record.isFiltered || !record.tableName) return undefined;
    const attributes = new Map((record.attributeDetails || []).map(attribute => [attribute.name, attribute]));
    const valueAttribute = attributes.get(valuePath);
    if (!valueAttribute?.fieldName || valueAttribute.kind !== "value") return undefined;
    const scopeAttributes = initializerScopes.map(item => {
        const attribute = attributes.get(item.path);
        return attribute?.fieldName && attribute.kind === "value" ? { ...item, fieldName: attribute.fieldName } : undefined;
    });
    if (scopeAttributes.some(item => !item)) return undefined;

    const dialect = getSchemaDialect(db as never);
    const quote = (name: string) => quoteIdentifier(name, dialect);
    const where = compileScopedSequenceSeedMatch(match, attributes, dialect);
    if (!where) return undefined;
    const table = quote(record.tableName);
    const valueColumn = quote(valueAttribute.fieldName);
    const whereSQL = where.sql ? ` WHERE ${where.sql}` : "";
    const countRows = await db.query(
        `SELECT COUNT(*) AS ${quote("__rowCount")}, COUNT(${valueColumn}) AS ${quote("__validValueCount")} FROM ${table}${whereSQL}`,
        where.params,
    );
    const counts = countRows[0] as { __rowCount?: number | string | bigint; __validValueCount?: number | string | bigint } | undefined;
    const rowCount = Number(counts?.__rowCount ?? 0);
    const validValueCount = Number(counts?.__validValueCount ?? 0);
    if (rowCount !== validValueCount) {
        throw new MigrationError(`ScopedSequence ${sequenceName} initializeFrom valuePath must be present for every matched host row`);
    }
    if (rowCount === 0) return [];

    const scopeSelect = scopeAttributes.map((item, index) => `${quote(item!.fieldName)} AS ${quote(`__scope_${index}`)}`);
    const scopeGroupBy = scopeAttributes.map(item => quote(item!.fieldName));
    const rows = await db.query(
        `SELECT ${[...scopeSelect, `MAX(${valueColumn}) AS ${quote("__maxValue")}`].join(", ")} FROM ${table}${whereSQL} GROUP BY ${scopeGroupBy.join(", ")}`,
        where.params,
    ) as Record<string, unknown>[];
    const scopeDefs = new Map(declaredScope.map(item => [String(item.name), item]));
    return rows.map(row => {
        const rawScopeValues = new Map<string, unknown>();
        initializerScopes.forEach((item, index) => {
            if (!scopeDefs.has(item.name)) throw new Error(`ScopedSequence ${sequenceName} initializeFrom scope "${item.name}" is not declared`);
            rawScopeValues.set(item.name, row[`__scope_${index}`]);
        });
        const max = Number(row.__maxValue);
        if (!Number.isFinite(max)) {
            throw new Error(`ScopedSequence ${sequenceName} initializeFrom valuePath must resolve to numbers`);
        }
        return {
            scope: canonicalizeScopedSequenceScopeFromValues(declaredScope, rawScopeValues),
            max,
        };
    });
}

function compileScopedSequenceSeedMatch(
    match: unknown,
    attributes: Map<string, { kind: string; fieldName?: string }>,
    dialect: ReturnType<typeof getSchemaDialect>,
): { sql: string; params: unknown[] } | undefined {
    if (match === undefined || match === null) return { sql: "", params: [] };
    const params: unknown[] = [];
    const quote = (name: string) => quoteIdentifier(name, dialect);
    const placeholder = () => dialect.name === "postgres" ? `$${params.length + 1}` : "?";
    const rawOf = (value: unknown): unknown => {
        if (value && typeof value === "object" && "raw" in value) return (value as { raw: unknown }).raw;
        return value;
    };
    const comparableOperand = (value: unknown): unknown => {
        return value && typeof value === "object" && "id" in value ? (value as { id?: unknown }).id : value;
    };
    const compile = (value: unknown): string | undefined => {
        const raw = rawOf(value) as { type?: unknown; data?: unknown; operator?: unknown; left?: unknown; right?: unknown };
        if (!raw || typeof raw !== "object") return undefined;
        if (raw.type === "atom") {
            const atom = raw.data as { key?: unknown; value?: unknown };
            if (typeof atom?.key !== "string" || atom.key.includes(".")) return undefined;
            const attribute = attributes.get(atom.key);
            if (!attribute?.fieldName || attribute.kind !== "value") return undefined;
            if (!Array.isArray(atom.value) || atom.value.length !== 2 || typeof atom.value[0] !== "string") return undefined;
            const op = atom.value[0].toLowerCase();
            const operand = atom.value[1];
            const field = quote(attribute.fieldName);
            if (op === "is null") return `${field} IS NULL`;
            if (op === "is not null") return `${field} IS NOT NULL`;
            if ((op === "=" || op === "!=") && operand === null) {
                return op === "=" ? `${field} IS NULL` : `${field} IS NOT NULL`;
            }
            if ((op === "=" || op === "!=") && operand !== null) {
                const nextPlaceholder = placeholder();
                params.push(comparableOperand(operand));
                return op === "="
                    ? `(${field} IS NOT NULL AND ${field} = ${nextPlaceholder})`
                    : `(${field} IS NOT NULL AND ${field} != ${nextPlaceholder})`;
            }
            if (op === "in" || op === "not in") {
                if (!Array.isArray(operand)) return undefined;
                if (operand.some(item => item === undefined)) return undefined;
                const nonNullOperands = operand.filter(item => item !== null).map(comparableOperand);
                const hasNull = operand.length !== nonNullOperands.length;
                if (op === "in" && operand.length === 0) return "1 = 0";
                if (op === "not in" && operand.length === 0) return `${field} IS NOT NULL`;
                const placeholders = nonNullOperands.map(item => {
                    const nextPlaceholder = placeholder();
                    params.push(item);
                    return nextPlaceholder;
                });
                if (op === "in") {
                    const nonNullSql = placeholders.length ? `${field} IN (${placeholders.join(", ")})` : "1 = 0";
                    return hasNull ? `(${field} IS NULL OR ${nonNullSql})` : `(${field} IS NOT NULL AND ${nonNullSql})`;
                }
                if (hasNull && placeholders.length === 0) return `${field} IS NOT NULL`;
                if (hasNull) return `(${field} IS NOT NULL AND ${field} NOT IN (${placeholders.join(", ")}))`;
                return `(${field} IS NOT NULL AND ${field} NOT IN (${placeholders.join(", ")}))`;
            }
            return undefined;
        }
        if (raw.type === "expression") {
            const operator = raw.operator;
            const left = compile(raw.left);
            if (!left) return undefined;
            if (operator === "not") return `(NOT ${left})`;
            const right = compile(raw.right);
            if (!right) return undefined;
            if (operator === "and") return `(${left} AND ${right})`;
            if (operator === "or") return `(${left} OR ${right})`;
        }
        return undefined;
    };
    const sql = compile(match);
    return sql === undefined ? undefined : { sql, params };
}

export async function seedScopedSequenceInitializers(controller: Controller, approvedDiff?: MigrationDiffFile, previousManifest?: MigrationManifest) {
    for (const computation of controller.scheduler.computationsHandles.values()) {
        const args = computation.args as Record<string, unknown>;
        if (args._type !== "ScopedSequence" || !args.initializeFrom) continue;
        const computationId = computationManifestId(computation);
        const dataContext = dataContextPath(computation.dataContext);
        if (!hasDecision(approvedDiff, decision =>
            decision.kind === "scoped-sequence-seed" &&
            decision.id === computationId &&
            decision.dataContext === dataContext
        )) {
            throw new MigrationError(`ScopedSequence ${String(args.name)} initializeFrom requires an approved scoped-sequence-seed migration decision`);
        }
        const initializer = args.initializeFrom as Record<string, unknown>;
        const recordName = (initializer.record as { name?: string } | undefined)?.name;
        if (!recordName) throw new Error(`ScopedSequence ${String(args.name)} initializeFrom.record is missing`);
        const propertyPath = dataContext.startsWith("property:") ? dataContext.slice("property:".length) : "";
        const lastDot = propertyPath.lastIndexOf(".");
        const hostRecord = lastDot >= 0 ? propertyPath.slice(0, lastDot) : "";
        const targetProperty = lastDot >= 0 ? propertyPath.slice(lastDot + 1) : "";
        if (recordName !== hostRecord) {
            throw new MigrationError(`ScopedSequence ${String(args.name)} initializeFrom.record must match host record ${hostRecord}`);
        }
        if (String(initializer.valuePath) !== targetProperty) {
            throw new MigrationError(`ScopedSequence ${String(args.name)} initializeFrom.valuePath must match target property ${hostRecord}.${targetProperty}`);
        }
        const initializerScopes = (initializer.scope as Array<{ name: string; path: string }> | undefined) || [];
        const declaredScope = (args.scope as Record<string, unknown>[]) || [];
        const effectiveMatch = scopedSequenceMatchFromUnknown(initializer.match ?? args.match);
        const storageGroups = await readScopedSequenceSeedGroupsFromStorage(
            controller,
            previousManifest,
            recordName,
            String(initializer.valuePath),
            initializerScopes,
            declaredScope,
            String(args.name),
            effectiveMatch,
        );
        if (storageGroups) {
            for (const group of storageGroups) {
                await controller.system.storage.atomic.seedSequenceValue({
                    sequenceName: String(args.name),
                    scope: group.scope,
                    initialValue: Number(args.initialValue ?? 0),
                    step: Number(args.step ?? 1),
                    value: group.max,
                    mode: "max",
                });
            }
            continue;
        }
        const attributeQuery = Array.from(new Set([
            String(initializer.valuePath),
            ...initializerScopes.map(item => item.path),
            ...scopedSequenceMatchAttributeQuery(effectiveMatch),
        ]));
        const effectiveAttributeQuery = attributeQuery.includes("*") ? ["*"] : attributeQuery;
        const rows = (await controller.system.storage.find(recordName, undefined, undefined, effectiveAttributeQuery) as Record<string, unknown>[])
            .filter(row => matchesScopedSequenceRecord(effectiveMatch, row));
        const scopeDefs = new Map(declaredScope.map(item => [String(item.name), item]));
        const groups = new Map<string, { scope: AtomicSequenceScope; max: number }>();
        let validValueCount = 0;
        for (const row of rows) {
            const rawValue = readScopedSequencePath(row, String(initializer.valuePath));
            if (rawValue === undefined || rawValue === null) {
                throw new MigrationError(`ScopedSequence ${String(args.name)} initializeFrom valuePath must be present for every matched host row`);
            }
            const numericValue = Number(rawValue);
            if (!Number.isFinite(numericValue)) {
                throw new Error(`ScopedSequence ${String(args.name)} initializeFrom valuePath must resolve to numbers`);
            }
            validValueCount += 1;
            const rawScopeValues = new Map<string, unknown>();
            for (const item of initializerScopes) {
                const scopeDef = scopeDefs.get(item.name);
                if (!scopeDef) throw new Error(`ScopedSequence ${String(args.name)} initializeFrom scope "${item.name}" is not declared`);
                rawScopeValues.set(item.name, readScopedSequencePath(row, item.path));
            }
            const scope = canonicalizeScopedSequenceScopeFromValues(declaredScope, rawScopeValues);
            const key = JSON.stringify(scope);
            const group = groups.get(key);
            if (!group || numericValue > group.max) {
                groups.set(key, { scope, max: numericValue });
            }
        }
        if (validValueCount !== rows.length) {
            throw new MigrationError(`ScopedSequence ${String(args.name)} initializeFrom did not validate every matched host row`);
        }
        for (const group of groups.values()) {
            await controller.system.storage.atomic.seedSequenceValue({
                sequenceName: String(args.name),
                scope: group.scope,
                initialValue: Number(args.initialValue ?? 0),
                step: Number(args.step ?? 1),
                value: group.max,
                mode: "max",
            });
        }
    }
}

// New plain fact properties are created as NULL columns by additive DDL, but
// their declared defaultValue is the framework's create-time semantics. Existing
// rows must be backfilled so reads and post-recompute non-null constraint
// verification see the declared default instead of NULL.
export function getNewFactPropertyBackfills(controller: Controller, previousManifest: MigrationManifest, nextManifest: MigrationManifest): FactPropertyBackfill[] {
    const previousRecords = new Map(previousManifest.records.map(record => [record.id, record]));
    const filteredRecordNames = new Set(nextManifest.storage.records.filter(record => record.isFiltered).map(record => record.recordName));
    const backfills: FactPropertyBackfill[] = [];
    for (const record of nextManifest.records) {
        if (filteredRecordNames.has(record.name)) continue;
        const previousProperties = new Set((previousRecords.get(record.id)?.properties || []).map(property => property.id));
        for (const property of record.properties) {
            if (previousProperties.has(property.id) || property.computed) continue;
            const definition = findFactPropertyDefinition(controller, record.name, property.name);
            if (typeof definition?.defaultValue !== "function") continue;
            backfills.push({ recordName: record.name, propertyName: property.name });
        }
    }
    return backfills;
}

function findFactPropertyDefinition(controller: Controller, recordName: string, propertyName: string) {
    const host = controller.entities.find(entity => entity.name === recordName) ||
        controller.relations.find(relation => relation.name === recordName);
    return host?.properties?.find(property => property.name === propertyName);
}

export async function backfillNewFactPropertyDefaults(controller: Controller, backfills: FactPropertyBackfill[]) {
    for (const backfill of backfills) {
        const definition = findFactPropertyDefinition(controller, backfill.recordName, backfill.propertyName);
        if (typeof definition?.defaultValue !== "function") {
            throw new MigrationError(`Cannot backfill ${backfill.recordName}.${backfill.propertyName}: property has no defaultValue`);
        }
        const records = await controller.system.storage.find(backfill.recordName, undefined, undefined, ["*"]);
        for (const record of records) {
            if (record[backfill.propertyName] !== undefined && record[backfill.propertyName] !== null) continue;
            const value = definition.defaultValue(record, backfill.recordName);
            if (value === undefined) continue;
            await controller.system.storage.update(
                backfill.recordName,
                MatchExp.atom({ key: "id", value: ["=", record.id] }),
                { [backfill.propertyName]: value },
            );
        }
    }
}

// Resolve a computation's data deps before the runtime storage query handle
// exists (diff generation / dry-run time), using the migration read handle.
async function resolveDataDepsForMigration(controller: Controller, computation: DataBasedComputation, record?: Record<string, unknown>, readHandle?: MigrationReadHandle) {
    const hasQueryHandle = Boolean((controller.system.storage as unknown as { queryHandle?: unknown }).queryHandle);
    if (hasQueryHandle || !readHandle) {
        return controller.scheduler.resolveDataDeps(computation, record);
    }
    const entries = await Promise.all(Object.entries(computation.dataDeps || {}).map(async ([name, dep]) => {
        if (dep.type === "records") {
            return [name, await readHandle.find(dep.source.name!, dep.match, dep.modifier ?? {}, dep.attributeQuery)];
        }
        if (dep.type === "property") {
            if (record?.id === undefined) {
                throw new MigrationError(`Record ID is required to resolve property data dependency '${name}' for ${dataContextPath(computation.dataContext)}`);
            }
            const hostName = (computation.dataContext as { host: { name?: string } }).host.name!;
            return [name, await readHandle.findOne(hostName, MatchExp.atom({ key: "id", value: ["=", record.id] }), {}, dep.attributeQuery)];
        }
        if (dep.type === "global") {
            const stored = await readHandle.findOne(DICTIONARY_RECORD, MatchExp.atom({ key: "key", value: ["=", dep.source.name!] }), undefined, ["value"]);
            if (stored) return [name, (stored.value as { raw?: unknown } | undefined)?.raw];
            // 与运行时 dict.get 的声明驱动回退对齐：无存储行时按 Dictionary.defaultValue 求值，
            // 否则 dry-run / destructive-scope 评估读到 undefined，与迁移后运行时的取值不一致。
            const declared = controller.dict.find(dictionary => dictionary.name === dep.source.name);
            return [name, declared?.defaultValue !== undefined ? declared.defaultValue() : undefined];
        }
        throw new MigrationError(`Unknown data dependency type '${(dep as { type?: string }).type}' for ${dataContextPath(computation.dataContext)}`);
    }));
    return Object.fromEntries(entries);
}

/**
 * Destructive-scope applicability: the single answer to "can this rebuild item delete
 * stored rows, and therefore does it need an approved `destructive-scope` decision?".
 * Returns the name of the record whose stored rows the item can delete, or undefined.
 *
 * All three conditions must hold:
 *  1. the item rebuilds output (`rebuildOutput`; a state-only item never writes output);
 *  2. its output can delete records: an entity/relation output (stale rows) or the
 *     `_isDeleted_` hard-deletion property (its host rows);
 *  3. that record exists in the source schema. Rows of a record introduced by the same
 *     migration are all created by the migration itself, so deleting them destroys no
 *     stored data. An unknown source schema counts as existing (fail closed).
 *
 * Every reader routes through this function so the diff, the migrate-time check, the
 * recompute blocking gate, the scheduler guard and the execution-time audit cannot
 * disagree (issue #55: six readers previously re-implemented different subsets of it).
 */
export function getDestructiveScopeRecordName(computation: Computation, item: Pick<ComputationRebuildItem, "rebuildOutput">, oldManifest?: MigrationManifest): string | undefined {
    if (!item.rebuildOutput) return undefined;
    const context = computation.dataContext;
    const recordName = context.type === "entity" || context.type === "relation"
        ? context.id.name
        : context.type === "property" && context.id.name === HARD_DELETION_PROPERTY_NAME
            ? context.host.name
            : undefined;
    if (!recordName) return undefined;
    if (!sourceSchemaContainsRecord(oldManifest, recordName)) return undefined;
    return recordName;
}

export async function getDestructiveDeletionScope(controller: Controller, rebuildPlan: ComputationRebuildItem[], oldManifest?: MigrationManifest, readHandle?: MigrationReadHandle) {
    const handles = computationById(controller);
    const scope: Array<{ dataContext: string; recordName?: string; ids?: string[]; count?: number; reason: string }> = [];
    const readExistingRecords = async (recordName: string) => {
        const queryHandle = (controller.system.storage as unknown as { queryHandle?: unknown }).queryHandle;
        if (queryHandle) {
            return controller.system.storage.find(recordName, undefined, undefined, ["*"]);
        }
        if (!oldManifest) return undefined;
        const record = oldManifest.storage.records.find(item => item.recordName === recordName);
        const tableName = record?.tableName;
        const attrs = (record?.attributeDetails || []).filter(attr => attr.kind === "value" && attr.fieldName);
        if (!record || !tableName || attrs.length === 0) return undefined;
        const db = (controller.system.storage as unknown as { db?: { query?: Function } }).db ||
            (controller.system as unknown as { db?: { query?: Function } }).db;
        if (typeof db?.query !== "function") return undefined;
        const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
        const select = attrs
            .map(attr => `${quote(attr.fieldName!)} AS ${quote(attr.name)}`)
            .join(", ");
        return db.query(`SELECT ${select} FROM ${quote(tableName)}`, []);
    };
    for (const item of rebuildPlan) {
        const computation = handles.get(item.computationId);
        if (!computation || !getDestructiveScopeRecordName(computation, item, oldManifest)) continue;
        if (computation.dataContext.type === "property") {
            const hostName = computation.dataContext.host.name!;
            const records = await readExistingRecords(hostName);
            const ids: string[] = [];
            if (records && typeof (computation as DataBasedComputation).compute === "function") {
                for (const record of records) {
                    const result = await (computation as DataBasedComputation).compute!(
                        await resolveDataDepsForMigration(controller, computation as DataBasedComputation, record, readHandle),
                        record,
                    );
                    if (result === true) ids.push(String(record.id));
                }
            }
            scope.push({
                dataContext: dataContextPath(computation.dataContext),
                recordName: hostName,
                ids,
                // CAUTION count 语义：能重算时 = 实际会删除的行数（ids.length，包括 0）；
                //  无法重算（读不到存量 / 无 compute）时 = 存量行数上界。此前 `ids.length || records.length`
                //  在「重算结果为一行都不删（ids=[]）」时把 count 误报成全表行数——审查面被误导。
                count: records && typeof (computation as DataBasedComputation).compute === "function" ? ids.length : records?.length,
                reason: "hard deletion computed property may delete host records whose recomputed value is true",
            });
        }
        if (
            (computation.dataContext.type === "entity" || computation.dataContext.type === "relation") &&
            typeof (computation as DataBasedComputation).compute === "function"
        ) {
            if (!(controller.system.storage as unknown as { queryHandle?: unknown }).queryHandle) continue;
            const recordName = computation.dataContext.id.name!;
            const sourceKey = (computation.state as any)?.sourceRecordId?.key;
            const indexKey = (computation.state as any)?.transformIndex?.key;
            if (!sourceKey || !indexKey) continue;
            const result = await (computation as DataBasedComputation).compute!(await controller.scheduler.resolveDataDeps(computation as DataBasedComputation));
            if (!Array.isArray(result)) continue;
            const nextKeys = new Set(result.map(item => `${item[sourceKey]}:${item[indexKey]}`));
            const existing = await readExistingRecords(recordName) as Record<string, unknown>[] || [];
            const staleIds = existing
                .filter(record => !nextKeys.has(`${record[sourceKey]}:${record[indexKey]}`))
                .map(record => String(record.id));
            if (staleIds.length) {
                scope.push({
                    dataContext: dataContextPath(computation.dataContext),
                    recordName,
                    ids: staleIds,
                    count: staleIds.length,
                    reason: "transform recompute would delete stale derived output records",
                });
            }
        }
    }
    return scope;
}

export function assertDestructiveScopeAllowed(options: MigrationOptions, actualScope: Array<{ dataContext: string; recordName?: string; ids?: string[] }>, mode: { idExactness?: boolean } = {}) {
    // idExactness=false（级联模拟不可用、actual 只有分析性一阶 scope 时）：一阶 scope 对
    //  级联依赖计算给出的 ids 可能是陈旧值（按迁移前数据求值），此时只做「存在性」检查
    //  （每个 actual 条目必须有已批准的决策），ids 精确性与「批准了但没有对应 actual」的
    //  方向都推迟到执行期的 assertExecutedDeletionsApproved（同一 SERIALIZABLE 事务内、
    //  以真实执行的删除对账——最强的检查点）。
    const idExactness = mode.idExactness !== false;
    const expected = (options.approvedDiff?.decisions || [])
        .filter((decision): decision is Extract<MigrationDecision, { kind: "destructive-scope" }> => decision.kind === "destructive-scope");
    const takeoverContexts = new Set((options.approvedDiff?.decisions || [])
        .filter((decision): decision is Extract<MigrationDecision, { kind: "computation-takeover" }> => decision.kind === "computation-takeover")
        .filter(decision => decision.targetType !== "property")
        .map(decision => decision.dataContext));
    const key = (item: { dataContext: string; recordName?: string }) => `${item.dataContext}:${item.recordName || ""}`;
    const expectedByKey = new Map(expected.map(item => [key(item), [...(item.ids || [])].sort().join(",")]));
    const actualKeys = new Set(actualScope.map(key));
    if (idExactness) {
        for (const item of expected) {
            if (takeoverContexts.has(item.dataContext)) continue;
            // An approved empty scope without an actual entry approves no deletion and
            //  none happens (e.g. the diff estimated a scope for a computation that is then
            //  approved as state-only). assertExecutedDeletionsApproved already treats this
            //  pair as equal; the entry check must not refuse what execution accepts.
            if (!actualKeys.has(key(item)) && (item.ids || []).length > 0) {
                throw new DestructiveComputedOutputError(`Destructive migration scope mismatch for ${item.dataContext}`);
            }
        }
    }
    for (const item of actualScope) {
        if (!idExactness) {
            if (!expectedByKey.has(key(item))) {
                throw new DestructiveComputedOutputError(`Destructive migration scope mismatch for ${item.dataContext}: no approved destructive-scope decision`);
            }
            continue;
        }
        const actualIds = [...(item.ids || [])].sort().join(",");
        if (expectedByKey.get(key(item)) !== actualIds) {
            throw new DestructiveComputedOutputError(`Destructive migration scope mismatch for ${item.dataContext}: approved ids [${expectedByKey.get(key(item)) ?? "<missing decision>"}] != expected deletions [${actualIds}]`);
        }
    }
}

/**
 * 迁移删除审计（r30-E 收口）：迁移重算期间对「计算输出记录的删除」的收集与执行期对账。
 *
 * - mode='simulate'：scope 发现（级联感知）——在将被回滚的事务内真实执行 rebuildPlan，
 *   收集每个计算实际执行的删除（含链式依赖对上游收缩的级联删除），不做审批检查。
 * - mode='enforce'：真实迁移——同样收集，重算结束后 assertExecutedDeletionsApproved
 *   以「实际执行的删除 == 已批准的 destructive-scope」双向对账；不一致则抛错，
 *   外层 SERIALIZABLE 事务回滚（任何未经审计的销毁都无法提交）。
 *
 * 辖区：实体/关系计算输出的 record 删除 + 硬删除属性（_isDeleted_）的宿主删除，且仅限
 *  迁移前 schema 中已存在的记录类型（getDestructiveScopeRecordName，与审批面同一判定）。
 *  经 event-rebuild-handler 的全量替换（applyResult 的 delete-all + recreate）不在
 *  本审计辖区——该路径的授权模型是人工批准的 handler 决策本身。
 */
export type MigrationDeletionAudit = {
    mode: "simulate" | "enforce";
    collected: Map<string, { dataContext: string; recordName: string; ids: string[] }>;
};

export function createMigrationDeletionAudit(mode: MigrationDeletionAudit["mode"]): MigrationDeletionAudit {
    return { mode, collected: new Map() };
}

function collectAuditedDeletions(audit: MigrationDeletionAudit, computation: Computation, item: ComputationRebuildItem, events: RecordMutationEvent[], oldManifest?: MigrationManifest) {
    // 审计辖区与审批面同源（getDestructiveScopeRecordName）：同一迁移新建的记录类型，其行
    //  全部由本次迁移产生，删除它们不销毁存量数据，不入审计——否则 diff 不要求审批、执行期
    //  对账却要求，且模拟与真实执行分配的 id 不同，审批永远无法匹配（issue #55）。
    const recordName = getDestructiveScopeRecordName(computation, item, oldManifest);
    if (!recordName) return;
    const context = computation.dataContext;
    for (const event of events) {
        if (event.type !== "delete") continue;
        // 只有 recordName 与计算输出（或硬删除宿主）一致的 delete 计入本计算的删除足迹。
        //  事件流是 storage 的完整产出（r32）：关系 link 级联、filtered 视图成员资格 delete
        //  等派生事件也在流里——它们随宿主删除守恒发生，不是独立的销毁决策，刻意不入审计
        //  （与 destructive-scope 审批面的辖区一致：审计的是计算输出记录的删除）。
        // CAUTION 该过滤此前只存在于注释而没有代码（r35）：link 级联/派生 delete 的 id 被
        //  记到宿主 recordName 名下——模拟与执行两侧同源污染时互相抵消（scope 面呈现错误
        //  id 却能通过对账），而模拟不可用回退分析性 scope（仅宿主 id）时，执行侧的污染
        //  集合与批准集合永不相等，迁移进入无法批准的失败循环（fail-closed 死路）。
        if (event.recordName !== recordName) continue;
        const id = (event.record as { id?: unknown } | undefined)?.id;
        if (id === undefined || id === null) continue;
        const key = `${dataContextPath(context)}:${recordName}`;
        if (!audit.collected.has(key)) {
            audit.collected.set(key, { dataContext: dataContextPath(context), recordName, ids: [] });
        }
        audit.collected.get(key)!.ids.push(String(id));
    }
}

export function assertExecutedDeletionsApproved(options: MigrationOptions, audit: MigrationDeletionAudit) {
    const approved = new Map<string, { dataContext: string; recordName?: string; ids: string[] }>();
    for (const decision of options.approvedDiff?.decisions || []) {
        if (decision.kind !== "destructive-scope") continue;
        approved.set(`${decision.dataContext}:${decision.recordName || ""}`, {
            dataContext: decision.dataContext,
            recordName: decision.recordName,
            ids: decision.ids || [],
        });
    }
    const mismatches: string[] = [];
    for (const key of new Set([...approved.keys(), ...audit.collected.keys()])) {
        const approvedIds = [...(approved.get(key)?.ids || [])].map(String).sort();
        const executedIds = [...(audit.collected.get(key)?.ids || [])].sort();
        if (approvedIds.join(",") !== executedIds.join(",")) {
            const entry = audit.collected.get(key) || approved.get(key)!;
            mismatches.push(`${entry.dataContext} (${entry.recordName || "?"}): executed deletions [${executedIds.join(", ")}] != approved ids [${approvedIds.join(", ")}]`);
        }
    }
    if (mismatches.length) {
        throw new DestructiveComputedOutputError(
            `Destructive migration scope mismatch between executed and approved deletions; the migration transaction is rolled back (no data was destroyed).\n` +
            mismatches.map(item => `  - ${item}`).join("\n") +
            `\nApprove exactly these deletions via 'destructive-scope' decisions (generateMigrationDiff({ includeDestructiveScope: true }) or migrate({ dryRun: true }).deletionScope reports the cascade-aware ids when the scope simulation is available; otherwise use the executed ids listed above).`
        );
    }
}

export async function assertComputationTakeoverAllowed(controller: Controller, options: MigrationOptions, oldManifest?: MigrationManifest, readHandle?: MigrationReadHandle) {
    const decisions = (options.approvedDiff?.decisions || [])
        .filter((decision): decision is Extract<MigrationDecision, { kind: "computation-takeover" }> => decision.kind === "computation-takeover");
    for (const decision of decisions) {
        const actual = await readTakeoverScope(controller, decision.dataContext, oldManifest, readHandle);
        if (actual.expectedExistingCount !== decision.expectedExistingCount) {
            throw new DestructiveComputedOutputError(`Computation takeover count mismatch for ${decision.dataContext}`);
        }
        if (decision.expectedHostCount !== undefined && actual.expectedHostCount !== decision.expectedHostCount) {
            throw new DestructiveComputedOutputError(`Computation takeover host count mismatch for ${decision.dataContext}`);
        }
        if (decision.targetType !== "property") {
            const actualIds = [...(actual.ids || [])].sort().join(",");
            const recordName = decision.dataContext.split(":")[1];
            const scope = options.approvedDiff?.decisions.find(item =>
                item.kind === "destructive-scope" &&
                item.dataContext === decision.dataContext &&
                item.recordName === recordName
            ) as Extract<MigrationDecision, { kind: "destructive-scope" }> | undefined;
            if (!scope || [...(scope.ids || [])].sort().join(",") !== actualIds) {
                throw new DestructiveComputedOutputError(`Computation takeover destructive scope mismatch for ${decision.dataContext}`);
            }
        }
    }
}

type FilteredRecordChange = {
    recordName: string;
    isRelation?: boolean;
    oldRecord?: MigrationManifest["storage"]["records"][number];
    newRecord: MigrationManifest["storage"]["records"][number];
    changeType: "added" | "predicate-changed";
};

/**
 * 找出 filtered entity/relation 的成员资格语义变更：
 * - added：新增的 filtered 记录（存量成员需要合成 create 事件）；
 * - predicate-changed：已有 filtered 记录的 resolvedMatchExpression / resolvedBaseRecordName 变了
 *   （查询侧是无状态谓词、立即生效，但依赖它的增量计算必须拿到成员进入/退出的 diff 事件并 rebuild，
 *   否则会永久停留在旧基数上——静默脏数据）。
 */
export function getFilteredRecordChanges(oldManifest: MigrationManifest, newManifest: MigrationManifest): FilteredRecordChange[] {
    const oldFiltered = new Map(oldManifest.storage.records.filter(record => record.isFiltered).map(record => [record.recordName, record]));
    const changes: FilteredRecordChange[] = [];
    for (const record of newManifest.storage.records) {
        if (!record.isFiltered) continue;
        const oldRecord = oldFiltered.get(record.recordName);
        if (!oldRecord) {
            changes.push({ recordName: record.recordName, isRelation: record.isRelation, newRecord: record, changeType: "added" });
        } else if (
            stableStringify(oldRecord.resolvedMatchExpression ?? null) !== stableStringify(record.resolvedMatchExpression ?? null) ||
            oldRecord.resolvedBaseRecordName !== record.resolvedBaseRecordName
        ) {
            changes.push({ recordName: record.recordName, isRelation: record.isRelation, oldRecord, newRecord: record, changeType: "predicate-changed" });
        }
    }
    return changes;
}

export function getNewFilteredDataContexts(oldManifest: MigrationManifest, newManifest: MigrationManifest) {
    // 新增和谓词变更都必须作为 rebuild 图的种子节点：两者都改变了 filtered 集合的成员资格。
    return getFilteredRecordChanges(oldManifest, newManifest)
        .map(change => `${change.isRelation ? "relation" : "entity"}:${change.recordName}`);
}

export function createPlanBlockingMessages(changes: StorageBlockingChange[]) {
    return changes.map(change => {
        const movement = change.oldPhysicalPath || change.newPhysicalPath ? ` (${change.oldPhysicalPath || "?"} -> ${change.newPhysicalPath || "?"})` : "";
        return `${change.kind}: ${change.logicalPath}${movement}: ${change.reason}`;
    });
}

export async function readMigrationManifest(controller: Controller): Promise<MigrationManifest | undefined> {
    const manifestSystem = controller.system as System & {
        readMigrationManifest?: () => Promise<MigrationManifest | undefined>
    };
    if (manifestSystem.readMigrationManifest) {
        return manifestSystem.readMigrationManifest();
    }
    return controller.system.storage.get(MIGRATION_MANIFEST_CONCEPT, MIGRATION_MANIFEST_CURRENT_KEY) as Promise<MigrationManifest | undefined>;
}

export async function writeMigrationManifest(controller: Controller, manifest: MigrationManifest) {
    const manifestSystem = controller.system as System & {
        writeMigrationManifest?: (manifest: MigrationManifest) => Promise<void>
    };
    if (manifestSystem.writeMigrationManifest) {
        await manifestSystem.writeMigrationManifest(manifest);
        return;
    }
    await controller.system.storage.set(MIGRATION_MANIFEST_CONCEPT, MIGRATION_MANIFEST_CURRENT_KEY, manifest);
}

function isEqualValue(a: unknown, b: unknown) {
    return stableStringify(a) === stableStringify(b);
}

async function resolveMigrationAsyncResult(controller: Controller, computation: Computation, result: ComputationResultAsync, record?: Record<string, unknown>, options: MigrationOptions = {}) {
    const handler = getAsyncCompletionHandler(options, dataContextPath(computation.dataContext));
    if (!handler) {
        throw new AsyncMigrationComputationError(`Migration cannot treat async task creation as completion for ${dataContextPath(computation.dataContext)}`);
    }
    return handler({
        controller,
        dataContext: computation.dataContext,
        record,
        args: result.args,
        result,
    });
}

type ForcedPropertyUpdate = {
    recordName: string;
    excludedFields: ReadonlySet<string> | undefined;
};

async function writeComputationResult(
    controller: Controller,
    computation: Computation,
    result: unknown,
    record?: Record<string, unknown>,
    options: MigrationOptions = {},
    forcedPropertyUpdate?: ForcedPropertyUpdate,
): Promise<RecordMutationEvent[]> {
    if (result instanceof ComputationResultSkip) {
        if (!forcedPropertyUpdate || computation.dataContext.type !== "property") return [];
        const propertyContext = computation.dataContext;
        const nonNull = controller.system.storage.schema.constraints.some(constraint =>
            constraint.kind === "non-null" &&
            constraint.recordName === propertyContext.host.name &&
            constraint.property === propertyContext.id.name
        );
        if (nonNull) {
            throw new MigrationError(`Computation takeover cannot keep old value for non-null property ${dataContextPath(computation.dataContext)} when computation returns skip`);
        }
        result = null;
    }
    if (result instanceof ComputationResultAsync) {
        result = await resolveMigrationAsyncResult(controller, computation, result, record, options);
    }
    if (result instanceof ComputationResultResolved) {
        throw new AsyncMigrationComputationError(`Migration requires direct final output, not asyncReturn resolution, for ${dataContextPath(computation.dataContext)}`);
    }
    const previous = await controller.retrieveLastValue(computation.dataContext, record);
    if (isEqualValue(previous, result)) {
        const context = computation.dataContext;
        if (!forcedPropertyUpdate || context.type !== "property" || !record) return [];
        // A takeover can rederive the existing value. There is no write event, so
        // synthesize one for the rebuild using the storage update event's namespace and projection.
        const property = context.id.name;
        if (property === HARD_DELETION_PROPERTY_NAME && result) {
            return [{ recordName: context.host.name!, type: "delete", record: record as any }];
        }
        return [{
            recordName: forcedPropertyUpdate.recordName,
            type: "update",
            record: { ...record, [property]: result } as any,
            oldRecord: projectOldRecord({ ...record, [property]: previous }, forcedPropertyUpdate.excludedFields) as any,
            keys: [property],
        }];
    }
    // CAUTION property 写入以 storage 事件为真相源（r32，与 writeComputationPatch 同一契约）：
    //  applyResult 的宿主 update / 硬删除 delete 会连带派生事件（filtered entity 成员资格
    //  create/delete、级联删除）——手工合成的单一事件会让链式依赖对成员资格退出等派生事实失明。
    //  entity/relation（eventRebuildHandler 的全量替换）刻意不流事件：其授权模型是人工批准的
    //  handler 决策，依赖计算经 rebuildPlan 走全量重算（增量流会引入派生行 id 翻搅与
    //  destructive-scope 噪声）。global 的 dict 写路径无派生事件，保持合成。
    if (computation.dataContext.type === "property") {
        const storageEvents: RecordMutationEvent[] = [];
        await controller.applyResult(computation.dataContext, result, record, storageEvents);
        return storageEvents;
    }
    await controller.applyResult(computation.dataContext, result, record);
    const event = createDictionaryMutationEvent(computation.dataContext, result, previous);
    return event ? [event] : [];
}

async function writeComputationPatch(controller: Controller, computation: Computation, patch: ComputationResultPatch | ComputationResultPatch[] | unknown, record?: Record<string, unknown>, options: MigrationOptions = {}) {
    if (patch instanceof ComputationResultSkip || patch === undefined) return [];
    if (patch instanceof ComputationResultAsync) {
        patch = await resolveMigrationAsyncResult(controller, computation, patch, record, options);
    }
    if (patch instanceof ComputationResultResolved) {
        throw new AsyncMigrationComputationError(`Migration requires direct final output for ${dataContextPath(computation.dataContext)}`);
    }
    const patches = Array.isArray(patch) ? patch : [patch];
    const events: RecordMutationEvent[] = [];
    for (const item of patches) {
        if (!item || typeof item !== "object" || !("type" in item)) {
            events.push(...await writeComputationResult(controller, computation, item, record, options));
            continue;
        }
        const typedPatch = item as ComputationResultPatch;
        // r30-E：entity/relation delete patch 不再无条件拒绝（链式依赖计算对上游收缩的级联
        //  删除只能在这里产生，拒绝即 kill-resume 死循环）。删除乐观执行并以 delete 事件出账，
        //  由 MigrationScheduler 的删除审计在重算结束时与已批准 scope 精确对账——不一致则
        //  抛错回滚，未经审计的销毁依然无法提交。
        // CAUTION 链式依赖喂食的事件流以 storage 产出为唯一真相源（r32）：storage 的 update/
        //  delete 事件天然携带完整前态（写前 matched-entities 快照——r31「前态完备」契约的
        //  收敛实现），且包含**派生事件**（filtered entity 成员资格 create/delete、级联删除）。
        //  此前手工合成单一事件：成员资格退出对下游聚合完全不可见（exit 面静默失真——
        //  与 live 轨分裂）。
        if (computation.dataContext.type === "entity" || computation.dataContext.type === "relation") {
            const storageEvents: RecordMutationEvent[] = [];
            await controller.applyResultPatch(computation.dataContext, typedPatch, record, storageEvents);
            events.push(...storageEvents);
        } else if (computation.dataContext.type === "property") {
            // property patch 同样以 storage 事件为真相源（含硬删除的 delete 事件与
            //  filtered 成员资格派生事件）。
            const storageEvents: RecordMutationEvent[] = [];
            await controller.applyResultPatch(computation.dataContext, typedPatch, record, storageEvents);
            events.push(...storageEvents);
        } else {
            // global：dict 写路径无事件捕获面（也没有派生事件），保持合成。
            const previous = await controller.retrieveLastValue(computation.dataContext, record);
            await controller.applyResultPatch(computation.dataContext, typedPatch, record);
            const event = createDictionaryMutationEvent(computation.dataContext, (typedPatch as any).data, previous);
            if (event) events.push(event);
        }
    }
    return events;
}

function createDictionaryMutationEvent(dataContext: DataContext, result: unknown, previous: unknown): RecordMutationEvent | undefined {
    if (dataContext.type !== "global") return undefined;
    return {
        recordName: DICTIONARY_RECORD,
        type: previous === undefined ? "create" : "update",
        record: { key: dataContext.id.name, value: result, id: dataContext.id.name } as any,
        oldRecord: previous === undefined ? undefined : { key: dataContext.id.name, value: previous, id: dataContext.id.name } as any,
        keys: ["value"],
    };
}

function stripPropertyFromInput<T>(value: T, propertyName: string, seen = new WeakSet<object>()): T {
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return value;
    seen.add(value);
    if (Array.isArray(value)) {
        return value.map(item => stripPropertyFromInput(item, propertyName, seen)) as T;
    }
    const record = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
        if (key === propertyName) continue;
        output[key] = stripPropertyFromInput(item, propertyName, seen);
    }
    return output as T;
}

async function recomputeTransformOutput(controller: Controller, computation: DataBasedComputation, options: MigrationOptions = {}) {
    if (computation.dataContext.type !== "entity" && computation.dataContext.type !== "relation") return [];
    let result = await computation.compute!(await controller.scheduler.resolveDataDeps(computation));
    if (result instanceof ComputationResultAsync) {
        result = await resolveMigrationAsyncResult(controller, computation as unknown as Computation, result, undefined, options);
    }
    if (!Array.isArray(result)) {
        throw new UnrebuildableComputationError(`Entity/relation migration compute must return an array for ${dataContextPath(computation.dataContext)}`);
    }
    const recordName = computation.dataContext.id.name!;
    const sourceKey = (computation.state as any)?.sourceRecordId?.key;
    const indexKey = (computation.state as any)?.transformIndex?.key;
    if (!sourceKey || !indexKey) {
        throw new UnrebuildableComputationError(`Transform migration requires sourceRecordId and transformIndex state for ${dataContextPath(computation.dataContext)}`);
    }
    const takeover = takeoverDecision(options.approvedDiff, dataContextPath(computation.dataContext));
    if (takeover?.targetType === computation.dataContext.type) {
        const decision = getDecision(options.approvedDiff, item =>
            item.kind === "destructive-scope" &&
            item.dataContext === dataContextPath(computation.dataContext) &&
            item.recordName === recordName
        ) as Extract<MigrationDecision, { kind: "destructive-scope" }> | undefined;
        if (!decision) {
            throw new DestructiveComputedOutputError(`Migration takeover requires approved destructive scope before clearing ${recordName}`);
        }
        const existing = await controller.system.storage.find(recordName, undefined, undefined, ["*"]);
        const approvedIds = new Set(decision.ids.map(String));
        const actualIds = new Set(existing.map(record => String(record.id)));
        if (approvedIds.size !== actualIds.size || [...actualIds].some(id => !approvedIds.has(id))) {
            throw new DestructiveComputedOutputError(`Migration takeover destructive scope mismatch for ${dataContextPath(computation.dataContext)}`);
        }
        // CAUTION 事件流以 storage 产出为唯一真相源（r32 契约，r35 收口本轨）：此前手工合成
        //  裸 create/delete 事件——filtered 视图的成员资格派生事件（create/delete）不在合成流里，
        //  链式依赖对成员资格变化面完全失明（增量轨静默丢弃退出/进入，聚合残留旧值）。
        const events: RecordMutationEvent[] = [];
        for (const record of existing) {
            await controller.system.storage.delete(recordName, MatchExp.atom({ key: "id", value: ["=", record.id] }), events);
        }
        for (const item of result) {
            await controller.system.storage.create(recordName, item, events);
        }
        return events;
    }
    const existing = await controller.system.storage.find(recordName, undefined, undefined, ["*"]);
    const existingByKey = new Map(existing.map(record => [`${record[sourceKey]}:${record[indexKey]}`, record]));
    // CAUTION 同上：create/update/delete 一律以 storage 事件出账（含完整前态与 filtered
    //  成员资格派生事件）。此前手工合成的 update 事件只有裸宿主 update——成员资格**退出**
    //  （update 后不再满足视图谓词）的派生 delete 事件不存在，依赖 filtered 视图的下游
    //  聚合在增量轨上把退出成员的旧贡献永久残留（r35 定谳：迁移成功报告 + 静默错值）。
    const events: RecordMutationEvent[] = [];
    for (const item of result) {
        const key = `${item[sourceKey]}:${item[indexKey]}`;
        const oldRecord = existingByKey.get(key);
        existingByKey.delete(key);
        if (oldRecord) {
            if (!isEqualValue({ ...oldRecord, id: undefined }, { ...item, id: undefined })) {
                await controller.system.storage.update(recordName, MatchExp.atom({ key: "id", value: ["=", oldRecord.id] }), item, events);
            }
        } else {
            await controller.system.storage.create(recordName, item, events);
        }
    }
    for (const stale of existingByKey.values()) {
        // r30-E：stale 删除乐观执行并以 delete 事件出账；逐 id 审批检查收敛到重算结束时的
        //  执行期对账（assertExecutedDeletionsApproved）——一次性报告全部差异并回滚，
        //  取代此前的逐 id fail-fast（对链式依赖计算该检查在批准侧无法先验满足）。
        await controller.system.storage.delete(recordName, MatchExp.atom({ key: "id", value: ["=", stale.id] }), events);
    }
    return events;
}

export async function recomputeChangedComputations(controller: Controller, rebuildPlan: ComputationRebuildItem[], options: MigrationOptions = {}, initialEvents: RecordMutationEvent[] = [], oldManifest?: MigrationManifest) {
    // r30-E：执行期审计取代此前的「入口处按迁移前数据重算一阶 scope」断言——链式依赖计算的
    //  删除取决于上游迁移后状态，一阶 scope 对它们必然失真（此前无条件拒绝 delete patch ⇒
    //  kill-resume 死循环）。现在删除乐观执行、逐计算收集，结束时与已批准 scope 双向精确对账；
    //  不一致则抛错，外层 SERIALIZABLE 事务回滚——未经审计的销毁仍然无法提交，且错误一次性
    //  给出全部差异（含级联删除的精确 id），批准后单次重试收敛。
    const audit = createMigrationDeletionAudit("enforce");
    const scheduler = new MigrationScheduler(controller, rebuildPlan, options, initialEvents, audit, oldManifest);
    const events = await scheduler.run();
    assertExecutedDeletionsApproved(options, audit);
    return events;
}

// 让 simulateCascadeDeletionScope 的「回滚」哨兵不与真实错误混淆。
class DeletionScopeSimulationRollback extends Error {
    constructor() {
        super("migration deletion-scope simulation rollback (internal sentinel)");
        this.name = "DeletionScopeSimulationRollback";
    }
}

export type CascadeDeletionScopeSimulation = {
    schemaPlan: MigrationSchemaPlan;
    previousManifest?: MigrationManifest;
    nextManifest?: MigrationManifest;
    options?: MigrationOptions;
};

/**
 * r30-E：级联感知的破坏性删除 scope——按 rebuildPlan 依赖序在「将被回滚的事务」内真实
 * 执行迁移重算，收集每个计算实际执行的删除。链式 Transform / 硬删除属性对上游收缩的
 * 级联删除只有真实执行才能给出精确 id 集（依赖计算的输入是上游**迁移后**的状态）。
 *
 * 忠实性来源：与真实迁移共用同一 MigrationScheduler / 同一写路径；preRecomputeDDL 在
 * 事务内先行应用（要求方言支持事务性 DDL——MySQL 不支持，直接回退分析性 scope）。
 * 模拟不可行（缺 handler、新实体序列未初始化等）时返回 undefined，调用方回退分析性
 * 一阶 scope；执行期的 assertExecutedDeletionsApproved 仍然兜底全部精确性。
 *
 * CAUTION 模拟期间临时注入 readHandle 为 storage.queryHandle 并清空 mutation callbacks
 *  （事务回滚会撤销全部写入，但监听者的内存状态无法回滚——不能让它们观测到幻影事件）。
 */
async function simulateCascadeDeletionScope(
    controller: Controller,
    rebuildPlan: ComputationRebuildItem[],
    simulation: CascadeDeletionScopeSimulation,
    readHandle?: MigrationReadHandle,
): Promise<Array<{ dataContext: string; recordName?: string; ids?: string[]; count?: number; reason: string }> | undefined> {
    const storage = controller.system.storage as unknown as {
        queryHandle?: unknown;
        map?: unknown;
        schema?: unknown;
        callbacks?: Set<unknown>;
        db?: { scheme?: (sql: string, name?: string) => Promise<unknown> };
        runInTransaction: Controller["system"]["storage"]["runInTransaction"];
    };
    const db = storage.db || (controller.system as unknown as { db?: { scheme?: (sql: string, name?: string) => Promise<unknown> } }).db;
    if (!db?.scheme) return undefined;
    // 事务性 DDL 是模拟安全性的前提（回滚必须撤销 DDL）；MySQL 的 DDL 隐式提交。
    try {
        if (getSchemaDialect(db as Parameters<typeof getSchemaDialect>[0]).name === "mysql") return undefined;
    } catch {
        return undefined;
    }
    if (!storage.queryHandle && !readHandle) return undefined;

    const audit = createMigrationDeletionAudit("simulate");
    const sentinel = new DeletionScopeSimulationRollback();
    const originalQueryHandle = storage.queryHandle;
    const originalMap = storage.map;
    const originalSchema = storage.schema;
    const originalCallbacks = storage.callbacks ? [...storage.callbacks] : undefined;
    try {
        await storage.runInTransaction({ name: "migration deletion-scope simulation", isolation: "SERIALIZABLE" }, async () => {
            for (const operation of simulation.schemaPlan.preRecomputeDDL) {
                const sql = "sql" in operation ? operation.sql : undefined;
                if (sql) await db.scheme!(sql, `simulate ${operation.description}`);
            }
            // 新代码版本的 controller 在 storage setup 之前生成 diff / migrate 是标准流程——
            //  以迁移计划自带的新 schema 编译结果临时装配 storage 读写面（applyMigrationSchema
            //  在真实迁移里设置的同一批字段），模拟结束后恢复。queryHandle 的存在即 storage
            //  已 setup 的判据（schema/map 与之同批赋值）。
            if (!originalQueryHandle) {
                storage.queryHandle = readHandle;
                storage.schema = simulation.schemaPlan.schema;
                storage.map = (simulation.schemaPlan.internal as { dbSetup?: { map?: unknown } } | undefined)?.dbSetup?.map;
            }
            storage.callbacks?.clear();
            const initialEvents = simulation.previousManifest && simulation.nextManifest
                ? await recomputeFilteredMemberships(controller, simulation.previousManifest, simulation.nextManifest)
                : [];
            const scheduler = new MigrationScheduler(controller, rebuildPlan, simulation.options || {}, initialEvents, audit, simulation.previousManifest);
            await scheduler.run();
            throw sentinel;
        });
        return undefined;
    } catch (error) {
        if (error !== sentinel) {
            if (process.env.INTERAQT_DEBUG_MIGRATION_SIMULATION) console.error("[simulateCascadeDeletionScope] infeasible:", error);
            return undefined;
        }
    } finally {
        storage.queryHandle = originalQueryHandle;
        storage.map = originalMap;
        storage.schema = originalSchema;
        if (originalCallbacks && storage.callbacks) {
            storage.callbacks.clear();
            for (const callback of originalCallbacks) storage.callbacks.add(callback);
        }
    }
    return [...audit.collected.values()].map(entry => ({
        dataContext: entry.dataContext,
        recordName: entry.recordName,
        ids: [...entry.ids].sort(),
        count: entry.ids.length,
        reason: "cascade-aware deletion scope (collected by executing the rebuild plan in a rolled-back transaction)",
    }));
}

/**
 * 级联感知的破坏性 scope 入口：优先以模拟执行给出精确（含链式级联）的删除集；
 * 模拟不可行时回退到分析性一阶 scope（getDestructiveDeletionScope），并以 exact=false
 * 告知调用方 ids 精确性只能由执行期对账保证。
 * 硬删除属性的条目在两种模式下都保证存在（审批「存在性」门槛依赖它，即使 ids 为空）。
 */
export async function getCascadeAwareDeletionScope(
    controller: Controller,
    rebuildPlan: ComputationRebuildItem[],
    oldManifest?: MigrationManifest,
    readHandle?: MigrationReadHandle,
    simulation?: CascadeDeletionScopeSimulation,
): Promise<{ entries: Array<{ dataContext: string; recordName?: string; ids?: string[]; count?: number; reason: string }>; exact: boolean }> {
    const handles = computationById(controller);
    const mayDelete = rebuildPlan.some(item => {
        const computation = handles.get(item.computationId);
        return computation !== undefined && getDestructiveScopeRecordName(computation, item, oldManifest) !== undefined;
    });
    if (!mayDelete) return { entries: [], exact: true };
    if (simulation) {
        const simulated = await simulateCascadeDeletionScope(controller, rebuildPlan, simulation, readHandle);
        if (simulated) {
            // 硬删除属性即使本次删除数为 0 也要有条目（审批存在性门槛 + 审查面可见性）。
            const byKey = new Map(simulated.map(entry => [`${entry.dataContext}:${entry.recordName || ""}`, entry]));
            for (const item of rebuildPlan) {
                const computation = handles.get(item.computationId);
                if (computation?.dataContext.type !== "property" || !getDestructiveScopeRecordName(computation, item, oldManifest)) continue;
                const hostName = computation.dataContext.host.name!;
                const key = `${dataContextPath(computation.dataContext)}:${hostName}`;
                if (!byKey.has(key)) {
                    byKey.set(key, {
                        dataContext: dataContextPath(computation.dataContext),
                        recordName: hostName,
                        ids: [],
                        count: 0,
                        reason: "hard deletion computed property may delete host records whose recomputed value is true (cascade-aware simulation found none)",
                    });
                }
            }
            return { entries: [...byKey.values()], exact: true };
        }
    }
    return { entries: await getDestructiveDeletionScope(controller, rebuildPlan, oldManifest, readHandle), exact: false };
}

class MigrationScheduler {
    private handles = computationById(this.controller);
    private sourceMapManager = new ComputationSourceMapManager(this.controller, this.controller.scheduler);
    private affectedIds = new Set(this.rebuildPlan.map(item => item.computationId));
    private pendingEventsByComputation = new Map<string, RecordMutationEvent[]>();

    constructor(private controller: Controller, private rebuildPlan: ComputationRebuildItem[], private options: MigrationOptions = {}, private initialEvents: RecordMutationEvent[] = [], private audit: MigrationDeletionAudit = createMigrationDeletionAudit("enforce"), private oldManifest?: MigrationManifest) {
        this.sourceMapManager.initialize(new Set(
            Array.from(this.handles.entries())
                .filter(([id]) => this.affectedIds.has(id))
                .map(([, computation]) => computation)
        ));
    }

    async run() {
    const emittedEvents: RecordMutationEvent[] = [];
    this.queueEvents(this.initialEvents, "__migration_seed__");
    for (const item of this.rebuildPlan) {
        const computation = this.handles.get(item.computationId);
        if (!computation) continue;

        // 硬删除属性的「审批存在性」门槛：模拟模式（scope 发现本身）没有审批可查，跳过。
        //  适用性与审批面同源（getDestructiveScopeRecordName）：state-only 项不重建输出、
        //  同一迁移新建的宿主没有存量行，二者都不能删除存量数据，不需要审批（issue #54/#55）。
        if (this.audit.mode !== "simulate" && computation.dataContext.type === "property" && getDestructiveScopeRecordName(computation, item, this.oldManifest) && !hasDecision(this.options.approvedDiff, decision => decision.kind === "destructive-scope" && decision.dataContext === dataContextPath(computation.dataContext))) {
            throw new DestructiveComputedOutputError(`Migration refuses to recompute destructive property ${dataContextPath(computation.dataContext)} without approved destructive scope`);
        }
        if (typeof (computation as DataBasedComputation).compute !== "function" && !getEventRebuildHandler(this.options, dataContextPath(computation.dataContext))) {
            throw new UnrebuildableComputationError(`Migration requires full compute support for ${dataContextPath(computation.dataContext)}`);
        }

        // 状态图改名（state-graph-mapping 决策）可能落在 rebuildState=false 的计划项上
        // （机制 B：非初始改名只改 outputSignature 相关的结构签名），因此映射施加以「批准
        // 决策存在」为触发面，不能只看 rebuildState 标志。先施加映射再跑输出重建（§3.3）：
        // event rebuild handler 收到的 record 里 bound-state 列已是新名，输出值与状态由同
        // 一事实推导。kill-resume 下随 SERIALIZABLE 事务回滚/重放，与其它 bound-state 写
        // 入同一恢复语义。Custom createState 的应用自定义状态不进入该机制（以 computation
        // type 为准，不猜测 Custom 的状态语义）。
        const stateGraphMappingDecision = getStateGraphMappingDecision(this.options, computation);
        if (stateGraphMappingDecision) {
            await this.applyStateGraphMapping(computation, stateGraphMappingDecision.mapping, stateGraphMappingDecision.nextInitialStateName);
        }

        // 持久化状态名合法性不变量（设计 §3.4，Task 要求 3）：StateMachine 的 currentState
        // 是受状态图约束的持久化事实。本计划的 rebuild 项被触发（rebuildState 或
        // rebuildOutput 任一为真——宽口径，升级窗口兜底；含 state-only 计划项，审计轮 5
        // D-2：不得因状态重建分支的 `if (!item.rebuildOutput) continue` 跳过扫描）后，每条
        // 宿主记录/全局字典的 currentState 必须属于当前状态图节点名集合；否则迁移事务
        // fail-fast，而不是迁移成功、下一次交互静默 skip。检查在映射施加之后（映射是使
        // 旧名合法的官方路径）、重置与输出重建之前——rebuildStateDefaults 会把全部记录
        // 无差别重写为新初始态名，图外名先被「洗白」再扫描就永远拦不住（审计 §2.1 的
        // 无映射升级窗口格）。未进入 rebuild 计划的 StateMachine 不扫（成本边界）；运行期
        // setup/dispatch 不做全量检查（探针 F 边界：迁移不变量的辖区是「迁移不得制造或
        // 放过非法状态」）。
        if (item.rebuildState || item.rebuildOutput) {
            await this.assertPersistedStatesLegal(computation);
        }

        if (item.rebuildState || stateGraphMappingDecision) {
            if (!stateGraphMappingDecision) {
                if (stateOwnedByOutputPath(computation)) {
                    // 状态所有权路由（机制 D 的收口）：Transform 的 sourceRecordId/transformIndex、
                    // 聚合的聚合值/逐项贡献、RealTime 的时间戳由输出重建路径拥有——compute /
                    // persistFullResult 每次重写它们，逐行重置为默认值会让 Transform 全部既有行
                    // 坍缩到同一键（'' : 0）：唯一索引方言在 setInternal 处崩溃，无索引方言产生
                    // 重复行与空来源指针。跳过重置；rebuildOutput 的全量重算本身就是这些状态的
                    // 唯一正确重建方式，state-only 计划对它们不是正确动作（设计 §3.2）。
                } else {
                    await this.rebuildStateDefaults(computation);
                }
            }
        }
        // rebuildOutput=false 的计划项绝不进入输出重建。此前该 continue 只在状态重建分支内：
        //  无 bound state 的计算（如 Custom 的 _isDeleted_）被批准为 state-only 时得到
        //  rebuildState=false 且 rebuildOutput=false 的计划项，越过该分支落入全量输出重算——
        //  「保留输出」的决策被静默违背；硬删除时更是在审批面与审计都按「不重建输出」判定为
        //  无需审批的前提下删除存量行（issue #55 修复的连带前提）。
        if (!item.rebuildOutput) continue;

        // r34-A5：迁移重建是一次「绕过 task 代理的产出纪元」（与 live 的同步/resolved 直出
        //  同族，见 Scheduler.invalidateUnappliedAsyncTasks 头注）。旧纪元遗留的 pending/success
        //  task 在迁移后完成时仍是自己 freshnessKey 分区的"最新"，会把旧声明下的结果覆写在
        //  迁移产出之上。重建前按数据上下文整表作废（simulate 模式同样执行——整个模拟事务
        //  会回滚；kill-resume 下随 SERIALIZABLE 回滚/重放收敛）。state-only 重建不产出输出，
        //  不作废（旧 task 仍属当前输出纪元）。
        if (this.controller.scheduler.isAsyncComputation(computation)) {
            await this.controller.scheduler.invalidateUnappliedAsyncTasks(computation as DataBasedComputation, 'all');
        }

        const pendingEvents = this.pendingEventsByComputation.get(item.computationId) || [];
        const events = pendingEvents.length && !item.isSeed
            ? await this.runIncrementalRecompute(computation, pendingEvents)
            : await this.runFullRecompute(computation);
        // r30-E：本计算实际执行的输出删除进入审计足迹（收敛收集点——三条删除来路
        //  stale 清理 / takeover 清空 / delete patch / 硬删除重算都以 delete 事件出账）。
        collectAuditedDeletions(this.audit, computation, item, events, this.oldManifest);
        emittedEvents.push(...events);
        if (item.propagateOutputEvents) {
            this.queueEvents(events, item.computationId);
        }
    }
    return emittedEvents;
    }

    private queueEvents(events: RecordMutationEvent[], sourceComputationId: string) {
        for (const event of events) {
            const sourceMaps = this.sourceMapManager.findSourceMapsForMutation(event);
            // CAUTION 同一计算的多个 dataDep 各注册一个 source——同一事件命中 N 个 source 时
            //  只入队一次，否则 runIncrementalRecompute 对重复条目再次展开全部 source，
            //  增量被平方级重放（与 live Scheduler 的 property-dep 去重同族，见 Scheduler
            //  buildComputationMutationListener）。runIncrementalRecompute 内部按 source 迭代，
            //  队列层面按 (computation, event) 去重即可保留每个 dep 的独立语义。
            const queuedComputationIds = new Set<string>();
            for (const source of sourceMaps) {
                const targetId = computationManifestId(source.computation);
                if (targetId === sourceComputationId || !this.affectedIds.has(targetId)) continue;
                if (!this.sourceMapManager.shouldTriggerUpdateComputation(source, event)) continue;
                if (!("dataDep" in source) && !this.sourceMapManager.shouldTriggerEventBasedComputation(source as EventBasedEntityEventsSourceMap, event)) continue;
                if (queuedComputationIds.has(targetId)) continue;
                queuedComputationIds.add(targetId);
                if (!this.pendingEventsByComputation.has(targetId)) this.pendingEventsByComputation.set(targetId, []);
                this.pendingEventsByComputation.get(targetId)!.push(event);
            }
        }
    }

    private async runFullRecompute(computation: Computation) {
        const takeover = takeoverDecision(this.options.approvedDiff, dataContextPath(computation.dataContext));
        let forcedPropertyUpdate: ForcedPropertyUpdate | undefined;
        if (takeover?.targetType === "property" && computation.dataContext.type === "property") {
            const recordName = this.sourceMapManager.physicalRecordName(computation.dataContext.host.name!);
            forcedPropertyUpdate = {
                recordName,
                excludedFields: this.sourceMapManager.getOldRecordExclusions().get(recordName),
            };
        }
        const eventRebuildHandler = getEventRebuildHandler(this.options, dataContextPath(computation.dataContext));
        if (eventRebuildHandler && typeof (computation as DataBasedComputation).compute !== "function") {
            if (computation.dataContext.type === "property") {
                const hostName = computation.dataContext.host.name!;
                const records = await this.controller.system.storage.find(hostName, undefined, undefined, ["*"]);
                const events: RecordMutationEvent[] = [];
                for (const record of records) {
                    const handlerRecord = takeover?.targetType === "property"
                        ? stripPropertyFromInput(record, computation.dataContext.id.name)
                        : record;
                    const result = await eventRebuildHandler({ controller: this.controller, dataContext: computation.dataContext, record: handlerRecord });
                    events.push(...await writeComputationResult(this.controller, computation, result, record, this.options, forcedPropertyUpdate));
                }
                return events;
            }
            const result = await eventRebuildHandler({ controller: this.controller, dataContext: computation.dataContext });
            return writeComputationResult(this.controller, computation, result, undefined, this.options);
        }
        if (computation.dataContext.type === "global") {
            const dataDeps = await this.controller.scheduler.resolveDataDeps(computation as DataBasedComputation);
            return writeComputationResult(this.controller, computation, await (computation as DataBasedComputation).compute!(dataDeps), undefined, this.options);
        }
        if (computation.dataContext.type === "entity" || computation.dataContext.type === "relation") {
            return recomputeTransformOutput(this.controller, computation as DataBasedComputation, this.options);
        }

        const hostName = computation.dataContext.host.name!;
        const records = await this.controller.system.storage.find(hostName, undefined, undefined, ["*"]);
        const events: RecordMutationEvent[] = [];
        for (const record of records) {
            const dataDeps = await this.controller.scheduler.resolveDataDeps(computation as DataBasedComputation, record);
            const computeRecord = takeover?.targetType === "property"
                ? stripPropertyFromInput(record, computation.dataContext.id.name)
                : record;
            const computeDeps = takeover?.targetType === "property"
                ? stripPropertyFromInput(dataDeps, computation.dataContext.id.name)
                : dataDeps;
            const result = await (computation as DataBasedComputation).compute!(
                computeDeps,
                computeRecord,
            );
            events.push(...await writeComputationResult(this.controller, computation, result, record, this.options, forcedPropertyUpdate));
        }
        return events;
    }

    private async rebuildStateDefaults(computation: Computation) {
        for (const state of Object.values(computation.state || {})) {
            if ("record" in state) {
                const recordState = state as RecordBoundState<unknown>;
                if (!recordState.record) continue;
                const records = await this.controller.system.storage.find(recordState.record, undefined, undefined, ["id"]);
                for (const record of records) {
                    await recordState.setInternal(record, recordState.defaultValue);
                }
            } else {
                const globalState = state as GlobalBoundState<unknown>;
                await globalState.setInternal(globalState.defaultValue);
            }
        }
    }

    /**
     * 状态图映射施加（机制 C 的正确动作）：逐记录（record 作用域）或单值（global 作用域）
     * 把持久化 currentState 的旧名改写为批准决策给出的新名。逐记录、有意图——值已是新图
     * 合法名的记录不动（不是无差别重置到初始态）；null 目标降级到新初始态。只写
     * StateMachine 的 currentState，不动其它 bound state；Transform 等输出路径拥有的状态
     * 不进入本方法（所有权路由是 M-03 的范围）。
     */
    private async applyStateGraphMapping(computation: Computation, mapping: Record<string, string | null>, nextInitialStateName: string) {
        const state = computation.state?.currentState;
        if (!state) return;
        const mapValue = (value: unknown): { changed: boolean; next: unknown } => {
            // Object.hasOwn（而非 value in mapping）：in 走原型链，名为 "constructor"/"toString"
            // 的状态名会误命中映射表（今日声明面被 TransitionFinder 拒绝，防御性收口）。
            if (typeof value !== "string" || !Object.hasOwn(mapping, value)) return { changed: false, next: value };
            const target = mapping[value];
            return { changed: true, next: target === null ? nextInitialStateName : target };
        };
        if ("record" in state) {
            const recordState = state as RecordBoundState<string>;
            if (!recordState.record) return;
            const records = await this.controller.system.storage.find(recordState.record, undefined, undefined, ["id", recordState.key]);
            for (const record of records) {
                const { changed, next } = mapValue(record[recordState.key]);
                if (changed) await recordState.setInternal(record, next as string);
            }
        } else {
            const globalState = state as GlobalBoundState<string>;
            const current = await globalState.get();
            const { changed, next } = mapValue(current);
            if (changed) await globalState.setInternal(next as string);
        }
    }

    /**
     * 持久化状态名合法性不变量（设计 §3.4，Task 要求 3）：StateMachine 的每条宿主记录
     * （record 作用域，单列扫描）或全局字典（global 作用域）的持久化 currentState 必须
     * 属于当前状态图节点名集合。非法值以 MigrationError fail-fast（信息含 dataContext、
     * 非法值集合与合法集合），随迁移重算事务回滚——迁移完成后不允许存在「下一次交互才
     * 暴露的静默 skip」（TransitionFinder.findNextState 对未知名返回 null）。
     *
     * 辖界：只在迁移执行路径调用（rebuild 计划项触发时，宽口径）；setup/dispatch 不做
     * 全量检查（成本边界），运行期防御非法写入不在迁移不变量的职责内。simulate 模式
     * （级联删除 scope 发现）复用同一检查——模拟事务回滚，发现非法名时按既有降级路径
     * 回退分析性 scope。
     */
    private async assertPersistedStatesLegal(computation: Computation) {
        if (!isStateMachineComputation(computation)) return;
        const state = computation.state?.currentState;
        if (!state) return;
        // 合法集合取自活 handle 的声明（args.states[].name）——迁移时刻的当前状态图。
        const args = computation.args as { states?: Array<{ name?: unknown }> } | undefined;
        const legalNames = new Set(
            (args?.states || []).map(node => node?.name).filter((name): name is string => typeof name === "string"),
        );
        if (!legalNames.size) return;
        const describe = () => `StateMachine ${dataContextPath(computation.dataContext)}`;
        const assertLegal = (values: string[]) => {
            const illegal = [...new Set(values.filter(value => !legalNames.has(value)))].sort();
            if (illegal.length) {
                throw new MigrationError(
                    `${describe()} has persisted currentState values outside the current state graph after migration processing: [${illegal.join(", ")}]. ` +
                    `Legal state names: [${[...legalNames].join(", ")}]. ` +
                    `Provide a state-graph-mapping decision mapping every removed old name, or fix the corrupted persisted state before migrating.`,
                );
            }
        };
        if ("record" in state) {
            const recordState = state as RecordBoundState<string>;
            if (!recordState.record) return;
            const records = await this.controller.system.storage.find(recordState.record, undefined, undefined, ["id", recordState.key]);
            assertLegal(records.map(record => record[recordState.key]).filter((value): value is string => typeof value === "string"));
        } else {
            const globalState = state as GlobalBoundState<string>;
            const current = await globalState.get();
            assertLegal(typeof current === "string" ? [current] : []);
        }
    }

    private async runIncrementalRecompute(computation: Computation, mutationEvents: RecordMutationEvent[]) {
        const events: RecordMutationEvent[] = [];
        // CAUTION event-based property 计算的 handler 合约是「每宿主记录一次、以 record 为输入」
        //  （见 runFullRecompute 的 property 分支）。链式事件驱动到这里时若以 record=undefined 调
        //  writeComputationResult，retrieveLastValue/applyResult 的 property 分支会在 record!.id
        //  处抛出与迁移无关的裸 TypeError，迁移直接失败且 resume 每次走进同一条死路。
        //  event rebuild handler 本身就是全量语义（重算每条宿主记录的值、幂等），
        //  这里对 property 上下文统一退回按宿主记录的全量重建，且整批事件只重建一次。
        let propertyEventRebuildDone = false;
        for (const mutationEvent of mutationEvents) {
            const sourceMaps = this.sourceMapManager.findSourceMapsForMutation(mutationEvent)
                .filter(source => source.computation === computation);
            // 与 live Scheduler 同一去重语义：同一事件命中同一计算的多个 property dep /
            //  多个 eventDep 时只跑一次（详见 Scheduler.buildComputationMutationListener 的 CAUTION）。
            const ranPropertyDepPaths = new Set<string>();
            let ranEventBased = false;
            for (const source of sourceMaps) {
                if ("dataDep" in source && (source as DataBasedEntityEventsSourceMap).dataDep.type === "property") {
                    const pathKey = ((source as DataBasedEntityEventsSourceMap).targetPath || []).join(".");
                    if (ranPropertyDepPaths.has(pathKey)) continue;
                    ranPropertyDepPaths.add(pathKey);
                }
                if (!("dataDep" in source)) {
                    if (ranEventBased) continue;
                    ranEventBased = true;
                    const eventRebuildHandler = getEventRebuildHandler(this.options, dataContextPath(computation.dataContext));
                    if (!eventRebuildHandler) {
                        throw new UnrebuildableComputationError(`Event-based migration requires an approved event rebuild handler for ${dataContextPath(computation.dataContext)}`);
                    }
                    if (computation.dataContext.type === "property") {
                        if (!propertyEventRebuildDone) {
                            propertyEventRebuildDone = true;
                            events.push(...await this.runFullRecompute(computation));
                        }
                        continue;
                    }
                    const result = await eventRebuildHandler({ controller: this.controller, dataContext: computation.dataContext, mutationEvent });
                    events.push(...await writeComputationResult(this.controller, computation, result, undefined, this.options));
                    continue;
                }
                // 与 live Scheduler 的事件路由保持同一守卫：filtered 源的 update 监听挂在物理 base 名上，
                //  必须做成员资格判定并把事件名改写回 filtered 名，否则链式 rebuild 会把
                //  「成员资格事件 + 字段 update」双计，或把 stay-out 记录的更新错误路由进聚合。
                const routedEvent = await this.controller.scheduler.resolveFilteredUpdateEvent(source, mutationEvent, mutationEvents);
                if (!routedEvent) continue;
                const dirtyRecordsAndEvents = await this.controller.scheduler.computeDataBasedDirtyRecordsAndEvents(source as DataBasedEntityEventsSourceMap, routedEvent, this.sourceMapManager);
                for (const [record, event] of dirtyRecordsAndEvents) {
                    events.push(...await this.runOneDirtyComputation(computation as DataBasedComputation, event, record));
                }
            }
        }
        return events;
    }

    private async runOneDirtyComputation(computation: DataBasedComputation, mutationEvent: EtityMutationEvent, record?: Record<string, unknown>) {
        const executionResult = await this.controller.scheduler.executeDataBasedComputation(computation, mutationEvent, record);
        if (executionResult.mode === "skip") return [];
        if (executionResult.mode === "patch") {
            return writeComputationPatch(this.controller, computation, executionResult.result, record, this.options);
        }
        return writeComputationResult(this.controller, computation, executionResult.result, record, this.options);
    }
}

export async function recomputeFilteredMemberships(controller: Controller, oldManifest: MigrationManifest, newManifest: MigrationManifest) {
    // CAUTION filtered entity 的成员资格没有持久化标记（storage 侧为无状态设计，成员资格 = 谓词实时求值）。
    //  - 新增的 filtered entity：为已有的存量成员合成 create 事件（存量非成员从未属于它，不产生 delete）。
    //  - 谓词变更的 filtered entity：按旧/新谓词对基表求值并做成员资格 diff，
    //    进入者合成 create、退出者合成 delete，让依赖它的计算拿到完整的增量输入。
    const events: RecordMutationEvent[] = [];
    // 旧 manifest 从存储读出后 resolvedMatchExpression 是 JSON 反序列化的 raw ExpressionData，
    //  必须归一化成 BoolExp 实例才能传给 storage.find。
    const normalizeMatch = (expression: unknown) => expression ? BoolExp.fromValue(expression as any) : undefined;
    for (const change of getFilteredRecordChanges(oldManifest, newManifest)) {
        const filteredRecord = change.newRecord;
        const baseRecordName = filteredRecord.resolvedBaseRecordName;
        if (!baseRecordName || !filteredRecord.resolvedMatchExpression) continue;
        const matchedRecords = await controller.system.storage.find(baseRecordName, normalizeMatch(filteredRecord.resolvedMatchExpression), undefined, ["*"]);

        if (change.changeType === "added") {
            for (const matchedRecord of matchedRecords) {
                events.push({
                    recordName: filteredRecord.recordName,
                    type: "create",
                    record: matchedRecord as any,
                });
            }
            continue;
        }

        // predicate-changed：旧成员集合来自旧谓词（旧谓词引用的属性可能已被删除——
        // 那类破坏性变更会先被 storage blocking check 拦截，这里可以直接用旧谓词查询新库）。
        // CAUTION 旧成员必须在旧 base 上求值。rebase（同名 filtered 换 base）当前会被
        //  blocking check（physical-path-move: fact record table changed）在 migrate 入口拦截，
        //  这里用 oldRecord 的 base 是防御性正确：若未来 rebase 被支持，旧成员查询不能落在新表上。
        const oldBaseRecordName = change.oldRecord?.resolvedBaseRecordName ?? baseRecordName;
        const oldMatchExpression = normalizeMatch(change.oldRecord?.resolvedMatchExpression);
        const oldMatchedRecords = oldMatchExpression
            ? await controller.system.storage.find(oldBaseRecordName, oldMatchExpression, undefined, ["*"])
            : [];
        const oldIds = new Set(oldMatchedRecords.map(record => String((record as { id: unknown }).id)));
        const newIds = new Set(matchedRecords.map(record => String((record as { id: unknown }).id)));
        for (const matchedRecord of matchedRecords) {
            if (!oldIds.has(String((matchedRecord as { id: unknown }).id))) {
                events.push({
                    recordName: filteredRecord.recordName,
                    type: "create",
                    record: matchedRecord as any,
                });
            }
        }
        for (const oldRecord of oldMatchedRecords) {
            if (!newIds.has(String((oldRecord as { id: unknown }).id))) {
                events.push({
                    recordName: filteredRecord.recordName,
                    type: "delete",
                    record: oldRecord as any,
                    oldRecord: oldRecord as any,
                });
            }
        }
    }
    return events;
}
