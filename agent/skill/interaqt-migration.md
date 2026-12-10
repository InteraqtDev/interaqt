# interaqt Migration Guide

> Use this guide when upgrading an existing interaqt database after changing entities, relations, properties, dictionaries, or computations.

---

## What Migration Does

interaqt migration preserves existing fact data and recomputes derived data from the current reactive declarations.

Phase 1.5 uses a two-step review workflow:

1. Generate a structured diff with `controller.generateMigrationDiff()`.
2. Review the diff, set `status: "approved"`, add explicit decisions, then execute `controller.migrate({ approvedDiff })`.

Migration supports additive schema changes, changed/new computation recompute, downstream propagation, filtered membership rebuild, destructive-scope review, post-backfill constraint verification, and explicit fact-to-computation takeover.

New plain fact properties with a declared `defaultValue` are backfilled for existing rows during migration (before constraint verification), so a new non-null property with a default passes verification without manual SQL. Backfills are listed in the migration plan as `factPropertyBackfills`.

`StateNode.computeValue` and `StateTransfer.computeTarget` are part of a StateMachine computation's function signature: changing them changes the model hash and shows up in the diff as a function change requiring review.

Manifests written by a different manifest generator version are rejected outright — there is no backward-compatible adoption. Startup, diff generation, and migration all fail with an explicit error. After verifying that the current definitions match the existing schema, re-baseline with `controller.createMigrationBaseline()`; if you also changed the model, re-baseline with the old model code first, then run a normal reviewed migration for the model change.

Migration identity for computations requires an explicitly declared type name: a static `displayName` on the computation type (or handle class), or an `_type` string on the computation args. Class names are rejected because minified builds rewrite them. Changing a computation's type shows up in the diff as removed + added and goes through normal review and rebuild.

`ScopedSequence` is migration-managed state, not a recomputable derivation. Adding or changing a scoped sequence requires an explicit seed/no-seed decision, and removing a scoped sequence declaration must be treated as an explicit migration review item because existing `_ScopedSequence_` counter rows are internal state and must not be silently discarded.

Phase 1.5 does not guess or execute rename/copy/merge/split primitives. Rename candidates may be recorded for review, but compute-route migration will still obey physical layout and destructive-change safety gates.

---

## Core APIs

```typescript
await controller.setup(true)
await controller.setup(false)

const diff = await controller.generateMigrationDiff({
  includeFunctionText: false,
  includeDestructiveScope: true,
})

const approvedDiff = {
  ...diff,
  status: 'approved' as const,
  decisions: [
    ...diff.decisions,
    // one explicit decision for every item in diff.requiredDecisions
  ],
}

const dryRunPlan = await controller.migrate({ approvedDiff, dryRun: true })
const plan = await controller.migrate({ approvedDiff, handlers })

await controller.setup({ migrate: { approvedDiff, handlers } })
await controller.createMigrationBaseline()
```

Important exports include:

```typescript
import {
  createMigrationManifest,
  hashMigrationDiff,
  readMigrationManifest,
  writeMigrationManifest,
  MigrationDiffFile,
  MigrationDecision,
  MigrationDecisionRequirement,
  MigrationHandlers,
  MigrationBaselineError,
  PhysicalLayoutChangeError,
  UnrebuildableComputationError,
  AsyncMigrationComputationError,
  DestructiveComputedOutputError,
} from 'interaqt'
```

`setup({ migrate: true })` and bare `controller.migrate()` are intentionally unsupported. Migration execution must carry an approved review artifact.

---

## Recommended Lifecycle

### 1. First Install

Use `setup(true)` only for a fresh install or an intentional test reset. It creates tables, installs indexes/constraints, initializes computation state, and writes the baseline migration manifest.

### 2. Normal Startup

Use `setup(false)` when code and database manifest already match.

If the stored manifest differs from current definitions, `setup(false)` fails before installing the runtime map and tells you to generate and approve a migration diff.

`setup(false)` does not create, change or drop constraints. It reads the database catalog and compares the constraint objects with the declarations (see [Constraint Reconciliation](#constraint-reconciliation)). When they differ, it fails with `ConstraintSetupError` (`error.mismatches` lists each object) and tells you to run a reviewed migration. Two cases do not block startup, and the next migration reconciles them: leftover Transform unique indexes, which cover bound-state columns the model no longer writes or duplicate the current index under a pre-r26 name, and definitions that cannot be read back from the catalog.

### 3. Generate Review Diff

```typescript
const diff = await controller.generateMigrationDiff({
  includeFunctionText: true,
  includeDestructiveScope: true,
})

console.log(diff.changes)
console.log(diff.requiredDecisions)
console.log(diff.safety.blockingChanges)
console.log(diff.safety.destructiveScopes)
```

`changes` includes logical model changes (`record`, `property`, `relation`, `dictionary`), storage changes, and computation changes.

Function text/hash is review evidence only. interaqt does not automatically decide semantic change from `Function.toString()`.

### 4. Approve Decisions

```typescript
const approvedDiff = {
  ...diff,
  status: 'approved' as const,
  decisions: diff.requiredDecisions.map(item => {
    if (item.kind === 'computation') {
      return {
        kind: 'computation' as const,
        id: item.id,
        dataContext: item.dataContext,
        decision: item.recommendedDecision,
        reason: 'reviewed and approved',
      }
    }

    if (item.kind === 'event-rebuild-handler') {
      return {
        kind: 'event-rebuild-handler' as const,
        dataContext: item.dataContext,
        handlerRef: 'ticketStatus',
        reason: 'status can be reconstructed from durable facts',
      }
    }

    if (item.kind === 'async-completion-handler') {
      return {
        kind: 'async-completion-handler' as const,
        dataContext: item.dataContext,
        handlerRef: 'scoreCompletion',
        reason: 'async args contain final value',
      }
    }

    if (item.kind === 'computation-takeover') {
      return {
        kind: 'computation-takeover' as const,
        dataContext: item.dataContext,
        computationId: item.computationId,
        targetType: item.targetType,
        previousAuthority: item.previousAuthority,
        nextAuthority: item.nextAuthority,
        oldDataStrategy: item.oldDataStrategy,
        expectedExistingCount: item.expectedExistingCount,
        expectedHostCount: item.expectedHostCount,
        destructiveScopeRef: item.destructiveScopeRef,
        reason: 'legacy fact output may be discarded and rebuilt by computation',
      }
    }

    return {
      kind: 'destructive-scope' as const,
      dataContext: item.dataContext,
      recordName: item.recordName,
      ids: item.ids,
      reason: 'reviewed exact destructive scope',
    }
  }),
}
```

Approved decisions are audit data. Handler functions are not stored in the diff file.

### 5. Dry Run

```typescript
const dryRunPlan = await controller.migrate({
  approvedDiff,
  dryRun: true,
  handlers,
})

console.log(dryRunPlan.blockingChanges)
console.log(dryRunPlan.rebuildPlan)
console.log(dryRunPlan.deletionScope)
```

Dry-run validates approved decisions, handler references, safety gates, and destructive scope ids. It does not apply schema, recompute data, or write the manifest.

### 6. Execute

```typescript
const plan = await controller.migrate({
  approvedDiff,
  handlers,
})
```

On success, interaqt writes the new manifest and records approved diff metadata in the migration log.

---

## Identity and Model Hash

Phase 1.5 does not require migration-specific `uuid`, `version`, or `migrationKey`.

Default identity comes from stable name paths:

- `entity:Product`
- `property:Product.price`
- `relation:ProductCategory`
- `dictionary:globalProductCount`
- `computation:property:Product.doublePrice:Custom`

If the same kind/name path appears more than once in one model, diff generation fails and asks you to make names explicit.

`uuid` is recorded as an auxiliary review clue when present, but it does not drive migration identity or model hash. This prevents random generated uuids from causing false manifest mismatches.

---

## Computation Decisions

Use computation decisions to control recompute semantics:

```typescript
{ kind: 'computation', id, dataContext, decision: 'changed', reason: 'callback now doubles price' }
{ kind: 'computation', id, dataContext, decision: 'unchanged', reason: 'format-only callback change' }
{ kind: 'computation', id, dataContext, decision: 'state-only', reason: 'state default changed only' }
{ kind: 'computation', id, dataContext, decision: 'unrebuildable', reason: 'requires manual migration' }
```

Rules:

- `changed` is a seed rebuild and propagates downstream output events.
- `unchanged` is not a seed rebuild, but it can still rebuild if an upstream changed output affects it.
- `state-only` rebuilds bound state without propagating output events.
- `unrebuildable` becomes a blocking change.

New computations must be approved as `changed`.

---

## Fact-to-Computation Takeover

Use `computation-takeover` when an existing fact property, entity, or relation becomes controlled by a computation with the same data context.

Supported first-phase strategy:

```typescript
{
  kind: 'computation-takeover',
  dataContext: 'property:Ticket.status',
  computationId: 'computation:property:Ticket.status:Custom',
  targetType: 'property',
  previousAuthority: 'fact',
  nextAuthority: 'computation',
  oldDataStrategy: 'discard-and-rebuild',
  expectedExistingCount: 128,
  expectedHostCount: 128,
  reason: 'status is now derived from durable ticket facts',
}
```

Rules:

- Takeover is never implicit. The diff must contain a required `computation-takeover` item and the approved diff must contain the matching decision.
- The old fact value is discarded as authority. interaqt does not map, merge, rename, copy, or replay old handwritten values.
- The same computation must also have a `kind: 'computation'` decision with `decision: 'changed'`.
- Property takeover recomputes every host record, including hosts whose old value was `null` or missing.
- Property `ComputationResult.skip()` means `null` only for nullable properties. It fails for non-null properties instead of preserving old handwritten data.
- Entity and relation takeover additionally require a matching `destructive-scope` decision with exact ids. Execution re-reads the ids and fails if they changed after review.
- Entity and relation output migration is still limited to data-based `Transform` outputs with stable `sourceRecordId` and `transformIndex` state. Non-`Transform` output computations remain blocked.
- `StateMachine` property takeover is blocked in this phase because bound state cannot yet be rebuilt consistently from old fact values.

Review checklist for takeover:

- Confirm the target really changed from fact authority to computation authority.
- Confirm the old data may be discarded.
- Confirm `expectedExistingCount` and, for properties, `expectedHostCount`.
- For entity/relation takeover, inspect and approve the exact destructive ids.
- Run dry-run after approval; do not reuse a stale approval if counts or ids changed.

---

## ScopedSequence Migration

`ScopedSequence` allocates transactional per-scope counters for number properties. It is intentionally not full-recomputable: migration must seed or explicitly approve empty-state initialization instead of calling the computation for existing rows.

When adding a `ScopedSequence` to an existing property:

```typescript
Property.create({
  name: 'serialNumber',
  type: 'number',
  computation: ScopedSequence.create({
    name: 'projectAssetSerial',
    scope: [
      { name: 'project', type: 'ref', base: Project, path: 'project' },
      { name: 'prefix', type: 'string', path: 'prefix' },
    ],
    initializeFrom: {
      record: Media,
      valuePath: 'serialNumber',
      scope: [
        { name: 'project', path: 'project' },
        { name: 'prefix', path: 'prefix' },
      ],
      aggregate: 'max',
    },
  }),
})
```

Review rules:

- Approve the normal computation review as `decision: 'unrebuildable'`.
- If `initializeFrom` is present, approve the matching `scoped-sequence-seed` decision.
- If `initializeFrom` is absent, approve `scoped-sequence-no-seed` only when the host table is empty and the diff reports `expectedHostCount: 0`.
- `initializeFrom.valuePath` must match the target property and every matched existing row must have a valid numeric value.
- Seed every existing scope that the future property will allocate for. Do not use `initializeFrom.match` to seed only a subset while leaving other existing scopes with unseeded serials.
- Keep a database `UniqueConstraint` over the scope fields and sequence property.
- Changing `scope`, `initialValue`, `step`, `allowManualValue`, or initializer policy changes the allocation signature and requires explicit review.
- Removing a declared `ScopedSequence` must be reviewed explicitly; do not treat it as a harmless removed computation.

Testing rules:

- PGLite/SQLite are useful for local migration tests, but the production gate is real PostgreSQL.
- Run `npm run test:postgres-scoped-sequence` when scoped sequence allocation or migration behavior changes.
- For existing-data migration, test that the next allocation returns `max(existingSerial) + step` for every scope.

---

## Event and Async Handlers

Handler requirements are derived from the rebuild plan: only computations whose output will actually be rebuilt by this migration require handlers. Untouched event-based or async computations do not demand handler decisions.

Event-based computations (and computations without full compute support) in the rebuild plan require external rebuild handlers.

Async computations in the rebuild plan that return `ComputationResult.async()` require external completion handlers.

```typescript
const handlers = {
  eventRebuild: {
    ticketStatus: async ({ record }) => record?.closedAt ? 'closed' : 'open',
  },
  asyncCompletion: {
    scoreCompletion: async ({ args }) => (args as { finalValue: number }).finalValue,
  },
}

await controller.migrate({ approvedDiff, handlers })
```

Handler decisions reference handlers by `handlerRef`. Missing handlers fail fast. Handlers must return a direct final output; returning `ComputationResult.resolved()` or another async marker is rejected.

Do not put migration-only handlers on business model objects. `migrationCompute` and `migrationAsync` are not part of the Phase 1.5 workflow.

---

## Destructive Computed Outputs

Migration refuses destructive computed output unless the approved diff contains an exact matching `destructive-scope` decision.

This covers:

- `_isDeleted_` computed property that deletes host records.
- Transform stale derived row cleanup.
- Entity/relation delete patches.

`generateMigrationDiff({ includeDestructiveScope: true })` reports candidate scopes. `migrate({ dryRun: true })` recalculates actual scope and fails if approved ids differ. Execution recalculates again before recompute.

A rebuild item needs a `destructive-scope` decision only when it can delete stored rows. All three conditions must hold:

- it rebuilds output: the computation is approved as `changed` (a `state-only` decision never writes output, so it never deletes);
- its output can delete records: an entity/relation output, or the `_isDeleted_` hard-deletion property;
- the record whose rows would be deleted exists in the source schema. A record introduced by the same migration has no stored rows: a new entity with a `HardDeletionProperty`, or a new Transform output entity, needs no destructive-scope decision, even when the migration itself creates rows in it and the new `_isDeleted_` deletes some of them.

The diff is generated before the computation decisions, so by default it estimates scopes as if every changed computation rebuilds output. Pass the reviewed computation decisions to get the scope `migrate()` will check: `generateMigrationDiff({ includeDestructiveScope: true, decisions })`. A computation decided `unchanged` or `unrebuildable` then starts no rebuild, so its dependents (for example a `_isDeleted_` that reads its output) no longer report a scope on its account; a dependent is still rebuilt, whatever its own decision, when something else it depends on is rebuilt. A computation decided `changed` starts a rebuild even when its signature did not change, and a changed computation without a decision is still assumed to rebuild its output. Without `decisions`, when you approve a computation as `state-only`, either omit its estimated `destructive-scope` decision or approve it with empty `ids`; approving non-empty ids for a deletion that will not run is a scope mismatch. An empty estimate (`ids: []`) on an existing table does not mean nothing will be deleted. When the diff cannot evaluate the computation (for example, an event-based `_isDeleted_` without handlers), `ids` is empty and `count` is the number of stored rows. Use `migrate({ dryRun: true, handlers })`: it fails with the exact ids to approve.

---

## Constraint Reconciliation

The framework derives physical constraint objects from declarations:

| Declaration | Physical object | Name prefix |
|---|---|---|
| `UniqueConstraint` (also the framework's `_System_` / `_Dictionary_` key constraints) | unique index, partial when `where` is set | `uniq_` |
| `NonNullConstraint` | `CHECK (field IS NOT NULL)` constraint | `uniq_` |
| `Entity.identity` | unique index | `interaqt_ident_` |
| logical `id` of every entity and relation | unique index | `interaqt_id_` |
| `Transform` output (`sourceRecordId`, `transformIndex`) | unique index | `idx_transform_` |

On the tables of the model, indexes and CHECK constraints with these prefixes are framework-owned. Do not create your own objects with these prefixes.

Every migration compares the objects in the database catalog with the declarations:

- **Declared but not installed:** created after recompute and verification.
- **Installed but no longer declared:** dropped.
- **Same name, different definition:** dropped and created again. Examples are changed properties, a changed `where`, or a NonNullConstraint moved to another property.
- **Identical:** no DDL.

Drops run inside the migration transaction **before** recompute, so a relaxed or removed constraint no longer applies to rows the recompute writes. Creates run after verification in the same transaction. A verification failure rolls back the drops too.

The diff lists every difference as a `kind: "constraint"` change with `changeType` `added`, `removed` or `changed`, and with the installed and declared definitions. Removing or redefining a declared guarantee (`UniqueConstraint`, `NonNullConstraint`, `Entity.identity`) also needs a `constraint-removal` decision:

```typescript
{
  kind: 'constraint-removal',
  tableName: requirement.tableName,
  physicalName: requirement.physicalName,
  constraintKind: requirement.constraintKind,
  previousDefinition: requirement.previousDefinition,
  recordName: requirement.recordName,
  constraintName: requirement.constraintName,
  reason: 'slug uniqueness now applies to active channels only',
}
```

The decision pins the object to drop: its table, physical name and the definition text the catalog reported when the diff was generated. If the object changes after review, the decision no longer matches and migration fails before any DDL. Leftover framework-internal indexes (logical id, Transform) are dropped as listed changes without a decision.

On PostgreSQL the framework records a definition fingerprint as an object comment (`interaqt-constraint:v1:...`) when it creates a constraint object. Objects created before fingerprints existed are compared by catalog structure: columns, uniqueness and predicate. Partial-index predicates are compared by reading the server's deparsed predicate. The next migration records the missing fingerprints. If an installed predicate cannot be read back (for example it was edited by hand), the object does not block startup. The next migration lists it as `changed` and rebuilds it to the declared definition. SQLite compares the stored `CREATE INDEX` statement.

Databases migrated by interaqt 4.11.2 or earlier may still hold removed constraints, or an older definition under a constraint's name. `setup(false)` reports them. Run `generateMigrationDiff()` and `migrate({ approvedDiff })` even when the model hash is unchanged; the diff then contains only the constraint changes.

`createMigrationBaseline()` checks tables and columns, not constraint objects. After a baseline, `setup(false)` reports any constraint differences, and a reviewed migration reconciles them.

---

## Safety Gates

Approved diff cannot bypass core safety gates:

- Fact physical path moves remain blocked.
- Fact destructive schema changes remain blocked.
- Entity/relation output replacement still needs previous manifest ownership proof.
- Fact-to-computation takeover requires explicit `computation-takeover` approval and, for entity/relation targets, exact destructive-scope approval.
- ScopedSequence additions/changes require explicit seed/no-seed review and are not ordinary recompute changes.
- ScopedSequence removals require explicit review before the declaration disappears from the manifest.
- Async computations require an approved async completion decision and runtime handler.
- Event-based computations without full compute require an approved event rebuild decision and runtime handler.
- Destructive computed output requires exact approved ids.
- Unique/non-null constraints are verified after backfill and before post-recompute indexes/constraints are created.
- Removing or redefining a UniqueConstraint, NonNullConstraint or Entity.identity requires an exact `constraint-removal` decision.
- Before the manifest is written, the constraint objects in the catalog must match the declarations exactly; otherwise the migration rolls back.

---

## Baseline Existing Databases

If an existing database has no migration manifest, normal setup and migration fail.

Use `createMigrationBaseline()` only when current definitions exactly match the existing schema:

```typescript
await controller.createMigrationBaseline()
```

Baseline creation fails if schema planning reports missing DDL or blocking changes. Do not use baseline to skip a real model change.

---

## Resume Behavior

Migration writes:

- `__interaqt_migration_manifest`
- `__interaqt_migration_log`
- `__interaqt_migration_lock`
- `__interaqt_migration_operation_log`

Resume is keyed by both `modelHash` and `approvedDiffHash`, so the same model with different review decisions does not reuse the wrong failed run.

Schema DDL, verification, post-recompute constraints, and manifest write use operation-log markers. Computation rebuild resume is phase-level, not per-computation checkpoint.

`migrate()` holds the bookkeeping lock from the start of the run until the run ends:

- **Success.** The success record and the lock release commit in the same transaction as the manifest.
- **Failure in the process.** When `migrate()` throws, it records the run as failed and releases the lock before the error reaches the caller. This also holds when recording the failure fails. The error the caller sees is the original cause, and any bookkeeping failure is appended to its message.

A held lock therefore means one of three things:

- A migration is running.
- The migrating process died.
- The database could not run the release statement. The error then says `Could not release the migration lock held by <id>`.

In each case, later runs fail with `Migration is already running: <id>`. After confirming no migration is actually running, call `controller.forceReleaseMigrationLock()` and retry; the failed run is then resumed through the normal resume path.

---

## Common Failure Messages

### `Model manifest mismatch`

You called `setup(false)` with changed model definitions. Run `controller.generateMigrationDiff()`, approve it, then call `controller.migrate({ approvedDiff })`.

### `Migration requires an approved diff`

You called migration without reviewed input. Generate and approve a diff first.

### `Migration approvedDiff is stale`

The diff was generated for a different database manifest or current model. Generate a fresh diff and review it again.

### `Missing migration decision`

Every current required decision must have exactly one matching decision in the approved diff. Execution rebuilds the expected diff and does not trust a user-edited `requiredDecisions` list as the source of truth.

### `Migration removes or redefines ... constraint ... without an approved decision`

The migration drops a UniqueConstraint, NonNullConstraint or Entity.identity object that the database still holds. Review the `constraint-removal` requirement in the generated diff and add it to `decisions`. If the error is `constraint removal decision does not match a required review item`, the installed object changed after the diff was generated: regenerate the diff and review it again.

### `The database's constraint objects do not match the declared model`

`setup(false)` found constraint objects that differ from the declarations: missing objects, objects that are no longer declared, or same-name objects with another definition. Startup does not change constraints. Run `generateMigrationDiff()`, review the `kind: "constraint"` changes, and run `migrate({ approvedDiff })`. This works when the model hash is unchanged, which is the case for databases migrated by interaqt 4.11.2 or earlier.

### `Missing migration event rebuild handler`

The approved diff references an event rebuild handler, but `migrate({ handlers })` did not provide it.

### `Missing migration async completion handler`

The approved diff references an async completion handler, but `migrate({ handlers })` did not provide it.

### `Migration is already running`

Another process holds the migration lock, a previous migration process died without releasing it, or an earlier `migrate()` reported `Could not release the migration lock`. A `migrate()` call that fails with any other error has already released its lock. Confirm no migration is running, then call `controller.forceReleaseMigrationLock()` and retry.

### `The migration is committed ..., but recording its completion failed`

The schema, data and manifest are migrated; only the final bookkeeping write failed. Do not retry the migration. `controller.setup()` works with the migrated database.

### `physical-path-move`

A fact record/property/relation moved physical storage location. Phase 1.5 will not guess a copy/rename.

### `destructive-computed-output`

Migration would delete computed output or host records. Inspect `diff.safety.destructiveScopes` and dry-run `deletionScope`, then approve exact ids only when intended.

### `Migration computation takeover requires an approved changed computation decision`

A takeover decision only authorizes discarding old fact output. It does not replace the normal computation review decision. Add a matching `kind: 'computation'` decision with `decision: 'changed'`.

### `Computation takeover count mismatch` / `host count mismatch` / `destructive scope mismatch`

The database changed after the diff was reviewed. Generate a fresh diff, review the new counts or ids, and approve again.

### `StateMachine computation takeover requires a state rebuild handler`

This phase does not support converting handwritten properties to `StateMachine` control because bound state cannot yet be rebuilt safely.

---

## Safe Migration Checklist

- [ ] Run `controller.generateMigrationDiff({ includeDestructiveScope: true })`.
- [ ] Review logical model changes, storage changes, function hashes/text, required decisions, and safety output.
- [ ] Add one explicit decision for every required decision.
- [ ] For fact-to-computation takeover, approve both `computation-takeover` and the matching `computation: changed` decision.
- [ ] For ScopedSequence changes, approve `computation: unrebuildable` plus matching seed/no-seed decisions, and verify every existing scope is seeded.
- [ ] For entity/relation takeover, approve the exact destructive ids and rerun dry-run if the database changed.
- [ ] Provide runtime handlers for event rebuild and async completion decisions.
- [ ] Run `controller.migrate({ approvedDiff, dryRun: true, handlers })`.
- [ ] Confirm `blockingChanges` is empty and `rebuildPlan` is expected.
- [ ] Confirm destructive scopes match exactly when cleanup is intentional.
- [ ] Run `controller.migrate({ approvedDiff, handlers })`.
- [ ] Run integration tests for the production driver, especially PostgreSQL/MySQL. For ScopedSequence, run `npm run test:postgres-scoped-sequence`.
