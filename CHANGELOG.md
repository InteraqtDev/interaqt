# Changelog

## [4.16.1](https://github.com/InteraqtDev/interaqt/compare/v4.16.0...v4.16.1) (2026-12-29)

### Bug Fixes

* **runtime:** lock each related row by its own id column in lockRecord ([4e7ce63](https://github.com/InteraqtDev/interaqt/commit/4e7ce63406603044fc464b6b973e5b496f054ba0))
* **runtime:** take atomic row locks in id order whatever the query plan ([0e0fa67](https://github.com/InteraqtDev/interaqt/commit/0e0fa67c5710102ac04409cf6511c556ab0b73fa))

## [4.16.0](https://github.com/InteraqtDev/interaqt/compare/v4.15.0...v4.16.0) (2026-12-22)

### Bug Fixes

* **runtime:** keep initial values that may read storage on their own write (review B-1, N-5) ([de07f58](https://github.com/InteraqtDev/interaqt/commit/de07f582109d496787e5ce99a15a4564e3d0fc46))
* **runtime:** keep separate initial value writes for records with computed properties ([2a42a3f](https://github.com/InteraqtDev/interaqt/commit/2a42a3f9ca6b8e996838c2d3e77433d786b49856))
* **runtime:** reject a truthy hard-deletion value in merged initial values (review N-2) ([cde3b97](https://github.com/InteraqtDev/interaqt/commit/cde3b978dbee9207c4ac3abffc6c8e24de83dcfc))
* **runtime:** write pending initial values before an initial computeValue accesses the database (review B-1, B-2) ([c436c41](https://github.com/InteraqtDev/interaqt/commit/c436c4189c5448bd0c47ec3362451170a6b35457))

### Performance Improvements

* **runtime:** apply independent initial values of a created record in one write ([2c1338b](https://github.com/InteraqtDev/interaqt/commit/2c1338be41016b5bf786c527f537a9c01c34c162))

## [Unreleased]

Minor release: one new, optional field on property computation handles. Models need no change, and stored values and events are the
same as in 4.15.0.

### Performance

* **runtime:** the initial values that the property computations of a created record contribute independently of each other are
  written in one internal update instead of one read and one update per property. This covers aggregations, RealTime,
  StateMachine, and ScopedSequence whose scope reads no computed property. An initial `computeValue` that accesses the database
  still sees every initial value computed before it: those are written first. Custom, hard-deletion properties, the
  properties a filtered entity or relation depends on, and every property of a record that has `computed` properties keep their own
  write.

### Features

* **runtime:** a custom property computation handle can declare `initialValueIndependent` to take part in the merged write. A handle
  that does not declare it behaves as before.

## [4.15.0](https://github.com/InteraqtDev/interaqt/compare/v4.14.2...v4.15.0) (2026-12-11)

### Features

* **migration:** estimate the diff's destructive scope under reviewed computation decisions ([bc8bcbc](https://github.com/InteraqtDev/interaqt/commit/bc8bcbcbb7f1b8bf4091a1497adcce6af1472302)), closes [one2x-ai/mesh#5372](https://github.com/one2x-ai/mesh/issues/5372)

### Bug Fixes

* **runtime:** read existing PostgreSQL tables and columns from pg_catalog, independent of the role's privileges ([c73dde3](https://github.com/InteraqtDev/interaqt/commit/c73dde3b2e3ac0230f14cc54da4424b6f58d8b19))

## [Unreleased]

Minor release: a new, optional argument of `generateMigrationDiff`. A call without it returns the same diff as 4.14.2.

### Features

* **migration:** `generateMigrationDiff({ includeDestructiveScope: true, decisions })` estimates the destructive scope under the
  given `computation` decisions, with the same selection of rebuild starting points `migrate()` executes. A computation decided
  `unchanged` or `unrebuildable` no longer starts a rebuild in the estimate, so its dependents no longer report a scope on its
  account (a dependent is still rebuilt, whatever its own decision, when something it depends on is rebuilt). Before, the diff
  assumed that every changed computation rebuilt its output: a Transform reviewed as `unchanged` still demanded a
  `destructive-scope` decision for a hard-deletion property two hops downstream, a scope `migrate()` never checks. A computation
  the reviewer decides to rebuild is a starting point even when its signature did not change, and a changed computation without a
  decision keeps the conservative assumption. The other review items of the diff do not depend on the decisions. The plan the
  scope is estimated under is exported as `buildDestructiveScopeRebuildPlan`, next to `buildAffectedRebuildPlan`
  ([one2x-ai/mesh#5372](https://github.com/one2x-ai/mesh/issues/5372)).

## [4.14.2](https://github.com/InteraqtDev/interaqt/compare/v4.14.1...v4.14.2) (2026-12-04)

### Bug Fixes

* **migration:** release the migration lock on every in-process failure ([0c22906](https://github.com/InteraqtDev/interaqt/commit/0c22906173d3d43d3233451a964ef36a07a57842))

## [4.14.1](https://github.com/InteraqtDev/interaqt/compare/v4.14.0...v4.14.1) (2026-12-04)

### Bug Fixes

* **migration:** do not query records absent from the pre-migration schema ([b0ead62](https://github.com/InteraqtDev/interaqt/commit/b0ead62253e1568acdb82143d642af32f6eb5db3)), closes [#55](https://github.com/InteraqtDev/interaqt/issues/55) [#66](https://github.com/InteraqtDev/interaqt/issues/66)

## [4.14.0](https://github.com/InteraqtDev/interaqt/compare/v4.13.0...v4.14.0) (2026-11-19)

### Features

* **storage:** add Property.excludeFromOldRecord to skip a column in the pre-update read ([71104e5](https://github.com/InteraqtDev/interaqt/commit/71104e5de966ebca39175970dbb3653914878a07)), closes [one2x-ai/mesh#3283](https://github.com/one2x-ai/mesh/issues/3283)

### Bug Fixes

* preserve update semantics for excluded old record columns ([8975ffe](https://github.com/InteraqtDev/interaqt/commit/8975ffea5f037544bdc4e42faa3f10ae687de6d2))

### Performance Improvements

* **runtime:** read only consumed columns in StateMachine and Transform lock re-reads ([3f5e8bf](https://github.com/InteraqtDev/interaqt/commit/3f5e8bf8c2b6b66b953eb128b1f40abb86d7e925)), closes [one2x-ai/mesh#3283](https://github.com/one2x-ai/mesh/issues/3283)

## [Unreleased]

Minor release: a new, opt-in property declaration. Properties without it behave exactly as in 4.13.0.

### Features

* **storage:** `Property.create({ ..., excludeFromOldRecord: true })` leaves a value column out of the
  pre-update read of `storage.update` ("find record for updating"), so the `oldRecord` of the record's
  update events (`storage.listen`, `RecordMutationSideEffect`, computation event views) does not
  contain it. It is meant for wide fact columns (long text, JSON, embedding vectors) whose old value no
  consumer needs; without it every update, including the write of each StateMachine transition, reads
  the whole row ([one2x-ai/mesh#3283](https://github.com/one2x-ai/mesh/issues/3283)). Update events
  produced for the record inside another record's update (in-place `&` link data, combined records)
  drop the column as well. Writes, `find`, create and delete events are unchanged, and the declaration
  is not part of `modelHash`. Setup throws `ComputationProtocolError`, naming the record and property,
  when a framework consumer needs the old value: the property is `computed`, has a `computation` or a
  `defaultValue`, or is part of `Entity.identity`; the record declares a `computed` property; the
  record is a filtered view or an input of a merged record; a records dataDep on the record filters on
  it in its `match`; a StateMachine trigger or eventDep names it in a `record` or `oldRecord` pattern
  of an update; a `ScopedSequence` uses it as a scope value field. Reading the column through a dataDep
  `attributeQuery` and filtering a filtered entity on it stay allowed. A write to an excluded
  column invalidates its dependencies even when the new value is `undefined`. Standalone
  `DBSetup` validates the storage rules as well. Global dependency updates and migration rebuilds
  apply the same exclusions to synthetic update snapshots. See
  `agent/agentspace/knowledge/usage/02-define-entities-properties.md` § Excluding a column from oldRecord.

## [4.13.0](https://github.com/InteraqtDev/interaqt/compare/v4.12.0...v4.13.0) (2026-10-30)

### Features

* **migration:** declare read compatibility in the manifest and honor it in setup ([c320fea](https://github.com/InteraqtDev/interaqt/commit/c320fea369c1f08e95e50be728072b6be547fda1)), closes [one2x-ai/mesh#2826](https://github.com/one2x-ai/mesh/issues/2826)
* **runtime:** accept the previous release's model hash in setup with a live schema superset check ([eafa894](https://github.com/InteraqtDev/interaqt/commit/eafa894440d797743f015fa7dc3a37b1a9ec6b39)), closes [one2x-ai/mesh#2826](https://github.com/one2x-ai/mesh/issues/2826)
* **runtime:** extend the setup superset check to manifest differences and constraint objects ([e140ed9](https://github.com/InteraqtDev/interaqt/commit/e140ed90a88fe8e8cd2ceed404ff84c473c62b5e)), closes [one2x-ai/mesh#2826](https://github.com/one2x-ai/mesh/issues/2826)

## [Unreleased]

Minor release: new N-1 attach capabilities. Attaching with an unchanged model, and attaching to
databases whose manifest carries no compatibility declaration, behave exactly as in 4.12.0.

### Features

* **migration:** a migration now declares its own read compatibility. `migrate()` classifies the
  migration from the approved diff and writes `compatibleFrom: [previous modelHash]` into the
  manifest when code built for the previous model can keep reading the database (`[]`
  otherwise); the classification and its reasons are kept in `manifest.compatibility`,
  reported provisionally by `generateMigrationDiff()` (`diff.compatibility`) and finally by
  `migrate()` (`plan.compatibility`). Not compatible: a record or attribute removed, moved, or
  retyped; a constraint object added, removed, or changed on a table the previous model uses; an
  existing computation changed, removed, or taking over a fact property (unless approved as
  `'unchanged'`); a StateMachine state remap; a new fact property on an existing record that
  relies on an application-side default. Only the immediately previous model is declared
  ([one2x-ai/mesh#2826](https://github.com/one2x-ai/mesh/issues/2826)).
* **runtime:** `controller.setup(false)` admits a model the database's migration declared
  compatible, with no option (`manifestMode: 'declared-compatible'`), so the previous release
  can restart on a migrated database (rollback, an old pod restarting during a canary). The
  explicit override `setup({ install: false, acceptModelHashes })` (object form only, at most 2
  hashes; `manifestMode: 'accepted'`) admits listed hashes, for manifests without a declaration.
  Both paths decide in one function and then run a superset check (`requireSchemaSuperset`,
  default `true`) that throws `SchemaSupersetError` listing every problem: a record or attribute
  the database's manifest model lacks, moves, or retypes (the migration planner's
  blocking-change rules), a table or column missing from the live catalog, an incompatible column
  type, or a constraint object that differs from the declared ones — an extra `UniqueConstraint`
  or `NonNullConstraint` added by the newer model counts as incompatible. When a model is not
  admitted, the `Model manifest mismatch` error is unchanged for manifests without a declaration
  and an empty accept set; otherwise it adds the database hash, the declared hash, the
  manifest's `compatibleFrom`, the accept set, and the incompatibility reasons. Every successful
  attach logs `manifestMode: exact | declared-compatible | accepted`, `declaredModelHash`, and
  `acceptedModelHash` through `system.logger.info` (label `setup`). The guarantee is read
  compatibility only: rows the older code inserts hold NULL in fact columns the newer model added
  (no database DEFAULT, no backfill when the newer release attaches again), and computed
  properties the newer model added are not maintained by the older code. Design record:
  `docs/setup-accept-model-hashes/`.

## [4.12.0](https://github.com/InteraqtDev/interaqt/compare/v4.11.2...v4.12.0) (2026-10-13)

### Features

* **runtime:** isolate and report retention maintenance failures ([#59](https://github.com/InteraqtDev/interaqt/issues/59)) ([a24cbb3](https://github.com/InteraqtDev/interaqt/commit/a24cbb330f428e0a827d6bb6f1a16435a0e7f652)), closes [#57](https://github.com/InteraqtDev/interaqt/issues/57) [#57](https://github.com/InteraqtDev/interaqt/issues/57)

### Bug Fixes

* **migration:** reconcile constraint objects with the declared constraints ([#58](https://github.com/InteraqtDev/interaqt/issues/58)) ([20438a7](https://github.com/InteraqtDev/interaqt/commit/20438a7eb3c97dae59a70b2de325626e0866121a)), closes [one2x-ai/mesh#1674](https://github.com/one2x-ai/mesh/issues/1674)
* **runtime:** upgrade retention and async-task cleanup transactions to SERIALIZABLE on demand ([#57](https://github.com/InteraqtDev/interaqt/issues/57)) ([3bc6d26](https://github.com/InteraqtDev/interaqt/commit/3bc6d2645377bf5b3def87b123d14091a3ea9394))

## [4.11.2](https://github.com/InteraqtDev/interaqt/compare/v4.11.1...v4.11.2) (2026-10-10)

### Bug Fixes

* **migration:** require destructive-scope approval only when stored rows can be deleted ([#56](https://github.com/InteraqtDev/interaqt/issues/56)) ([613e0fe](https://github.com/InteraqtDev/interaqt/commit/613e0fe8f0e0118081957a62fb40200c7330b867)), closes [#55](https://github.com/InteraqtDev/interaqt/issues/55) [#54](https://github.com/InteraqtDev/interaqt/issues/54)

## [4.11.1](https://github.com/InteraqtDev/interaqt/compare/v4.11.0...v4.11.1) (2026-10-03)

### Bug Fixes

* **runtime:** preserve transactions on idempotency conflicts ([#52](https://github.com/InteraqtDev/interaqt/issues/52)) ([9ffbcd7](https://github.com/InteraqtDev/interaqt/commit/9ffbcd745dae78c17504127d0b1e590c8b7ac33d))

## [4.11.0](https://github.com/InteraqtDev/interaqt/compare/v4.10.1...v4.11.0) (2026-09-18)

### Features

* **migration:** map StateMachine persisted currentState when the state graph changes ([21cebbd](https://github.com/InteraqtDev/interaqt/commit/21cebbdadb15a8a6b01ba4dea8cbe3a86bb6e542))

## [Unreleased]

## [4.10.1](https://github.com/InteraqtDev/interaqt/compare/v4.10.0...v4.10.1) (2026-09-05)

Runtime-derived definitions no longer linger in the user-declaration registries; a
controller graph is collectable after `system.destroy()`. Design and audit record:
`docs/controller-retention-via-property-instances/`.

### Bug Fixes

* **core/runtime/storage:** runtime-derived definitions are no longer registered into
  the Klass static registries. Framework paths that synthesize definitions during
  `setup` / migration / storage compilation (bound-state system properties for
  `RecordBoundState` computations, merged discriminator columns, transformed merged
  items, virtual base entities/relations, rebased filtered input relations) previously
  called `Entity/Relation/Property.create()`, so every `Controller` setup permanently
  registered a batch of controller-bound definitions: registry lengths grew monotonically
  with each construct → `setup(true)` → destroy cycle, and the bound-state property
  `defaultValue` closure captured the whole `RecordBoundState` (which holds the
  controller), keeping Controller / System / Database reachable after `destroy()`
  (observed as ~250 MB RSS growth per cycle on a PGLite application aggregate).
  These paths now use the non-registering `derive` construction and the closure captures
  only the plain default value. After `await system.destroy()` plus dropping references,
  no framework-side static structure holds the controller graph and all three objects
  are garbage-collectable. `stringifyAllInstances()` output no longer contains
  system-bound properties (`_..._bound_...`) or storage-synthesized merged definitions —
  it now serializes exactly the user declaration graph (no reader depended on the old
  output; the migration manifest never read the registries). Enforced by
  `tests/runtime/derivedDefinitionRetention.spec.ts` and
  `tests/core/runtimeCreateSiteAllowlist.spec.ts`.

### Features

* **core:** `Entity.derive(args)` / `Relation.derive(args)` / `Property.derive(args)` —
  the single construction path for framework-internal derived definitions: same
  declaration-time validation as `create()`, but the instance is not registered into
  `instances`, does not participate in `stringifyAllInstances()`, and always gets a
  fresh uuid. This is an internal path used by the framework's setup / migration /
  storage compilation stages; application code should keep using `create()` for
  declarations.

### Docs

* `agentspace/knowledge/controller-lifecycle-and-declaration-registry.md` (new) documents
  the declaration-registry design scope, the derived-definition `derive` path, both
  retention-chain families with causal evidence, and the controller end-of-life contract
  (`system.destroy()` + drop references; `Controller.teardown()` is the separate
  controller-replacement tool). `agent/agentspace/knowledge/usage/13-testing.md` gains a
  "Controller lifecycle and cleanup" section.

## [4.10.0](https://github.com/InteraqtDev/interaqt/compare/v4.9.0...v4.10.0) (2026-08-17)

Declarative `Entity.identity` application natural keys. Design and audit record:
`docs/application-key-occupancy/`.

### Features

* **core/runtime/storage:** declarative `Entity.identity` (application natural key)
  ([dfc8228](https://github.com/InteraqtDev/interaqt/commit/dfc8228f7f7f96eeee49d0cfd32afa4e7cd7d951)).
  Named properties are total, unique, and immutable. Logical create is set-semantic
  (`INSERT ... ON CONFLICT (identity columns) DO NOTHING`): an existing key resolves
  to the stored row, drops this attempt's payload, and emits no create event.
  Dedicated unique index and column `NOT NULL` — not UniqueConstraint / NonNullConstraint.
  Occupancy (handshake tokens, one-time tickets) is Transform register + StateMachine
  consume + `Entity.retention`, distinguished by `DispatchResponse.effects` plus query.
  Adding identity to an existing entity is additive unique-index DDL; duplicate keys
  or NULL identity columns fail migration verification. MySQL setup fail-fasts.

### Docs

* Usage, generator, README, AGENTS.md, and storage USAGE_GUIDE / IMPLEMENTATION_DETAILS
  document `Entity.identity`, the occupancy result table, `expiresAt` vs retention clocks,
  TTL re-register, and Transform full-rebuild set semantics. Application `CREATE TABLE`
  as an occupancy backend is an anti-pattern. UniqueConstraint remains duplicate-is-error;
  identity is set-semantic observe.

## [4.9.0](https://github.com/InteraqtDev/interaqt/compare/v4.8.0...v4.9.0) (2026-08-16)

First-class post-commit (stage P) completion and recoverable rerun APIs.
Design and audit record: `docs/post-commit-side-effect-guarantees/`.

### Features

* **runtime:** first-class post-commit phase completion and recoverable rerun
  ([2f8a073](https://github.com/InteraqtDev/interaqt/commit/2f8a073f5be70d26c97fa5fb159676d3c7b4140d)).
  `DispatchResponse.postCommitPhase` (`complete` | `failed` | `notRun`) plus
  `isPostCommitPhaseComplete` report whether this response's stage P
  (`EventSource.postCommit` and `RecordMutationSideEffect`) ran and succeeded.
  Stage P failures still do not set `result.error` and do not roll back facts.
  Default idempotent replay still skips stage P (`replayed` → `notRun`).
  `controller.rerunCreateMutationSideEffects({ recordName, id })` reconstructs a
  create mutation from storage; `controller.rerunPostCommit` reruns `postCommit`
  with this response's resolve/`afterDispatch` values. Public export:
  `SideEffectError`, `PostCommitRerunError`. Update/delete mutation side effects
  cannot be reconstructed; a create rerun `complete` is not first-P complete.

### Docs

* Usage, generator, README, and pattern guides distinguish stage A (`result.error`)
  from stage P (`isPostCommitPhaseComplete`). Official composition after admit-dedup
  or idempotent replay uses the rerun APIs; do not treat duplicate errors as success
  or pass a loaded storage row as `postCommit` data.

## [4.8.0](https://github.com/InteraqtDev/interaqt/compare/v4.7.0...v4.8.0) (2026-08-11)

Explicit property type extension for Entity/Relation plugin columns. Design and
audit record: `docs/property-type-extension/`.

### Features

* **core/storage:** explicit property type extension via `definePropertyType`
  ([cb48c07](https://github.com/InteraqtDev/interaqt/commit/cb48c0731d782afdbfb07ed02f0b2a7378455324)).
  Built-in logical types stay closed (`string`/`number`/`boolean`/`timestamp`/
  `object`/`id` + `json` alias). Adapters register per-dialect `fieldType`,
  optional symmetric `toDB`/`fromDB` codecs, and opt-in Match compilers.
  Physical extension applies to Entity/Relation **Property** columns only;
  `Dictionary.create` remains builtin-only (fixed `_Dictionary_` JSON KV);
  `PayloadItem` keeps its independent payload whitelist.
  Migration logical signatures include property/dictionary `args`.
  Public exports: `definePropertyType`, `PropertyTypes`, `ALLOWED_PROPERTY_TYPES`,
  `resetPropertyTypeRegistryForTests`, resolve/codec helpers and related types.

### Docs

* Usage/API guides document `definePropertyType`, Property vs Dictionary vs
  PayloadItem type contracts, opt-in Match operators on extended columns, and the
  removal of driver unknown-type DDL passthrough. See usage
  `02-define-entities-properties.md`, `11-global-dictionaries.md`,
  `07-payload-parameters.md`, `12-data-querying.md`, `14-api-reference.md`,
  `18-api-exports-reference.md`, `19-common-anti-patterns.md`.

### Breaking changes

* **storage/drivers:** `Database.mapToDBFieldType` no longer passthrough-returns
  unrecognized logical type strings into DDL. Unknown types throw. Applications
  that previously relied on silent passthrough of plugin type names (for example
  `type: 'vector'` before the r23 create whitelist, or internal callers that
  bypassed create) **must** register via `definePropertyType` with per-dialect
  `storage` and declare Property columns with that logical name. Builtin JSON
  mapping strings are unchanged (pinned for migration hash stability).

## [4.7.0](https://github.com/InteraqtDev/interaqt/compare/v4.6.0...v4.7.0) (2026-08-11)

### Features

* **runtime:** declarative Condition admission locks and business transactions ([92e8e70](https://github.com/InteraqtDev/interaqt/commit/92e8e70525717a55ab8304c35c374a3e35d55164))
* **runtime:** hard-fail dispatch inside non-BT storage transactions ([a7f6ec8](https://github.com/InteraqtDev/interaqt/commit/a7f6ec856eafee428f327b627ad7648058ef85b8))
* **runtime:** sequence ranges, dispatch idempotency, and entity retention ([c9f6a64](https://github.com/InteraqtDev/interaqt/commit/c9f6a64270c05a0f0a95aab4c05084ba9a44e129))
* **runtime:** atomic contiguous sequence ranges via `storage.atomic.reserveSequenceRange`
  (`SequenceRange`); `nextSequenceValue` shares the same upsert kernel. Drivers with
  atomic sequence capability always ensure `_ScopedSequence_` at install and migration
  (no Property-declaration gate). Transform/Custom callbacks receive
  `ComputationActionContext` with official `this.atomic`.
* **runtime:** optional Interaction/EventSource `idempotency` with first-class
  `DispatchResponse.outcome: 'applied' | 'replayed'`, unique admit→open dispatch pipeline,
  internal `_DispatchIdempotency_` ledger, and `IdempotencyError` (`IDEMPOTENCY_IN_FLIGHT` /
  `IDEMPOTENCY_CONFLICT`).
* **runtime/core:** declarative `Entity.retention` (`forever` | `cap` | `ttl`) and
  `controller.maintainEntityRetention` (optional post-dispatch auto-hook, default off).
  Separate from `cleanupAsyncTasks`.

### Docs

* Usage and generator guides document `this.atomic.reserveSequenceRange`, `outcome`-based
  idempotent retry, and `maintainEntityRetention`. Removed dual Transform/Custom atomic
  access tables, multi-row `nextSequenceValue` loops, effects-scanning-as-replay, and
  hand-written prune as official patterns.

Path uniqueness for transactions and `dispatch` (design:
`docs/tx-dispatch-path-uniqueness/`). Builds on declarative Condition admission
locks and `controller.runInBusinessTransaction` (product commit after 4.6.0;
see usage `06-attributive-permissions.md` for the full FR-01/FR-02 contract).

### Breaking changes

* **runtime:** `controller.dispatch` inside a **non-business-transaction** active
  storage transaction now throws `BusinessTransactionBoundaryError` with
  `code: 'DISPATCH_IN_NON_BT_TRANSACTION'`.
  * **Must migrate** — this is a hard runtime error, not an optional suggestion.
  * Legal: top-level `dispatch` (no outer storage transaction); sequential
    `dispatch` inside `controller.runInBusinessTransaction`; pure
    `storage.runInTransaction` with **no** `dispatch`.
  * Illegal: `storage.runInTransaction` (or any non-BT-owned active storage
    transaction) wrapping `controller.dispatch`. The framework does **not**
    auto-upgrade bare `runInTransaction` into a business transaction.

#### Forced migration table

| Old pattern | Required replacement |
|-------------|----------------------|
| `storage.runInTransaction` + `controller.dispatch` | `controller.runInBusinessTransaction` (storage writes + sequential `dispatch` in the callback) |
| Hand-written Condition row locks / `FOR UPDATE` | `Condition.locks` + `AdmissionSnapshot` |
| `event.error` / mutating payload to pass rejection or context | `{ allowed: false, code }` / `{ allowed: true, context }` → `event.context.admission` |
| Business branching on duck-typed `error.type === 'condition check failed'` | `InteractionGuardError.code` (or soft `result.error.code`) and `conditionName` when needed |

#### Boundary error codes (`BusinessTransactionBoundaryError.code`)

| Code | When |
|------|------|
| `DISPATCH_IN_NON_BT_TRANSACTION` | `dispatch` while a non-BT storage transaction is active |
| `NESTED_STORAGE_TRANSACTION` | `runInBusinessTransaction` started inside an existing storage transaction |
| `REENTRANT` | Nested / re-entered business transaction |
| `SAVEPOINT_UNSUPPORTED` | Driver lacks SAVEPOINT |
| `ABORTED` | `dispatch` after the business transaction has already aborted |
| `TRANSACTIONS_UNSUPPORTED` | Driver lacks transactions (BT entry; top-level dispatch still surfaces `TransactionCapabilityError` where applicable) |

### Deprecations

* **`ConditionError`**: historical factory/shape; still exported. Runtime guard
  failures are `InteractionGuardError`. Prefer `code` / `conditionName` /
  `details` for business branching. Do not treat duck-typed `type:
  'condition check failed'` as the sole discriminant.

### Docs

* Usage, generator, `AGENTS.md`, and `README.md` document the hard failure and
  migration table; bare `runInTransaction` + `dispatch` is no longer described
  as a soft “prefer BT” path.

## [4.6.0](https://github.com/InteraqtDev/interaqt/compare/v4.5.0...v4.6.0) (2026-08-10)

Accidental extra `release-it minor` after 4.5.0. **No product code changes relative to
4.5.0** (same feature set; see 4.5.0 notes). Safe to install; `latest` may resolve here.

## [4.5.0](https://github.com/InteraqtDev/interaqt/compare/v4.4.0...v4.5.0) (2026-08-10)

Entity identity consistency: logical `id` is the single application identity and Relation
reference key. Design and audit record:
`docs/entity-identity-and-relations/`.

### Features

* **runtime/storage:** single logical-id identity with optional create-time ids
  ([fcfe2b9](https://github.com/InteraqtDev/interaqt/commit/fcfe2b9ce4d1182bdee08bf5ba1a54ad7a673b14))
  * Framework UNIQUE INDEX on each non-filtered entity/relation physical `idField`
    (hashed column name, not literal `"id"`; one index per base record on combined tables),
    emitted via `createUniqueIndexSQL` outside the user `UniqueConstraint` pipeline so MySQL
    (`constraints.unique === false` for user TEXT attributes) still gets fail-loud identity
    uniqueness. Setup re-entry treats “index already exists” as success.
  * `storage.create` may omit `id` (framework allocation) or supply a driver-compatible unique
    id; integer drivers advance the sequence on external ids (`noteAllocatedId`) so subsequent
    auto ids cannot collide in-process.
  * `storage.update` / `Controller.applyResultPatch` strip top-level `id` — logical identity is
    immutable after create (match / `affectedId` only).
  * Transform callbacks may return a top-level `id` on **insert** (event-based and data-based).
    Duplicate logical ids fail loud via the unique index. Update patches never rewrite identity.
    The former hard ban (`assertNoIdInTransformedRecord` / r13 “must throw on top-level id”) is
    replaced by uniqueness + strip-on-update. Natural `callback: (r) => ({...r})` that collides
    with an existing target id fails; if the id is free, the derived row shares that id value
    (document strip/`id: _` when independent identity is required).
  * Knowledge base and `AGENTS.md` no longer teach “never hand-write / return id”; create-optional
    / update-immutable / Relation `{ id }` is the documented model. Optional `clientId` parallel
    columns are no longer the recommended identity pattern.

* **drivers:** PGLite and PostgreSQL map `type: 'timestamp'` to **`TIMESTAMPTZ`** so epoch-ms
  round-trips stay stable under non-UTC host timezones. Plain `TIMESTAMP` stored UTC wall-clock
  components then re-read in the process local zone (reproduced as an 8h shift on UTC+8).
  SQLite remains integer epoch ms. MySQL mapping unchanged in this release.

### Behavior changes (upgrade notes)

* **Duplicate logical ids now fail at write time** wherever a framework id UNIQUE INDEX exists.
  Databases that already contain duplicate non-null logical ids will fail setup/migration when
  the index is created — clean duplicates before upgrading.
* **Transform callbacks may include top-level `id` on insert.** Code that relied on a
  `ComputationError` for any returned `id` must switch to uniqueness / intentional strip.
  Update-path `id` in patch data is ignored (row id unchanged), not rejected with the old error.
* **Update payloads cannot change logical `id`.** Previously `storage.update(..., { id: other })`
  could rewrite the column while returning the old id; the value is now pinned to the matched row.
* **PostgreSQL / PGLite new schemas** create timestamp columns as `TIMESTAMPTZ`. Existing
  databases keep prior column types until migrated; applications that depended on session-local
  `TIMESTAMP` wall-clock semantics should treat values as absolute instants (epoch ms in JS).
* **MySQL user `UniqueConstraint`** remains unsupported (`unique: false`); only the framework
  logical-id index is added on the INT id column. Dispatch still requires transactions (unchanged).

### Tests

* `tests/runtime/entityIdentity.spec.ts` — storage invariants, Transform/applyResultPatch rules,
  pregenerated id × Relation × `computeTarget`, setup idempotency, optional real PG/MySQL pins.
* r13 F-3 adjusted to uniqueness collision + legal id insert + strip positive control.
* Timestamp TIMESTAMPTZ physical-type pin under L-7 leftovers.

## [4.4.0](https://github.com/interaqtdev/interaqt/compare/v4.3.0...v4.4.0) (2026-07-17)

Deep-review round r35 (`agentspace/output/deep-review-2026-07-16-r35.md`): five fatal fixes and
two hardening changes, each with a red-green reproduction on the previous implementation; escape
analysis and new oracle mechanisms in `agentspace/output/r35-test-blindness-retrospective.md`.
Follow-up closure round r36 (`agentspace/output/deep-review-2026-07-17-r36.md`) settled the
recorded r35 boundaries: two more fixes and three oracle-domain expansions.

### Bug Fixes

* **storage:** EXIST atom compilation gains a correlation-scope contract
  ([b84b0fd](https://github.com/interaqtdev/interaqt/commit/b84b0fdd47c45edfa7e338d19524090d989b463d),
  [7242e03](https://github.com/interaqtdev/interaqt/commit/7242e03799b0095f8341802936e169aa81337949))
  (`MatchExp.existAtomCorrelation`, single decision shared by JOIN-tree pruning and subquery
  correlation). Two defects fixed at that choke point:
  * `NOT (path exist ...)` where the path crosses an x:n intermediate quantified per outer
    fan-out row instead of per root record — a root with one intermediate lacking a matching
    terminal was returned even when another intermediate satisfied the existential. The same
    match selects update/delete victims. Such paths now fold entirely into the EXISTS subquery
    (reverse-path correlation to the root; zero outer joins, LIMIT pushdown as a side effect).
  * Nested EXIST (an exist atom inside an exist payload) correlated against the **outermost**
    root's alias (the reference-path resolver only knows `contextRootEntity`), producing
    cross-entity id comparisons that silently returned empty sets — the actual mechanism behind
    the long-recorded r25#7 "nested EXIST does not work" gap. Correlation atoms are now
    pre-resolved against the enclosing query's alias including its prefix chain
    (`isResolvedFieldReference`), and nested subquery prefixes chain for global alias uniqueness.
  * Registered boundaries: symmetric-segment, `&` (link record) and **filtered-relation
    intermediate** paths keep the legacy parent-correlated compilation (the rebased link
    predicate must share the outer JOIN alias with the path atom for same-edge semantics —
    `hasRebasedPathPredicate`); `NOT` over x:n **value** atoms keeps SQL three-valued per-row
    semantics (contract decision recorded in the dimension registry).
* **core/runtime:** synchronously-consumed callback surfaces reject `async` functions at
  declaration time (`PublicFieldDef.synchronous` + `assertSynchronousFunctionArg`): aggregation
  callbacks (Count/Every/Any/WeightedSummation), `Property.computed`, `Property.defaultValue`,
  `Dictionary.defaultValue`, `RealTime.nextRecomputeTime`, `Custom.createState`,
  `Custom.planIncremental`. A returned Promise was silently coerced (`!!promise === true` counts
  every record; `Number(promise)` sums as 0; JSON serialization persists `"{}"`). A consumption-
  time thenable guard in the aggregation template covers transpiled/sync-returning-Promise
  residuals. The repository's own `leaveRequestSimple` fixture carried an async `computed` that
  had been persisting `"{}"` unnoticed.
* **runtime:** migration Transform rebuilds emit the storage event stream (with complete
  before-images and derived filtered-membership events) instead of hand-synthesized bare events.
  Previously a migration that shrank Transform outputs below a filtered view's predicate left
  downstream aggregates holding the exited members' contributions while reporting success.
  Converges the last remaining synthesized track onto the r32 "storage events are the truth
  source" contract.
* **runtime:** the migration deletion audit now enforces its documented `recordName` filter —
  link-cascade and derived delete events no longer pollute a computation's destructive scope.
  Previously the approval surface displayed foreign ids, and when the cascade-aware simulation
  was unavailable the executed set could never match the analytically approved host-only set
  (an unapprovable fail-closed migration loop).
* **runtime:** `atomic.compareAndSet` routes `expected`/`next`/`defaultValue` through the same
  write-parameter normalization as `replace` (r26 contract). Timestamp CAS with a `Date` threw a
  binding error on SQLite; an ISO string never matched the INT millisecond column and returned a
  `false` indistinguishable from losing a race.
* **runtime:** `postCommit` hooks receive the committed attempt's args (the guard enriches the
  per-attempt clone, e.g. activity head interactions fill in the created `activityId`; the
  original caller args never see it).
* **storage:** deeply nested EXISTS subqueries no longer exceed PostgreSQL's 63-byte identifier
  limit (r36; [0599fd0](https://github.com/interaqtdev/interaqt/commit/0599fd0ff737907f48df71d23aae4e4ece77c0fe)).
  Subquery alias prefixes chain per nesting level; PostgreSQL silently truncates long
  identifiers, and because each level's alias is a prefix of the next, the truncated inner FROM
  alias shadowed the outer alias — correlated references resolved to the wrong table
  (`column ... does not exist` from three nesting levels with long entity names). Prefixes are
  now tokenized (`AliasManager.registerSubqueryPrefix`) and table-path aliases reserve a prefix
  budget, keeping every identifier within 63 bytes at any nesting depth.
* **runtime:** `atomic.compareAndSet` on **global** json targets compares canonical forms inside
  a locked transaction (r36, the sibling of the r25 record-target fix;
  [27927eb](https://github.com/interaqtdev/interaqt/commit/27927eb3886ff97387e6734a4de9f6544c59685e)):
  the single-statement `COALESCE("jsonValue", ?) = ?` threw `operator does not exist: json =
  unknown` on PostgreSQL-family drivers, and on SQLite compared non-canonical stored text so
  key-order-different but semantically equal objects silently returned `false` —
  indistinguishable from losing a race.

### Hardening

* **storage:** the two-phase pagination path refuses `forUpdate` (falls back to the
  single-statement path) so a future locking caller cannot silently get "lock rows chosen by an
  unlocked read" semantics; the cross-statement read boundary of page-then-fetch under
  READ COMMITTED is documented at the branch.
* **storage/runtime:** thenable (Promise) field values are rejected at the write-parameter
  normalizers (`SQLBuilder.prepareFieldValue` and its atomic sibling
  `MonoSystem.normalizeRecordFieldParam`) with an error naming the property. Previously a
  payload containing an un-awaited async result (`create('X', { note: someAsync() })`) — or an
  async `defaultValue`/`computed` transpiled past the declaration-time check — was silently
  serialized as `"{}"` into string/json columns. Promises have no legal persisted form, so
  rejection is strictly safer than the silent corruption.

### Behavior changes (upgrade notes)

* **Async functions on synchronously-consumed callback surfaces now fail at declaration time.**
  `Count`/`Every`/`Any`/`WeightedSummation` `callback`, `Property.computed`,
  `Property.defaultValue`, `Dictionary.defaultValue`, `RealTime.nextRecomputeTime`,
  `Custom.createState` and `Custom.planIncremental` reject `async` functions in `create()`.
  Applications that declared them previously did not work — they silently persisted coerced
  garbage (`true`, `0`, `"{}"`) — but they did *start*; after upgrading they throw at declaration
  with an error naming the field. Make the callback synchronous (derive async values into stored
  properties first). Awaited surfaces (`Transform.callback`, `Custom.compute`,
  `RealTime.callback`, `StateNode.computeValue`, `StateTransfer.computeTarget`,
  `Condition.content`, `SideEffect.handle`) keep accepting async functions.
* **`NOT` over `exist` matches with to-many intermediates now quantifies per root record.**
  Queries (and update/delete victim selections) that negate an exist atom whose path crosses a
  to-many segment previously used per-fan-out-row quantification and could return roots that do
  have a matching terminal; they now return the set-semantics complement (¬∃). Positive exist
  results are unchanged. Nested exist atoms (an exist inside an exist payload) previously
  returned empty sets and now work. `NOT` over plain to-many **value** atoms keeps its
  documented per-row three-valued semantics — see the new "matching through to-many paths"
  section in the querying guide.
* **Promise-valued writes and stale timestamp/json compare-and-set forms that previously
  "succeeded" silently now fail loudly** (see Hardening and Bug Fixes). Code paths relying on
  the silent behavior should await values before writing and pass canonical comparable values
  to `atomic.compareAndSet`.

## [4.3.0](https://github.com/InteraqtDev/interaqt/compare/v4.2.0...v4.3.0) (2026-07-16)

Performance-debt closure round, executed in recorded-importance order against the inventory in
`agentspace/output/performance-debt-plan-2026-07-16.md` (every performance item recorded across
review rounds r2-r34, verified against current code; execution ledger in the plan's section 9).
The plan's Phase-0 principle - "no performance closure without a deterministic red-green
criterion" - is implemented as execution-path probes (full-recompute counts with reasons,
SERIALIZABLE-attempt counts, SQL statement recording) in `tests/runtime/helpers/perfProbe.ts`;
each closure below carries a probe-based regression that fails on the previous implementation.

### Bug Fixes

* **runtime:** property-level aggregation update branches now constrain their relation re-lookup
  by the **host endpoint** ([6bae5e8](https://github.com/InteraqtDev/interaqt/commit/6bae5e81117a6ea3a7200000c7b7f888d3abf583)).
  Previously the lookup was "any link pointing at the updated related entity": with a shared
  target (n:n, or several hosts sharing one related record) every host's incremental contribution
  read and wrote the first matching link's bound state, silently corrupting aggregate values.
  Deterministic on SQLite; masked on PGLite/PostgreSQL by MVCC row-order rotation - which is why
  the PGLite-only computation fuzzer never saw it. The computation fuzzer gains a
  `FUZZ_COMP_DRIVER=sqlite` axis and filtered-relation property cells
  (`tests/runtime/aggregationSharedTargetUpdate.spec.ts`, both drivers).

### Performance Improvements

* **runtime:** a global dictionary change no longer materializes the entire host table in one
  unbounded in-transaction query per dependent property computation (S3, recorded since the first
  review round; [77ed45f](https://github.com/InteraqtDev/interaqt/commit/77ed45fee7e008e85de3211471e3077c68f1c811)).
  The fan-out now pages with keyset batches (`Scheduler.GLOBAL_DEP_FANOUT_BATCH_SIZE`, default
  1000). The event `record` payload deliberately stays `['*']` - property computations may read
  arbitrary host fields off `compute(deps, record)`, which is pinned as public contract.
* **storage:** EXIST atoms no longer join their terminal x:n path into the outer query tree
  (r12-I-5; [04c1b2a](https://github.com/InteraqtDev/interaqt/commit/04c1b2adedb6334bff056a85845cff557fc1e0af)):
  the predicate is fully expressed by the correlated subquery, so the outer LEFT JOIN contributed
  only fan-out rows and forced pure-EXIST queries into whole-result post-pagination. LIMIT/OFFSET
  now push down to SQL for pure-EXIST matches and raw result rows equal root records.
* **storage:** pagination over fan-out matches (match traversing an x:n path + limit) is now
  two-phase (r12-I-4 / F-4 end-state; [bee0625](https://github.com/InteraqtDev/interaqt/commit/bee0625efae8b212c09a628a565d3d8c2f0bcdc1)):
  phase 1 pages root ids in the database (`SELECT DISTINCT root.id + order keys` with
  root-granularity LIMIT/OFFSET), phase 2 rewrites the match to `id IN (page ids)` so the fan-out
  JOIN tree disappears. Previously LIMIT/OFFSET were stripped from SQL and every fan-out row was
  fetched and sliced in memory. Honest boundaries kept on the old path: offset-only (unbounded
  page) and `limit > QueryExecutor.PAGED_ROOT_ID_MAX_LIMIT` (500); `findOne` keeps its single-SQL
  hot path. Verified on PGLite, SQLite and real MySQL.
* **storage:** x:n branches under x:1 trunks (`root -> profile -> badges` reads) batch by parent
  id set instead of one query per root record
  ([3634272](https://github.com/InteraqtDev/interaqt/commit/3634272f0ea4386402e9f6ec535e6b148b5efb09)).
  Shared n:1 trunk targets keep the per-record path (batching would alias child objects across
  roots' subtrees - a public-contract change).

### Features

* **runtime:** `Controller.cleanupAsyncTasks({ statuses? })` - explicit-control retention API for
  async task tables (r2-I-6, "task tables only grow";
  [7388acf](https://github.com/InteraqtDev/interaqt/commit/7388acfe89018c1b838701c3c615dcfedb712ec5)).
  Removes terminal rows (`applied`/`skipped`) across every async computation's task table and
  returns per-table counts. Protocol states (`pending`/`success`) are rejected; freshness
  partitions still holding an undelivered task are skipped entirely so an older pending task can
  never be resurrected as "latest".

### Re-verdicts

* r2-I-5 ("cascade deletion needs a depth breaker") is **withdrawn** after shape probes: combined
  mutual-reliance data cycles are unconstructible since the r27 co-tenant claim guard, merged 1:n
  reliance cycles delete terminally, and a 300-deep self-reliance chain cascades in under a second
  (async recursion does not grow the native stack). A depth breaker would only false-positive on
  legitimate deep chains; the boundaries are pinned as `tests/storage/cascadeDeletionBoundaries.spec.ts`.
* The r19-r32 "filtered targetPath full-recompute storm" record is **stale**: the storm shapes run
  incrementally on current code. What was missing was a criterion that could prove it - now pinned
  by `tests/runtime/filteredRelationAggregationIncrementality.spec.ts` (zero full recomputes, zero
  isolation upgrades across the membership x operation x aggregation matrix).

### Test Infrastructure

* vitest default timeout raised 5s -> 30s: since the r33/r34 generative suites joined `npm test`,
  the 5s default randomly failed ordinary `controller.setup` tests under CI parallel load (the
  Tests workflow was probabilistically red on main itself, including the v4.2.0 release commit's
  own run; a different victim each run). 30s still fail-fasts real hangs; suites that legitimately
  need longer carry explicit per-test timeouts.

## [4.2.0](https://github.com/interaqtdev/interaqt/compare/v4.1.4...v4.2.0) (2026-07-16)

Two work streams ship in this release.

1. **r32 recorded-items completion round** — every item deferred from the r28–r31 review reports
   is closed: the two open fatal families (r30-E Transform-chain migration dead-end, r29 EXT-1
   merged setup assembly), the r31 honest-boundary items, and the r28 driver-round items.
   Full report: `agentspace/output/deep-review-2026-07-15-r32.md`.
2. **r33/r34 quality-plan test-infrastructure expansion** — five previously unmachined subsystems
   enter the generative-testing domain (event-driven computations, async computations, the
   activity layer, destructive migrations, taboo declaration shapes), the driver differential
   fuzzer gains real PostgreSQL/MySQL secondaries, and CI gains a PR test gate plus nightly
   expanded seed pools. Directed probes of the registered honest boundaries surfaced and fixed
   three async task-lifecycle defects. Full reports:
   `agentspace/output/quality-infra-expansion-2026-07-16-r33.md` / `-r34.md`.

### Bug Fixes

* **runtime:** async task invalidation is scoped by **data-context identity**, no longer by the
  `freshnessKey` partition ([d74f1ae](https://github.com/interaqtdev/interaqt/commit/d74f1aef366a9cdb7fd0cbb7b3fa04869d0ba91c)).
  `freshnessKey` serves two distinct purposes: it is the ordering partition that decides which of
  several concurrent async tasks is newest, and it was also used as the deletion filter when a
  synchronous/resolved computation produced a newer value. Because users may customize the key
  (`ComputationResult.async({ freshnessKey })`), the cancellation — issued under the
  default-derived key — missed custom-partition tasks; the surviving task later completed as the
  "newest" member of its own partition and **silently overwrote the newer value** with a stale
  result. Cancellation now targets everything belonging to the same data context: all unapplied
  tasks of the host record (property computations) or of the computation's exclusive task table
  (global/entity/relation computations).
* **runtime:** a schema migration that rebuilds an async computation's output now invalidates the
  computation's pre-migration pending/success tasks before rebuilding (same defect family as
  above, third producer path: the migration engine writes results directly and bypasses the task
  mechanism). Previously a task created before the migration could complete afterwards and
  overwrite the migrated value with a result computed under the old declaration.
* **runtime:** delivering a completed task whose host-record reference is absent no longer throws
  a bare `TypeError` on every retry. Two legitimate situations detach a task from its record: the
  host record was deleted, or a newer task for the same record replaced the reference (the
  task↔record relation is one-to-one with exclusive replace semantics). `handleAsyncReturn` now
  parks such tasks as `skipped` with reason `'orphaned-record'` before applying; redelivery
  terminates via `'already-handled'` instead of crashing indefinitely.
* **runtime:** migration of a Transform **chain** whose upstream change shrinks its output is now
  approvable and executes (was: `Migration refuses delete patch ... without explicit audited scope`,
  an unapprovable kill-resume dead loop — the 4.1.4 known issue). The destructive deletion scope is
  discovered **cascade-aware** by executing the rebuild plan inside a rolled-back transaction (same
  MigrationScheduler, preRecomputeDDL applied transactionally; analytic fallback on MySQL / missing
  handlers), so `generateMigrationDiff({ includeDestructiveScope: true })` reports exact ids —
  including chained dependents' cascade deletions and cascade-dependent `_isDeleted_` hosts — and one
  approval round suffices. During execution deletions are performed optimistically, collected per
  computation, and reconciled bidirectionally against the approved scope before the SERIALIZABLE
  transaction commits: unapproved destruction still cannot commit, and the audit error lists the
  complete id set for one-step re-approval ([b7ed5d5](https://github.com/interaqtdev/interaqt/commit/b7ed5d53d42fda48cc106a0377a879ef110c4137)).
* **runtime:** migration patch/result events now flow the **storage event stream** (complete
  pre-state `oldRecord` plus derived events such as filtered-entity membership create/delete)
  instead of hand-synthesized single events — chained dependents during migration no longer go
  blind on filtered-membership exits (silent aggregate corruption on the exit face)
  ([48976e4](https://github.com/interaqtdev/interaqt/commit/48976e4abfd6420e82691ff81b23328f075d6cc2)).
* **storage:** EXT-1 closed — filtered/merged-input view records keep a live `table` pointer when
  their physical base is moved by table combining (merged input as an x:1/combined relation
  endpoint). Previously the stale creation-time pointer compiled JOINs against a phantom table
  (`no such column`) and `buildTables` emitted an extra physical table. The fuzzer merged
  generation domain is unlocked accordingly (`FUZZ_MERGED_FULL` gate removed)
  ([d1fb6d7](https://github.com/interaqtdev/interaqt/commit/d1fb6d7015f16c1b51893b8042334bed86d22ee7)).
* **runtime:** `_System_` carries a composite `(concept, key)` unique index and
  `storage.set(concept, key)` converts the find-then-create race conflict into a retryable write
  conflict — the `_Dictionary_` conservation law's sibling track (r31 registered item).
* **runtime:** the r31 deep-review fixes are included — event-view reader split (matcher and
  consumer of update events now share the merged record view), filtered x:n mounted under an x:1
  trunk, payload guard fail-open on explicit `undefined`, merged same-name property type conflict
  ([21c0fdd](https://github.com/interaqtdev/interaqt/commit/21c0fdd94fb094c6dae90ad72f54c6a947a0730f)),
  plus the trigger/eventDep pattern outer-field surface guard (silent dead-transfer / silent
  over-trigger family) ([0b246ce](https://github.com/interaqtdev/interaqt/commit/0b246ce44e62c9b67fa7a69495d2b041d2b29b1d)).
* **drivers:** SQLite/MySQL `_IDS_` counters reconcile with `MAX(id)` per record at setup —
  attaching to existing data with lost/lagging counters re-issued ids from 1, a **silent**
  duplicate-logical-id corruption (the id column carries no unique index on these drivers).
  Same forward-only contract as the PostgreSQL driver's sequence reconciliation
  ([c95f036](https://github.com/interaqtdev/interaqt/commit/c95f03648931d8a675dfadb2d31688782f820f9f)).
* **drivers:** MySQL `information_schema` reads alias their columns — MySQL 8 returns uppercase
  headers regardless of query case, so existing-table/column detection (manifest lookup,
  `hasExistingData`, additive DDL planning) read `undefined` on the whole MySQL attach/migration
  path.
* **runtime:** framework-internal kv unique constraints (`_System_`/`_Dictionary_`) skip on
  dialects without unique-constraint capability instead of failing the whole setup — the r31
  `_Dictionary_` constraint made every MySQL `setup()` crash with `ConstraintSetupError`.
  User-declared constraints still fail fast.
* **runtime:** runtime NOT NULL violations of framework-declared `NonNullConstraint`s (physical
  form `CHECK (field IS NOT NULL)`) map to `ConstraintViolationError` with kind `'non-null'`
  (was: bare driver error; unique violations were already normalized)
  ([c9941da](https://github.com/interaqtdev/interaqt/commit/c9941da789970cbbd7ffd7a8f91837344fceba79)).
* **runtime:** duplicate `Dictionary` names are rejected at Controller construction with an
  actionable message (was: `Migration identity is ambiguous for dictionary:x` from deep inside
  manifest identity auditing).
* **core:** the two latent public-metadata defects recorded in r27 are defused —
  `Property.public.type.options` is a static array (was a function, incompatible with the
  `validateCreateArgs` options contract) and `Entity.public.commonProperties.eachNameUnique`
  reads `commonProperties` from create args (was reading `properties`, making the predicate
  vacuous for merged entities once wired)
  ([8abc3f1](https://github.com/interaqtdev/interaqt/commit/8abc3f1b8db06808df49b1fe7765e38a4b1af2c3)).

### Features

* **storage:** the carry depth of `getAttributeQueryDataForRecord` — the semantic boundary of row
  relocation, deletion cascades, and full update snapshots — is an explicit documented contract;
  all call sites declare their intent with named arguments. A conservation audit
  (`tests/storage/newRecordDataConservation.spec.ts`) reconciles the `NewRecordData`
  classification surface against a consumption registry, so a new classification bucket cannot be
  added (nor a consumer removed) without an explicit decision; one dead bucket
  (`sameRowEntityIdRefs`) was found and removed
  ([8288815](https://github.com/interaqtdev/interaqt/commit/82888155617407134fd0776b2e087095cfed3e84)).
* **tests/ci:** generative suites for event-driven computations (StateMachine trigger / Transform
  eventDeps, including relation link create/delete events), async computations (return-type
  interleavings × task lifecycle, custom freshnessKey partitions, host deletion), the activity
  layer (random any/every/race graphs vs an independent workflow model), destructive migrations
  (Transform shrink, `_isDeleted_` hard deletion, empty-fact removal, computation change,
  fact→computed takeover, computation type change, kill-resume), and declaration-time guard
  conformance under random surrounding schemas. The driver differential fuzzer accepts real
  PostgreSQL and MySQL secondaries (env-gated). CI gains a PR test gate
  (`.github/workflows/tests.yml`) and nightly expanded seed pools (`nightly-fuzz.yml`).

### Performance Improvements

* **storage:** x:1 nested-read predicate probes (`enforceXToOnePredicates`, r31) batch per
  parent-id set when every predicate atom stays on the related record (one probe per ≤500 parents
  instead of N+1). Pair-sensitive shapes (link-attribute predicates from the filtered-relation
  rebase, `&` paths, reference values, EXIST) keep per-parent probes — a set-level probe would
  leak one parent's qualifying edge onto another parent sharing the same related record
  ([b04cae5](https://github.com/interaqtdev/interaqt/commit/b04cae53a9fac78feb1d89c7abf75e89646bd06b)).

### Behavior changes (upgrade notes)

* **Async invalidation scope**: a synchronous/resolved produce of an async computation now cancels
  **all** unapplied (pending/success) tasks of the same data context — per host record for
  property computations, the whole exclusive task table for global/entity/relation computations —
  regardless of any custom `freshnessKey`. `freshnessKey` keeps its ordering role among concurrent
  async tasks. Workers whose blind write-backs land after cancellation are no-ops.
* **Orphaned task delivery**: `handleAsyncReturn` returns `{ skipped: true, reason:
  'orphaned-record' }` and marks the task `skipped` when the task no longer references its host
  record; previously this path threw. Daemons that matched on the exception should match on the
  returned reason.
* **Migration rebuild epoch**: migrating an async computation with `rebuildOutput` invalidates its
  outstanding tasks; results computed under the pre-migration declaration can no longer apply.
* **Cascade deletions during migration are approvable and audited by execution**: approve the
  `destructive-scope` decisions from the generated diff (now cascade-exact when the scope
  simulation is available). If the simulation is unavailable, the first migrate attempt fails
  inside the transaction with the complete executed-vs-approved diff (nothing is destroyed) and
  the listed ids can be approved directly.
* `_System_` gains a composite unique index on `(concept, key)`; deployments that hit the
  historical race and hold duplicate rows must deduplicate them before upgrading (same audit as
  the `_Dictionary_` unique index from the r31 round).
* `assertDestructiveScopeAllowed` accepts an optional exactness mode; `getDestructiveDeletionScope`
  remains the analytic first-order scope while the new `getCascadeAwareDeletionScope` is the
  simulation-backed entry used by diff generation and `migrate`.
* NOT NULL violations now surface as `ConstraintViolationError` (kind `'non-null'`) instead of
  driver-specific CHECK errors; error-handling code matching on raw driver errors should match the
  normalized type.
* The `NOT(combined-path atom)` three-valued-logic divergence (r28 recorded item) is decided as a
  contract: combined paths evaluate classically — an unpaired row satisfies the negation (there is
  no NULL-row form on the same-row encoding). Documented at the `buildCombinedSegmentGates`
  convergence point.

### Known Issues

* The 4.1.4 known issue "nested x:1 sub-query `matchExpression`s are not applied" was closed in
  4.1.4's follow-up round (r31c) by `enforceXToOnePredicates`; the Transform-chain migration
  dead-end is closed by this release.

## [4.1.4](https://github.com/interaqtdev/interaqt/compare/v4.1.3...v4.1.4) (2026-07-15)

r30 deep review: four bugs fixed (two fatal silent-corruption, one fatal-but-narrow in the activity
layer, one robustness), plus the escape analysis landed as mechanisms — a new fuzzer oracle
(filtered nested-read completeness, sensitivity-checked red on the pre-fix code) and two dimension-registry
axes. Full report: `agentspace/output/deep-review-2026-07-15-r30.md`; retrospective:
`agentspace/output/r30-test-blindness-retrospective.md`.

### Bug Fixes

* **storage:** filtered relation over a combined (three-tables-in-one) base is no longer silently pruned
  to empty on nested reads (fatal, regression introduced with the v4.1.2 phantom-pairing prune) — the
  synthetic `&` pairing-truth-source decision and `pruneUnpairedCombinedReads` now both judge the base
  topology; nested x:n / deep x:1 completion under a filtered x:1 attribute reads the alias result key,
  so those branches are backfilled instead of silently skipped ([69158a3](https://github.com/interaqtdev/interaqt/commit/69158a39f2842779aace81002c3a4fdf3b6c2a8a))
* **runtime:** a newer value applied via the sync / `ComputationResult.resolved` path can no longer be
  overwritten by a slower, superseded async task completing afterwards (fatal) — async "latest-ness" was
  judged only by task-row id ordering and the sync path creates no task row; superseded not-yet-applied
  tasks for the freshnessKey are now deleted before the sync result applies ([07acb56](https://github.com/interaqtdev/interaqt/commit/07acb568d10f8693adf104f72ab7696561054010))
* **builtins:** an activity `Transfer` whose endpoint is a node nested inside a group's child activity is
  rejected at build time (fatal) — it previously resolved through the recursion-wide node map and silently
  rewired the nested node's `next` pointer across branch boundaries, corrupting ordering and
  every/any/race semantics at runtime ([2eb203b](https://github.com/interaqtdev/interaqt/commit/2eb203b430bc12f3e24229965a342d56fed6f9ae))
* **builtins:** `null` / non-object items on an `isRef` payload are rejected with a clean
  `InteractionGuardError` instead of a bare `TypeError` deep in the guard ([6dea78d](https://github.com/interaqtdev/interaqt/commit/6dea78d9186def4acda3a3404c93d7d90d4932b6))

### Features

* **tests:** fuzzer oracle 7b — filtered-relation nested-read completeness: every pairing visible on the
  link face (`findRelationByName(filteredName)`) must appear in the entity nested read through the
  filtered attribute name. Assertion-only (zero rng calls, existing seed pools unaffected); with the
  storage fix reverted, extended seed 2 goes red on exactly the r30-A corruption face ([474db7c](https://github.com/interaqtdev/interaqt/commit/474db7c2b066e470bf9cf8e4c006552e3067c38b))

### Behavior changes (upgrade notes)

* **New build-time fail-fast**: activity transfers must connect nodes declared at the same activity level
  (its own `interactions`/`groups`). Definitions that previously built silently with a cross-level
  transfer endpoint now throw at `ActivityManager` construction — model branching with `ActivityGroup`
  instead.
* **Superseded async tasks are deleted, not kept**: when a sync/resolved recompute supersedes pending or
  not-yet-applied async tasks for the same freshnessKey, those task rows are removed. External workers
  writing back results by task id will find their update a no-op (the daemon then skips as
  `missing-task`) — this is the intended convergence; workers must not treat it as an error.
* `isRef` payload validation rejects `null`/non-object items with an `InteractionGuardError`
  (`checkType: 'payload'`) where callers previously observed a `TypeError`.

### Known Issues

* Migration of a Transform **chain** whose upstream change shrinks its output is refused
  (`Migration refuses delete patch ... without explicit audited scope`) and cannot be approved — the
  destructive-scope audit evaluates each computation against pre-migration data, so cascade deletions of
  dependent Transforms are not approvable. Fail-loud; needs cascade-aware destructive scope. Tracked in
  `agentspace/output/deep-review-2026-07-15-r30.md` §四 (E).
* Nested x:1 sub-query `matchExpression`s are not applied on nested reads (plain or filtered), so a
  filtered x:1 relation attribute returns its base pairing regardless of the filter predicate. The
  relation-name face (`findRelationByName`) applies predicates correctly. Pre-existing gap, documented in
  the r30 report; the fuzzer's oracle 7b uses a superset assertion until this closes.

## [4.1.3](https://github.com/interaqtdev/interaqt/compare/v4.1.2...v4.1.3) (2026-07-15)

r29 quality pillars: the three generative-testing steps promised by the r28 retrospective landed —
structural-fuzzer domain expansion (filtered/merged entities), driver differential fuzzing, and
migration generative testing. Their first runs caught five bugs in the merged (union) entity and
migration domains; all are fixed in this release. Full report:
`agentspace/output/deep-review-2026-07-15-r29-quality-pillars.md`.

### Bug Fixes

* **storage:** removing a merged-FK relation whose host is a merged (union) input no longer physically
  deletes the host row — the physical-row occupancy check now judges by id fields instead of excluding
  filtered/merged-abstract record kinds ([f9abb79](https://github.com/interaqtdev/interaqt/commit/f9abb7949c240a555bbe95a75b8ed645936f79fb))
* **storage:** combined nested-new child records of a merged input now allocate ids from the physical
  sequence (`resolvedBaseRecordName`) — view-name parallel sequences could collide with existing physical
  ids and silently overwrite records ([f9abb79](https://github.com/interaqtdev/interaqt/commit/f9abb7949c240a555bbe95a75b8ed645936f79fb))
* **storage:** combined nested-new create events evaluate defaults under the declared name, restoring
  type-dispatched default values (incl. the `__type` discriminator) in event payloads ([f9abb79](https://github.com/interaqtdev/interaqt/commit/f9abb7949c240a555bbe95a75b8ed645936f79fb))
* **storage:** cascade-track record delete events are emitted under the physical name — merged-input
  cascades previously emitted duplicate view-name deletes while listeners on the physical name stayed
  blind ([f9abb79](https://github.com/interaqtdev/interaqt/commit/f9abb7949c240a555bbe95a75b8ed645936f79fb))
* **runtime:** property-mode aggregations (Count/Summation/Average/Every/Any/WeightedSummation) no longer
  crash on full recompute over to-one (x:1) relation attributes — this only surfaced on the migration
  backfill track ([2ab13d8](https://github.com/interaqtdev/interaqt/commit/2ab13d873df68f736185a63613abdc7de655b9e4))

### Features

* **tests:** structural fuzzer domain expanded to filtered entities/relations and merged (union)
  entities, with membership-event reconciliation, filtered-predicate and merged-union oracles, and the
  pairing-read consistency oracle ([f9abb79](https://github.com/interaqtdev/interaqt/commit/f9abb7949c240a555bbe95a75b8ed645936f79fb))
* **tests:** driver differential fuzzer — same seeded intent stream reconciled per-op between SQLite and
  PGLite via an id bijection (error semantics, event multisets, logical snapshots) ([ab31325](https://github.com/interaqtdev/interaqt/commit/ab3132519a1132d79ef06560250c1e872adfc1dc))
* **tests:** computation-layer generative fuzz — random aggregate declarations (global and
  property-level, incl. filtered-view sources) checked against naive recompute after every write ([fc3f0f0](https://github.com/interaqtdev/interaqt/commit/fc3f0f063abf950ffebed8c4948d8f9644fb11b5))
* **tests:** migration generative fuzz — random schema pairs with stable uuids, additive mutations,
  fidelity/backfill oracles, and kill-resume fault injection ([2ab13d8](https://github.com/interaqtdev/interaqt/commit/2ab13d873df68f736185a63613abdc7de655b9e4))

### Known Issues

* merged (union) inputs used as endpoints of x:1/combined relations can compile misplaced columns at
  setup (fail-loud `no such column` at query time). Tracked as EXT-1 in
  `agentspace/output/quality-foundation-plan-r27.md` §1.4b; reproduce with `FUZZ_MERGED_FULL=1`.

## [4.1.2](https://github.com/interaqtdev/interaqt/compare/v4.1.1...v4.1.2) (2026-07-15)

r28 deep review: the fuzzer seed pool was expanded to 1–499 × 50 ops, closing every open G-family
finding from v4.1.1 plus the newly caught H families. Full report:
`agentspace/output/deep-review-2026-07-14-r28.md`.

### Bug Fixes

* **storage:** r28 — combined x:1 reads gate on link-id column (phantom pairing family, query face) ([b152814](https://github.com/interaqtdev/interaqt/commit/b1528147e425ca26c6be42059fddc7066153e65e))
* **storage:** r28 deep review — row-slot exclusivity, migration vs deletion semantics, reliance topology equivalence ([b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8))
* **storage:** row-slot exclusivity invariant at Setup — a second combined placement over an already co-located entity pair (directly or via a chain of combined relations) fails fast for explicit `mergeLinks` and degrades to a merged link for auto reliance combining; kills phantom x:1 reads, silent row-slot collisions on writes, phantom reliance cascades, and the mutual-reliance (A⇄B) deep-query stack overflow ([b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8))
* **storage:** physical row migration no longer reuses logical-deletion machinery — new `clearRowDataForMigration` (carried reliance subtrees' isolated link rows / cross-table reliance are no longer cascade-deleted with zero events), NULL columns are materialized so explicit nulls aren't rewritten by `defaultValue`, carried merged-link ids keep their logical identity (no silent re-numbering), and relocate flips the moved endpoint when the default mover's subtree holds other combined pairings (both-dirty fails fast) ([b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8))
* **storage:** co-tenancy ≠ pairing — deletion cascade/footprint decisions and combined x:1 reads/matches now use the link-id column as the pairing truth source: orphan co-tenants survive row-delete decisions, phantom pairings no longer cascade-delete other owners' dependents (half-cleared links fixed), multi-owner reliance deletions emit the other owner's link delete event; flashOut row claims keep physical-cohabitation addressing via explicit `physicalRowMatch`/`physicalRowRead` markers ([b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8), [b152814](https://github.com/interaqtdev/interaqt/commit/b1528147e425ca26c6be42059fddc7066153e65e))
* **storage:** reliance link semantics are now topology-equivalent (combined / merged / isolated): re-parenting a dependent works on merged/isolated tracks (was silent double links breaking 1:x exclusivity), binding to an occupied 1:1 owner fails fast everywhere (was silent FK overwrite), free-owner adoption via create/update no longer throws a spurious "cannot unlink reliance data", and update only rejects declarations that would orphan an existing pairing (supersets and idempotent snapshot write-backs pass) ([b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8))
* **storage:** the host-attr claim track (`create/update` with `{ attr: { id } }`) runs the same cross-relation co-tenant guard as the link-endpoint track, extended to the whole row-migration subtree ([b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8))
* **storage:** link create events carry `&` attributes declared on nested-new child records (row had the value, event payload read as NULL downstream); relation update events no longer carry payload-shaped endpoints in `record` (string-form ids diverged from the storage snapshot in the merged mutation view — endpoints live on `oldRecord` in storage-native form) ([157a6e3](https://github.com/InteraqtDev/interaqt/commit/157a6e3b), [b180749](https://github.com/interaqtdev/interaqt/commit/b1807494e9045552b882089439ec35f297e00ee8))
* **runtime:** event-based computations (Transform `eventDeps`) run once per (computation, event) — overlapping eventDep patterns previously inserted one derived record per matching dep for a single event (the callback receives the identical event object with no dep identity, so user-side dedupe is impossible); live Scheduler and migration replay share the contract ([157a6e3](https://github.com/InteraqtDev/interaqt/commit/157a6e3b))
* **runtime:** Custom computations declaring multiple records/global dataDeps on the same source with an incremental path but no `planIncremental` fail fast at declaration (one create/delete event ran `incrementalCompute` once per dep — N-fold `useLastValue` increments); `planIncremental` + `context.depKey` routing remains the supported multi-dep shape ([157a6e3](https://github.com/InteraqtDev/interaqt/commit/157a6e3b))
* **core:** `BoolExpressionData.clone(deep)` / `Conditions.clone(deep)` / `Activity.clone(deep)` / `ActivityGroup.clone(deep)` perform real deep clones aligned with the `StateMachine.clone(deep)` isolation contract (Activity re-points transfers to cloned nodes and recurses nested sub-activities; behavior instances stay shared by convention) — the `deep` flag was previously ignored ([157a6e3](https://github.com/InteraqtDev/interaqt/commit/157a6e3b))

### Behavior changes (upgrade notes)

* A second combined placement over an already co-located entity pair now fails fast (`mergeLinks`) or compiles as a merged link (auto reliance) — previously phantom relations and silent row collisions.
* Combined x:1 nested reads and match paths gate on the link-id column: accidental co-tenants are no longer read back as pairings.
* Row migrations (removeRelation on combined links, flashOut steals) no longer cascade-delete carried subtrees' separate-table relations, rewrite explicit nulls to defaults, or re-number merged link ids; a new fail-fast covers unlinking when both endpoints' subtrees hold other combined pairings.
* Re-parenting a reliance dependent now takes effect on merged/isolated topologies (previously silent double links); displacement of an occupied owner fails fast on every topology; update declarations that drop an existing reliance pairing fail fast (supersets/idempotent write-backs pass).
* Transform with overlapping `eventDeps` derives one record per event (previously one per matching dep — audit existing data for duplicates).
* New declaration-time fail-fast: Custom with same-source records/global deps and a default incremental plan.
* Relation update events: `record` no longer contains `source`/`target` (read them from `oldRecord`).

## [4.1.1](https://github.com/interaqtdev/interaqt/compare/v4.1.0...v4.1.1) (2026-07-14)

### Bug Fixes

* r27 deep review — combined-child nested structure fail-fast, property-dep dedupe, single-sided BoolExp, aggregation XOR, MySQL opkey wiring, StateTransfer deep clone, onlyRelationData reject ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **storage:** combined (三表合一) child payloads carrying nested structures now fail fast at the `preprocessSameRowData` convergence point — six shapes previously lost or corrupted data silently (isolated n:n links dropped, nested-new records never created, merged-FK refs without link identity/events, depth-2 grandchildren without ids, nested refs duplicating logical ids); reachable at runtime through plain 1:1 `isTargetReliance` ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **runtime:** one mutation event hitting multiple property dataDeps of the same computation now runs it once per (computation, targetPath) — was N times, double-applying `useLastValue` increments and create-time initial computes; live Scheduler and migration chained rebuild share the contract ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **core:** single-sided and/or `BoolExpressionData` (legal at declaration since v4.1.0) evaluates as its left operand across all four readers (evaluate/evaluateAsync/map/SQL builder) — was throwing "missing the right operand" on every dispatch; De Morgan inversion intact ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **runtime:** the v4.1.0-documented MySQL migration operationKey sha256 surrogate is now actually wired into the MonoStorage read/write choke point (was dead code; >191-char keys silently truncated in the VARCHAR(191) PK under `ANSI_QUOTES`), verified against real MySQL 8 in CI ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **storage:** string ids passed through public APIs (whose signatures declare `string`) no longer split JS identity from SQL equality — all eight write-path id identity checks converge on `sameRecordId` (String-normalized); was producing duplicate logical-id rows and lost fields on numeric-id drivers ([481a0d4](https://github.com/interaqtdev/interaqt/commit/481a0d47))
* **storage:** binding a new reliance dependent to an owner that already holds one fails fast on all three producer tracks (addRelation / direct link-record create / create-ref adoption) — was silently destroying the old dependent's row with no delete event; re-parenting a dependent and adopting a free owner remain legal ([481a0d4](https://github.com/interaqtdev/interaqt/commit/481a0d47))
* **storage:** claiming a record as a relation endpoint while it shares its physical row with a cross-relation combined co-tenant fails fast — row migration does not carry `notRelianceCombined` co-tenants, so the co-tenant link was silently destroyed with no delete event; assign merged FKs on combined rows through the update track ([481a0d4](https://github.com/interaqtdev/interaqt/commit/481a0d47))
* **core:** aggregations (Count/Every/Any/Summation/Average/WeightedSummation) reject `record` and `property` both set — `record` was silently ignored at runtime ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **core:** `StateTransfer.clone(x, true)` deep-copies `trigger` (was shared by reference — mutating a clone rewrote the original state machine's trigger) ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))
* **storage:** the legacy `onlyRelationData` third attributeQuery tuple element is rejected loudly (was silently dropping the whole x:n attribute from results); `.cursor/rules` mis-documentation ("true = is collection") corrected ([611c6bc](https://github.com/interaqtdev/interaqt/commit/611c6bca876a7fb2332ed98e096d780e4d9dff41))

### Features

* **tests:** write-path structural fuzzer (`tests/storage/writePathStructuralFuzz.spec.ts`) — random schemas (physical topologies emerge from declarations) × random nested write sequences (native + string id forms), judged by the event-completeness oracle plus new structural invariants (unique logical ids, no identity-less records); deterministic seeds with full op-log reproduction; caught three fatal bugs on its first run against the 27-round-reviewed codebase ([481a0d4](https://github.com/interaqtdev/interaqt/commit/481a0d47))

### Behavior changes (upgrade notes)

* Combined-topology child payloads carrying relation attributes / nested records fail fast (previously silent data loss or duplicate logical ids); create related records first, then reference by `{ id }`.
* Multiple property dataDeps hit by one mutation event run the computation once (previously N times; first setup after upgrade recomputes stored values).
* Reliance displacement and cross-relation co-tenant endpoint claims fail fast (previously silent row/link destruction).
* Single-sided and/or evaluates as its left operand (previously threw at evaluation); code relying on that error should validate at declaration time instead.
* RealTime docs no longer promise an internal time scheduler: `nextRecomputeTime` is persisted state for external schedulers; recomputation triggers remain dataDeps mutations and migration rebuilds.

## [4.1.0](https://github.com/InteraqtDev/interaqt/compare/v4.0.6...v4.1.0) (2026-07-13)

### Bug Fixes

* r26 deep review — flashOut delete endpoints, Activity guard order, declaration guards, close idempotency ([b39efd2](https://github.com/InteraqtDev/interaqt/commit/b39efd2ec06c7cc072f30c6d82704f079fc5a838))
* **storage:** relation-event endpoint contract enforced across delete/update/view tracks — event oracle rules 6/7 caught and fixed `{id:undefined}` endpoints, a swapped `stolenIsSource` on merged-replace deletes, endpoint-less in-row `&` update oldRecord, and endpoint-less filtered-view delete snapshots ([929b1e0](https://github.com/InteraqtDev/interaqt/commit/929b1e0f), [56b0507](https://github.com/InteraqtDev/interaqt/commit/56b0507c))
* **runtime:** migration `operationKey` is content-addressed (`content#occurrence`) — resume survives plan reorder/insertion; legacy index-keys honored read-only ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))
* **runtime:** `argsSignature` gains Date/Set/Map/RegExp codecs (previously collapsed to `{}`, making value changes migration-invisible); manifest generator `"4"→"5"` — existing deployments re-baseline via the standard gate ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))
* **runtime:** corrupted migration manifest now throws a guided error with the `createMigrationBaseline()` recovery path ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))
* **runtime:** Transform unique-index names use sha1 (collision-resistant); legacy weak-hash indexes are dropped on setup ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))
* **core:** `StateMachine.clone(deep)` performs a real deep clone (isomorphic node mapping, structured-cloned triggers) ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))
* **drivers:** MySQL passes `Date` params natively (was JSON.stringify → NaN reads on TIMESTAMP columns); migration bookkeeping tables are MySQL-compatible (VARCHAR keys, sha256 surrogate operation keys) ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))

### Features

* **core:** unified declaration-time validation — `static.public` required/options/constraints are enforced in every `create()` via the new `validateCreateArgs` (exported from `@core`); wired across Count/Every/Any/Summation/Average/WeightedSummation (record|property either-or), Transform (callback required, record XOR eventDeps), Custom, RealTime, SideEffect, EventSource, StateMachine, Activity, ActivityGroup (type whitelist `any|every|race`) ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))
* **storage:** `type:'timestamp'` cross-driver epoch-ms contract — writes accept `Date | epoch-ms | ISO string`, reads (find/atomic) return `number`, match params (`=`/`in`/`between`) follow the same contract on SQLite/PGLite/PostgreSQL/MySQL ([946e404](https://github.com/InteraqtDev/interaqt/commit/946e404d))

### Behavior changes (upgrade notes)

* `timestamp` reads change from driver-native values (PG returned `Date`) to epoch-ms `number` everywhere.
* Previously-silent invalid declarations now fail at `create()` (e.g. `Count.create({})`, `ActivityGroup.create({type:'sequential'})`, `EventSource.create()` without `entity`).
* Unauthorized activity probes now receive the Condition error without `ActivityStateError.currentState`.
* Migration manifest generator bumped to `"5"`; four-driver `close()` is idempotent.

## [4.0.6](https://github.com/interaqtdev/interaqt/compare/v4.0.5...v4.0.6) (2026-07-13)

### Bug Fixes

* **core:** r25 I-4 wire merged no-properties constraints into create; commonProperties go through name guards ([4a2cd0f](https://github.com/interaqtdev/interaqt/commit/4a2cd0fa1708679b16de786754eef11de11b3f06))
* **drivers:** r25 I-1 dialect entry recognizes type:'json' fieldType case-insensitively ([543d1e5](https://github.com/interaqtdev/interaqt/commit/543d1e5ff7439898f8060aeaa4be389ca94a8e5a))
* **drivers:** r25 I-2 MySQL open() is idempotent - reuse working connection, no leak ([08e270d](https://github.com/interaqtdev/interaqt/commit/08e270de00a26820b2295ec64892b0bb16661aab))
* **runtime:** r25 I-3 record-target atomic write path normalizes json fields ([df45bfe](https://github.com/interaqtdev/interaqt/commit/df45bfe88983fbd2fb5f54b15845b18a6d254562))
* **storage:** r25 F-1 in-row base create events carry default-only fields; F-2 filtered-relation EXIST folds predicate into subquery ([5433cf7](https://github.com/interaqtdev/interaqt/commit/5433cf754161cf623ed42d1170369dbfad900665))

## [4.0.5](https://github.com/interaqtdev/interaqt/compare/v4.0.4...v4.0.5) (2026-07-12)

### Bug Fixes

* **drivers:** PostgreSQL getAutoId returns number — id type split broke merged-link row merging (r24 F-1) ([631a9ac](https://github.com/interaqtdev/interaqt/commit/631a9ac62564aa86c29d60277fc53101cde40f73))
* r23 dual same-target reliance fail-fast; txn rollback phantom events; declaration guards ([e53ef8c](https://github.com/interaqtdev/interaqt/commit/e53ef8c77cd11ad46459a3df372af943576d2dba))
* r23 follow-up — allow id type, drop Dictionary defaultValue guard, update fixtures/docs ([2233f29](https://github.com/interaqtdev/interaqt/commit/2233f298f4fbb791050a77212fd10afe157f1142))
* r24 — atomic read normalization, lockRecord graph lock, migration signature stability ([9677879](https://github.com/interaqtdev/interaqt/commit/96778796349dc17d62d818f0ec09097a55befcdc))

## [4.0.4](https://github.com/interaqtdev/interaqt/compare/v4.0.3...v4.0.4) (2026-07-12)

### Bug Fixes

* **drivers:** SQLite open/openForSchemaRead reuse existing connection (r22 I-5) ([5af1c72](https://github.com/interaqtdev/interaqt/commit/5af1c72f859cea50b863971eaf8ae4b2a11e6d66))
* **runtime,core:** fail fast on event-entity shadowing, unknown listener type, StateMachine graph violations (r22 I-1, I-2) ([e2a7f57](https://github.com/interaqtdev/interaqt/commit/e2a7f576457b2dc12695a6546a903c4fe0a2da62))
* **runtime:** isolate per-attempt events in transaction retry; delete events use event.record as old-state match snapshot (r22 F-2, I-3) ([40b5358](https://github.com/interaqtdev/interaqt/commit/40b5358654d97c6a523f9373765f6cdde7d07165))
* **storage:** resolve filtered-endpoint names in membership hooks; unify inline-link view event defaults (r22 F-1, I-4) ([caa0056](https://github.com/interaqtdev/interaqt/commit/caa005697863e1d5149ea9e0f9689dd341e763ea))

## [4.0.3](https://github.com/interaqtdev/interaqt/compare/v4.0.2...v4.0.3) (2026-07-12)

### Bug Fixes

* **builtins:** PayloadItem.type whitelist + Entity/Relation requires base; Payload rejects duplicate item names (r21 I-2) ([f740ef8](https://github.com/interaqtdev/interaqt/commit/f740ef856e633c72cb434a652c35b9916e579dd0)), closes [#4](https://github.com/interaqtdev/interaqt/issues/4)
* **core:** BoolExp atom handlers must return booleans - fail-closed (r21 I-3) ([0abe114](https://github.com/interaqtdev/interaqt/commit/0abe11407c7d98458679b25b6145ac96c0c36a8f))
* **runtime:** records-match local evaluation mirrors SQL semantics (r21 F-1) ([9e5c56b](https://github.com/interaqtdev/interaqt/commit/9e5c56b576bedca29b749e6604ceb6ff6e11618b))
* **storage:** combined addRelation-steal emits old-owner membership events; between rejects null bounds (r21 F-2, I-1) ([4ebf32a](https://github.com/interaqtdev/interaqt/commit/4ebf32a990940bb0b968e3adf798152cd3a7daca))

## [4.0.2](https://github.com/interaqtdev/interaqt/compare/v4.0.1...v4.0.2) (2026-07-11)

### Bug Fixes

* **core:** reject contradictory type/source/target on filtered/merged relations (r20 I-2) ([68d92fd](https://github.com/interaqtdev/interaqt/commit/68d92fdae193a6b26906a8b4c7f4c6893d622ba0))
* **runtime:** StateMachine trigger.record matches merged current state on update events (r20 F-5) ([abb9143](https://github.com/interaqtdev/interaqt/commit/abb9143436df379723e2f43d2a1b42c9223cbd57))
* **storage:** in-row link/combined writes emit filtered-view membership events; relation endpoints immutable through update; flashOut link create carries endpoints (r20 F-2, F-3, F-4) ([19990ab](https://github.com/interaqtdev/interaqt/commit/19990abf034fd72973e84d11c7062cb3d07fa6e6))
* **storage:** unify isReferenceValue path collection (between refs join the JOIN tree) + split null out of IN/NOT IN lists (r20 F-1, I-1) ([adabd1d](https://github.com/interaqtdev/interaqt/commit/adabd1d0aac9f36530e71fc320ade991de9a284f))

## [4.0.1](https://github.com/interaqtdev/interaqt/compare/v4.0.0...v4.0.1) (2026-07-11)

### Bug Fixes

* **builtins:** reject arrays in entity/relation payload structural check ([7b0adce](https://github.com/interaqtdev/interaqt/commit/7b0adce479bc5a1b2c909cf0487b4e5618b50050))
* **core:** BoolExp NOT propagates inverse through AND/OR (De Morgan) — guard fail-open ([b9a480f](https://github.com/interaqtdev/interaqt/commit/b9a480f1428b1ec7e41035a05c209a00ddb1b7ae))
* **storage:** combined-topology steal re-evaluates old owner's filtered membership ([7508337](https://github.com/interaqtdev/interaqt/commit/750833794a9cf8bb72c0507864fb3cee4377f20e))
* **storage:** hoist EXIST inner isReferenceValue paths into outer JOIN tree ([5b7c245](https://github.com/interaqtdev/interaqt/commit/5b7c24511f1b9bc2d7b2797d93eea0d0cadb3372))
* **storage:** normalize EXIST payload node forms in collectExistReferencePaths ([fc3b411](https://github.com/interaqtdev/interaqt/commit/fc3b411c7d91544ffd64c78dfe66ab8cda01d66c))

## [4.0.0](https://github.com/interaqtdev/interaqt/compare/v3.1.0...v4.0.0) (2026-07-11)

r18 deep review release. Full analysis: `agentspace/output/deep-review-2026-07-11-r18.md` and `agentspace/output/r18-test-blindness-retrospective.md` (PR [#34](https://github.com/InteraqtDev/interaqt/pull/34)).

### ⚠ BREAKING CHANGES

* **runtime:** migration manifest generator version bumped **2 → 3** — computation signatures now include plain-value args (`argsSignature`: StateMachine `trigger.keys`/`trigger.record` patterns and state-graph topology, `Every.notEmpty`, Transform eventDep record patterns, ...). Previously changing any of these produced a **zero-diff migration** and stale data silently sailed through. Manifests written by generator 2 are rejected with guidance: **regenerate your migration baseline after upgrading** (same policy as the 1 → 2 bump).

### ⚠ Behavior tightening (silently-broken declarations now fail fast)

These were previously accepted but produced silent data corruption or permanently-dead reactive behavior; they now throw with guidance:

* **storage+core:** a relation `sourceProperty`/`targetProperty` colliding with a **value property** on the endpoint family (base + filtered variants) fails fast — the relation silently swallowed the value property (scalar writes were expanded as related-record payloads, corrupting data).
* **core:** reserved property names `id`/`_rowId` (plus `source`/`target` on relation properties) and duplicate property names per entity/relation are rejected at `Entity.create`/`Relation.create` (with a `DBSetup` safety net for post-create pushes) — the framework silently overwrote/last-one-won before.
* **runtime:** dataDeps/eventDeps pointing at record names unknown to the storage schema (typos, entities not registered on the Controller, global dictionary names used as `recordName`) fail fast at setup with routing guidance — previously silent dead listeners (computations stayed stale forever with zero warning).
* **runtime:** ScopedSequence scope inputs are immutable after a number is assigned — updating a value-scope field or removing/replacing a ref-scope relation on a numbered record fails fast. Previously the record silently carried its number into another scope (duplicate numbers there; with the documented `UniqueConstraint(scope+number)` the target scope's creates hit the constraint **permanently**, since the counter rolls back with each failed transaction).

### Bug Fixes

* **runtime:** event-driven computations (StateMachine triggers, Transform `eventDeps`) declared with `type: 'update'` on a **filtered entity/relation name** were dead listeners — storage emits field updates under the physical base name only. Event-based update listeners are now normalized onto the physical name (like data-based ones) and routed back through the membership guard with the event's `recordName` rewritten to the view name; enter/exit remain driven by membership create/delete events (no double-firing). ([fdd3cbf](https://github.com/interaqtdev/interaqt/commit/fdd3cbf407b5d5a8b420ffaa454449675fa86d3b))
* **runtime:** view-name → physical-name resolution now comes from the compiled storage schema (`resolvedBaseRecordName`) instead of hand-walking controller-side `baseEntity`/`baseRelation` chains — this killed a sibling bug where **merged input views** (`inputEntities`/`inputRelations`) had dead update listeners on BOTH computation tracks (e.g. a `Summation` over an input view never reacted to member field updates). ([7bfe249](https://github.com/interaqtdev/interaqt/commit/7bfe2492))
* **runtime:** a setup-time **dead-listener invariant** (`assertListenerReachable`) now guards the whole subscription face; `addSourceMap`/`addSourceMaps` route through the same normalize+assert pipeline so no producer can bypass it. It also exposed and removed historically dead registrations on virtual endpoint links (`<relation>_source`/`_target` never emit events). ([7bfe249](https://github.com/interaqtdev/interaqt/commit/7bfe2492))
* **runtime:** `retrieveLastValue` keys on presence (`!== undefined`) instead of truthiness — computed values `0`/`false`/`''` are no longer misread as missing. ([fdd3cbf](https://github.com/interaqtdev/interaqt/commit/fdd3cbf407b5d5a8b420ffaa454449675fa86d3b))
* **tests:** the activity fixture itself carried the value/relation property collision (dead scalar `message` on `Request`) — cleaned up when the new guard caught it.

### Tests & docs

* regressions: `tests/runtime/review-fixes-2026-07-11-r18.spec.ts` (16 cases: F-1 routing incl. enter/no-double-fire, migration argsSignature visibility + cross-process stability, ScopedSequence immutability, merged-input routing, typo/dict-name fail-fast, addSourceMap no-bypass) + `tests/storage/review-fixes-2026-07-11-r18.spec.ts` (9 cases: namespace collisions, reserved/duplicate names)
* dimension registry gains two **mechanism axes** (computation track, listened-name form) and the "enumerate all readers of a declaration surface when fixing routing bugs" checklist (`tests/runtime/WritingComputationTests.md`)
* `AGENTS.md` + always-applied Cursor rule: mandatory systemic bug-fix checklist ("fix the class, not the instance")
* knowledge base: view-name event semantics (usage/09), ScopedSequence scope immutability contract (usage/04), reserved-name and namespace-collision anti-patterns (usage/19)

## [3.1.0](https://github.com/interaqtdev/interaqt/compare/v3.0.2...v3.1.0) (2026-07-11)

r17 deep review release. Full analysis: `agentspace/output/deep-review-2026-07-11-r17.md` and `agentspace/output/r17-test-blindness-retrospective.md` (PR [#33](https://github.com/InteraqtDev/interaqt/pull/33)).

### ⚠ Behavior tightening (silently-broken declarations now fail fast)

These declarations/inputs were previously accepted but produced silent data corruption; they now throw with guidance:

* **core:** symmetric relations (source === target with the same property name) now require `type: 'n:n'` — symmetric 1:1/n:1 only ever wrote one readable side (`A.spouse = B` while `B.spouse` stayed empty). Use distinct property names for directed self-references.
* **core:** `isTargetReliance` now requires `type: '1:1'` or `'1:n'` — with n:1/n:n a shared target was cascade-deleted while other sources still held it.
* **builtins:** payload `type: 'number'` rejects `NaN`/`±Infinity`; `type: 'object'` (non-collection) rejects arrays.
* **storage:** merging duplicate `attributeQuery` keys with conflicting `matchExpression`/`modifier` fails fast (previously the filter was silently dropped, returning unfiltered related records).
* New mutation events (previously incorrectly missing): link `update` events for same-id `&` in-place changes; business-link `delete` events on combined-topology steals. Listeners on these relation events (StateMachine triggers, Transform eventDeps) will now fire where they previously did not.

### Bug Fixes

* **storage+runtime:** r17 fatal fixes ([0118d88](https://github.com/interaqtdev/interaqt/commit/0118d88606b00eaecfb346b0ce5b8575e8dc2311))
  * exclusive 1:1 steal — assigning an already-owned 1:1 target by ref now unlinks the previous owner (create/update/addRelation, merged & isolated topologies; forward/reverse queries no longer contradict)
  * same-id `&` in-place updates emit link update events (reactive computations over link properties no longer go stale); combined topology no longer lets flashOut overwrite the new values with old row data
  * symmetric n:n + per-link item-state aggregations fall back to full recompute (both endpoints count correctly; edge deletion no longer crashes with "count became negative")
  * match paths with multiple consecutive symmetric segments expand ALL segments (cartesian variants) instead of silently returning half results
* **storage:** first-run catches by the new structural test layers ([6510ea6](https://github.com/interaqtdev/interaqt/commit/6510ea6e), [9d1f1f3](https://github.com/interaqtdev/interaqt/commit/9d1f1f32))
  * symmetric fan-out no longer mis-attaches `&` link data to a sibling edge of the far endpoint
  * combined-topology entity delete clears combined-link columns (no more dangling links that were event-deleted but still queryable)
  * combined-link steal via addRelation no longer crashes on OR-matched unrelated rows and emits the business-link delete event
  * combined replace-by-ref no longer drops `&` attributes carried on the ref
* **storage:** symmetric `&` nested endpoint entity attributes (e.g. `friends.&.source.name`) no longer throw raw SQL errors — the JOIN tree now expands direction variants in sync with the SELECT ([ffe0d42](https://github.com/interaqtdev/interaqt/commit/ffe0d428))

### Tests & docs

* structural test layers: event-completeness oracle (storage + runtime variants), write-path × physical-topology matrix, symmetric × all-six-aggregations matrix (naive-recompute oracle), symmetric path matrix, dimension registry with consolidation policy (`tests/runtime/WritingComputationTests.md`)
* point regressions strictly covered by the matrices were consolidated (unique assertions migrated first; detection power re-verified by mutation testing: 12 matrix cases turn red against the pre-fix baseline)
* security docs: `dataPolicy.match` must be paired with `dataPolicy.attributeQuery` (column projection is otherwise caller-controlled)

## [3.0.2](https://github.com/interaqtdev/interaqt/compare/v3.0.1...v3.0.2) (2026-07-10)

### Bug Fixes

* **runtime+storage:** r16 deep review — patch envelope guard, membership create event contract, single-field aggregation, migration chained event-rebuild ([182aa4e](https://github.com/interaqtdev/interaqt/commit/182aa4e5e24ce019e41848a56d13e3bae75c4e1b))

## [3.0.1](https://github.com/interaqtdev/interaqt/compare/v2.0.4...v3.0.1) (2026-07-10)

### ⚠ BREAKING CHANGES

* **builtins+core:** remove the Attributive concept — Condition is the single guard concept

### Bug Fixes

* **runtime+storage+builtins+drivers:** r13 review — guard boolean contract, undefined write-through, transform id collision ([60f7ab5](https://github.com/interaqtdev/interaqt/commit/60f7ab5c92288c19f0b55a6e8a4282ca148cc6f3))
* **runtime+storage+builtins:** r15 deep review — statemachine computeValue contract, migration cross-process resume, ComputationResult envelope guard ([86d1bff](https://github.com/interaqtdev/interaqt/commit/86d1bff6732d5a5996d2a1320fed1852f6df1eae))
* **runtime+storage+drivers:** resolve all r13 significant-improvement items (I-1..I-10) ([52e57fe](https://github.com/interaqtdev/interaqt/commit/52e57fe9bfad08ca471b406d8f4afc94d7b03dd5))

### Code Refactoring

* **builtins+core:** remove the Attributive concept — Condition is the single guard concept ([0c43aee](https://github.com/interaqtdev/interaqt/commit/0c43aee95104f467c61fac3eacbc1b172753b5ba))

## [3.0.0](https://github.com/interaqtdev/interaqt/compare/v2.0.4...v3.0.0) (2026-07-10)

### ⚠ BREAKING CHANGES

* **builtins+core:** remove the Attributive concept — Condition is the single guard concept

### Bug Fixes

* **runtime+storage+builtins+drivers:** r13 review — guard boolean contract, undefined write-through, transform id collision ([60f7ab5](https://github.com/interaqtdev/interaqt/commit/60f7ab5c92288c19f0b55a6e8a4282ca148cc6f3))
* **runtime+storage+drivers:** resolve all r13 significant-improvement items (I-1..I-10) ([52e57fe](https://github.com/interaqtdev/interaqt/commit/52e57fe9bfad08ca471b406d8f4afc94d7b03dd5))

### Code Refactoring

* **builtins+core:** remove the Attributive concept — Condition is the single guard concept ([0c43aee](https://github.com/interaqtdev/interaqt/commit/0c43aee95104f467c61fac3eacbc1b172753b5ba))

## [2.0.4](https://github.com/interaqtdev/interaqt/compare/v2.0.3...v2.0.4) (2026-07-10)

### Bug Fixes

* **runtime+storage+core+builtins+drivers:** r12 review — global patch envelope, reference-value joins, declaration-mode conflicts, json canonical form, driver parity ([3f161e5](https://github.com/interaqtdev/interaqt/commit/3f161e599632a4b35c74c710716b481399e18598))

## [2.0.3](https://github.com/interaqtdev/interaqt/compare/v2.0.2...v2.0.3) (2026-07-10)

### Bug Fixes

* **runtime+storage+builtins:** r11 review — propagation cycle guard, GetAction name binding, json IN/NOT IN, duplicate eventSource names, RealTime zero-trigger fail-fast ([523dc31](https://github.com/interaqtdev/interaqt/commit/523dc31662f0c72cf11f88355c46ea7d1ed05424))
* **runtime:** allow zero-dataDeps global RealTime (migration rebuild is a valid trigger); test matrix corrections for r11 fail-fasts; docs: storage.listen transaction semantics ([02a5ebf](https://github.com/interaqtdev/interaqt/commit/02a5ebfbe38efc18c10b2e14513510607df33cf3))

## [2.0.2](https://github.com/interaqtdev/interaqt/compare/v2.0.1...v2.0.2) (2026-07-09)

### Bug Fixes

* **core+storage+runtime+builtins:** fail-fast for silent-failure paths found in r10 review ([fe67519](https://github.com/interaqtdev/interaqt/commit/fe67519f442e5cebf9b26f427f1ca5f8310425d5))

## [2.0.1](https://github.com/interaqtdev/interaqt/compare/v2.0.0...v2.0.1) (2026-07-09)

### Bug Fixes

* **build:** publish drivers as the interaqt/drivers subpath entry — drivers import shared singletons from the main entry; README quick-start import (F-3) ([de4bca4](https://github.com/interaqtdev/interaqt/commit/de4bca40673474ce19a9628ebf79db5a418fec8e))
* **builtins+storage:** dataPolicy.attributeQuery enforced as fixed projection (policy wins, callers cannot widen); computed properties fail fast on relation access instead of silently corrupting ([dad1260](https://github.com/interaqtdev/interaqt/commit/dad126075b1474326b915d786eaa78c276fbb3de))
* **builtins:** isActivityHead uses the recursion head param — group-head activities no longer stack-overflow; activityId fail-closed (F-1, R-1) ([58f62fe](https://github.com/interaqtdev/interaqt/commit/58f62fe05409fea23a705db69b0188f6c06fcb3c))
* **builtins:** serialization joins the unified core pipeline — Interaction.stringify via stringifyInstance, parse decodes functions and preserves uuid, Transfer/ActivityGroup/Attributives registered (F-2, I-7) ([ffc2393](https://github.com/interaqtdev/interaqt/commit/ffc23936f2cf74503ff363465431c180579108c8))
* **core+builtins:** serialization round-trip completeness — Payload/PayloadItem/DataPolicy via stringifyInstance, EventSource registered with full public schema ([c13bba7](https://github.com/interaqtdev/interaqt/commit/c13bba76f6ea3601d3a694ba7c205ab443f3cec2))
* **drivers:** atomic parameterized id allocation for SQLite/MySQL; safe MySQL database bootstrap; document MySQL transaction limitation ([e6386d0](https://github.com/interaqtdev/interaqt/commit/e6386d0cc069b7bfa54a964296fe9547420b13e7))
* **drivers:** SQLite insert() returns RETURNING rows instead of run() metadata (R-2) ([ce25ed1](https://github.com/interaqtdev/interaqt/commit/ce25ed12de3aeed71e3566712a17ca74ba3e07f0))
* **runtime+storage:** filtered-source aggregations react to in-member field updates; '&' link data survives update/1:1/1:n paths; 1:n ownership steal no longer crashes ([0f3dfb3](https://github.com/interaqtdev/interaqt/commit/0f3dfb3e913e798119842cd81d0ee04a7f2d0026))
* **runtime:** Custom records dataDep requires explicit attributeQuery (F-3) ([f588b7c](https://github.com/interaqtdev/interaqt/commit/f588b7c49f37a9caa7b5683a8a89dee5a617b9f0))
* **runtime:** dedupe the _self host-create listener against dataDep-registered ones — global+property dataDeps no longer double-run the computation (R-3) ([7698b66](https://github.com/interaqtdev/interaqt/commit/7698b664136dd08d7426b16492f82497829679f4))
* **runtime:** filtered membership diff evaluates old members on the old base record (R-9) ([40bec9c](https://github.com/interaqtdev/interaqt/commit/40bec9c5d9580de5e46d05c9e23e8b858109a4f8))
* **runtime:** global dict dataDep events are filtered by key for create and update (F-5) ([41a4c57](https://github.com/interaqtdev/interaqt/commit/41a4c57af772172f01063e325cbb8022783ba05c))
* **runtime:** lifecycle edge hardening — atomic scheduler listener swap, migration filtered-event routing parity, clear recovery guidance ([36e8883](https://github.com/interaqtdev/interaqt/commit/36e888334daaffd51af84db60e258442382382d3))
* **runtime:** PropertyAverage guards against negative count, aligned with PropertyCount (R-6.1) ([a53f14a](https://github.com/interaqtdev/interaqt/commit/a53f14a55f361ba8b33b0fa8327d91928e9c705d))
* **runtime:** PropertyEvery/PropertyAny fall back to fullRecompute on missing relation records (R-3) ([621ca99](https://github.com/interaqtdev/interaqt/commit/621ca990abcfddce4bf8772368519c5f359ec00d))
* **runtime:** StateMachine computeTarget results normalized to {id}[] — {source,target}/pair forms resolve relation records, invalid forms fail fast (R-2) ([f6e7a44](https://github.com/interaqtdev/interaqt/commit/f6e7a44c484001c5290da331e839fb57f4a45334))
* **runtime:** StateMachine trigger.keys validated at setup — relation attributes, unknown properties and empty arrays are rejected (R-1) ([2836635](https://github.com/interaqtdev/interaqt/commit/28366353cbd11bbd721ba1b4eccc300650a7b228))
* **runtime:** Transform update patch cleans up derived rows when the source row is gone (R-7) ([a352260](https://github.com/interaqtdev/interaqt/commit/a352260b2ad8b315e48210dcd6daab8542ae6212))
* **runtime:** trigger.keys validation expands merged entity inputEntities; docs: Custom dataDeps contract notes ([feab45b](https://github.com/interaqtdev/interaqt/commit/feab45be8420cf0152afdc2c04586c2960fe0a9e))
* **storage+builtins:** fail-fast for silently-corrupting declarations — filtered-item own properties, duplicate relation property names, __type discriminator writes; goto cycle detection covers interior cycles; cross-activity activityId validation; document mutation-event snapshot shapes in knowledge base ([bc288d6](https://github.com/interaqtdev/interaqt/commit/bc288d62e72404a4a8ccab4221192e1c15f17d69))
* **storage+builtins:** symmetric relation delete/update covers both endpoint sides; dataPolicy.modifier limit cannot be paginated around; 'program' ActivityGroup fails fast ([50ac850](https://github.com/interaqtdev/interaqt/commit/50ac85018b32f02bd6413e3d8e19f1f048000baf))
* **storage+runtime+core:** honest oldRecord semantics, combined-record event oracle, fromObject contract, cascade event backfill perf, serialization trust boundary docs ([ed806d9](https://github.com/interaqtdev/interaqt/commit/ed806d97058c2f840c0694fd33c8524f7e40b018))
* **storage+runtime:** relations on filtered-entity endpoints survive setup; aggregation create path fetches full record; callback without attributeQuery fails fast ([3628671](https://github.com/interaqtdev/interaqt/commit/362867103c475ca6e5cfb5de6a9802793d74255f))
* **storage:** compound matchExpression merges whole BoolExp on filtered relation attributes (F-2) ([2b2b71b](https://github.com/interaqtdev/interaqt/commit/2b2b71b3d62f3695f27d00196d5c4e08f068747a))
* **storage:** controlled errors for previously-deferred crashes — big IN over driver bind-param limit, duplicate xToMany refs are idempotent (conflicting '&' fails fast), 'contains' on non-collection property ([c00dfbc](https://github.com/interaqtdev/interaqt/commit/c00dfbc92a4ac4f1a3f2c348ff4c0fd0d7469bd7))
* **storage:** filtered membership changedFields uses the actual write set incl. computed columns (F-1) ([4dc16db](https://github.com/interaqtdev/interaqt/commit/4dc16dbedd53a0a84ff872b78d27e6b305e50bcc))
* **storage:** relation-side x:n attributes resolve reverse info; null-link guards in query executor (F-4) ([7247cee](https://github.com/interaqtdev/interaqt/commit/7247cee99dd8431dbd740945d46cb85601e891d3))

## [2.0.0](https://github.com/interaqtdev/interaqt/compare/v2.0.0-alpha.0...v2.0.0) (2026-07-09)

## [2.0.0-alpha.0](https://github.com/interaqtdev/interaqt/compare/v1.7.0-alpha.0...v2.0.0-alpha.0) (2026-07-09)

### Bug Fixes

* **builtins,drivers:** guard hardening and driver contract fixes ([1c48084](https://github.com/interaqtdev/interaqt/commit/1c48084c582bf6adc560334f88af448e0dc17478))
* **builtins:** activity stateVersion OCC uses the atomic CAS primitive instead of find-then-update (R-1) ([4377415](https://github.com/interaqtdev/interaqt/commit/4377415cdf40f5e00403296bff97165a16d46560))
* **core:** BoolExp.or standardizes ExpressionData like .and; missing right operand fails fast (R-7) ([9825192](https://github.com/interaqtdev/interaqt/commit/9825192d29d7a090d2a74fd612bf62ab2e3d69e0))
* **drivers:** MySQL open() reconnects with the target database and closes the bootstrap connection; SQLite update() returns RETURNING rows (R-3, R-5) ([8ba8c7b](https://github.com/interaqtdev/interaqt/commit/8ba8c7b8ffe6ee87af5f1ab336fc0b809cefba16))
* **runtime,storage:** update events carry changed keys; trigger.keys subset matching; ambiguous transfers throw (F-3, R-4) ([10f8cf4](https://github.com/interaqtdev/interaqt/commit/10f8cf4ab81732612d698456da8623c2d732dc7e))
* **runtime/computations:** empty-set Every, NaN guards, property bound-state resets, RealTime validation ([812e358](https://github.com/interaqtdev/interaqt/commit/812e3586e777ea8c5f59e975c4238ad96dfcf196))
* **runtime/computations:** property aggregation handles fall back to fullRecompute on unknown related events and guard missing relation records (I-1, I-2) ([fa3e5d3](https://github.com/interaqtdev/interaqt/commit/fa3e5d38ea86e34f5ced983f7025be85c1c88f2f))
* **runtime:** clearer incremental-only full-recompute error; RealTime falls back or fails clearly when solve() throws (I-3, I-4) ([7d73e52](https://github.com/interaqtdev/interaqt/commit/7d73e525c4b1a52f84112c6d44b3b77f89f4de7e))
* **runtime:** fail fast on bare property dataDep without attributeQuery (F-2) ([1ab1711](https://github.com/interaqtdev/interaqt/commit/1ab1711bdc9c82964ecc9f1ced3227ec627a1a23))
* **runtime:** filtered predicate changes produce membership diffs, rebuild seeds, and diff review items during migration (F-1) ([13d9ad7](https://github.com/interaqtdev/interaqt/commit/13d9ad74b3136abcc932572ce77a03fe87bfc363))
* **runtime:** function-valued bound-state defaultValue enters the migration state signature (R-8) ([7ffd288](https://github.com/interaqtdev/interaqt/commit/7ffd2880154095e72e0d86da9d283ef4e784ca4c))
* **runtime:** handleAsyncReturn locks the whole freshnessKey row set before the isLatest check; lockRows takes locks in id order (R-2) ([6ff6b08](https://github.com/interaqtdev/interaqt/commit/6ff6b08a93955cc9d2c876325d2ccb9da122fdf9))
* **runtime:** idempotent scheduler setup, serialized single-connection transactions, migration bookkeeping ([2c933d4](https://github.com/interaqtdev/interaqt/commit/2c933d4198e178cde24978d256f624e384d854d4))
* **storage:** NULL matching, fan-out pagination, boolean read normalization ([e07814e](https://github.com/interaqtdev/interaqt/commit/e07814ed6d50cb319d419e79fca878761b93e027))
* **storage:** support self-referencing 1:1 reliance by skipping table combine (F-4) ([eb16dff](https://github.com/interaqtdev/interaqt/commit/eb16dfffb8711d38780eb8600d77297f95f69b96))

## [1.7.0-alpha.0](https://github.com/interaqtdev/interaqt/compare/v1.6.0...v1.7.0-alpha.0) (2026-07-08)

### ⚠ BREAKING CHANGES

* **runtime:** remove legacy computation-id normalization; require explicit computation type names
* **runtime:** reject old-generator manifests instead of adopting them

### Bug Fixes

* **ci:** make PostgreSQL Concurrency workflow actually pass, fixing real bugs it uncovered ([c1617c8](https://github.com/interaqtdev/interaqt/commit/c1617c879458631693fb62732355601795304149))
* resolve fatal issues F1-F7 from core/runtime/builtins review ([db2ee82](https://github.com/interaqtdev/interaqt/commit/db2ee82ac82f33aebd36cb1effe8fd8e235d88d7))
* resolve significant core/builtins issues S9-S17,S19-S23,M-1 from review ([0139685](https://github.com/interaqtdev/interaqt/commit/0139685d546841832a1422676a50477a7c1912b9))
* **runtime:** backfill new fact property defaults, close remaining rebuild-graph gaps, remove physical-move exemption ([1fc4574](https://github.com/interaqtdev/interaqt/commit/1fc457439948597629418ad4684f7b183630a7b5))
* **runtime:** collect StateNode.computeValue / StateTransfer.computeTarget into migration function signatures ([5b1adc2](https://github.com/interaqtdev/interaqt/commit/5b1adc26bb958e59bcac7b87e4379ce9fa1f0597))
* **runtime:** fail fast on missing computeTarget; make initial-value backfill an internal write ([73c79ba](https://github.com/interaqtdev/interaqt/commit/73c79baf90d23eefd18cf85ff827e4369a71b2c4))
* **runtime:** hard-deletion recompute propagates delete events to downstream computations ([2a924e0](https://github.com/interaqtdev/interaqt/commit/2a924e0dcc0ab3d53352f65a46a2ce91e9e70ec0))
* **runtime:** migration rebuild graph misses downstream of relation and filtered-entity outputs ([1f61161](https://github.com/interaqtdev/interaqt/commit/1f61161ae905f4b52b2d511bf2a823a59a3f4066))
* **runtime:** only demand migration handlers for computations whose output is rebuilt ([80a7195](https://github.com/interaqtdev/interaqt/commit/80a71954471c7da1cb0b09a03efb71ba72ec8e31))
* **runtime:** parameterize migration bookkeeping SQL and add migration lock recovery ([f65ac34](https://github.com/interaqtdev/interaqt/commit/f65ac34383ce4df4201ba4746e31e05800b88ef5))
* **runtime:** reset record-bound aggregate state on membership delete events; add regression tests and docs ([dd5feef](https://github.com/interaqtdev/interaqt/commit/dd5feefcceb8c9bfc5abccf520b3a0c81de1ab4d))
* **storage:** add missing MatchExpressionData type import in MergedItemProcessor ([f5654ed](https://github.com/interaqtdev/interaqt/commit/f5654ed3a5f7aa540e7fce1c787b78882e8f991a))
* **storage:** address robustness, performance and code-quality issues from deep analysis ([5906049](https://github.com/interaqtdev/interaqt/commit/59060492701b5b2c0fb6567d88b29f5301243df2))
* **storage:** resolve fatal bugs F1-F8 in erstorage ([4053d13](https://github.com/interaqtdev/interaqt/commit/4053d138582d3168fca59828fea7c0d951de55df))

### Code Refactoring

* **runtime:** reject old-generator manifests instead of adopting them ([3ee7aec](https://github.com/interaqtdev/interaqt/commit/3ee7aecb510d794f81a4cf44204cde4b5074b3f8))
* **runtime:** remove legacy computation-id normalization; require explicit computation type names ([5aa8c46](https://github.com/interaqtdev/interaqt/commit/5aa8c46d905f86d68aa573fc69e41833ab911c8c))

## [1.6.0](https://github.com/InteraqtDev/interaqt/compare/v1.5.9...v1.6.0) (2026-05-29)


### Features

* **runtime:** plan data-based incremental deps ([abd7ce0](https://github.com/InteraqtDev/interaqt/commit/abd7ce0392291244c8bf16bd6870084ad19acc7b))

## [1.5.9](https://github.com/InteraqtDev/interaqt/compare/v1.5.8...v1.5.9) (2026-05-16)


### Features

* add scoped sequence match support ([605dde0](https://github.com/InteraqtDev/interaqt/commit/605dde09c428a3011d11ac5afb9711f27fdbfaa2))

## [1.5.8](https://github.com/InteraqtDev/interaqt/compare/v1.5.7...v1.5.8) (2026-05-15)


### Features

* add scoped sequence computation ([c820513](https://github.com/InteraqtDev/interaqt/commit/c8205133f850f7807471abc11ed772a4172be733))

## [1.5.7](https://github.com/InteraqtDev/interaqt/compare/v1.5.6...v1.5.7) (2026-05-14)


### Bug Fixes

* stabilize migration computation identity ([fd6d5e3](https://github.com/InteraqtDev/interaqt/commit/fd6d5e3da1d83844cbc48299bb4d2c8694c1fb55))

## [1.5.6](https://github.com/InteraqtDev/interaqt/compare/v1.5.5...v1.5.6) (2026-05-14)

## [1.5.5](https://github.com/InteraqtDev/interaqt/compare/v1.5.4...v1.5.5) (2026-05-14)


### Bug Fixes

* support computation takeover migration ([c7fea53](https://github.com/InteraqtDev/interaqt/commit/c7fea538a5ea632772b2adc8f7406eb430119c96))

## [1.5.4](https://github.com/InteraqtDev/interaqt/compare/v1.5.3...v1.5.4) (2026-05-07)


### Bug Fixes

* require rebuild handlers for non-computable migrations ([0966a16](https://github.com/InteraqtDev/interaqt/commit/0966a16ea109b4c4afba1adc08a579dd0c602405))

## [1.5.3](https://github.com/InteraqtDev/interaqt/compare/v1.5.2...v1.5.3) (2026-05-07)


### Bug Fixes

* accept reviewed event rebuild decisions ([775ad5c](https://github.com/InteraqtDev/interaqt/commit/775ad5cb3d728e854873376a7a6a65ec4b845a03))

## [1.5.1](https://github.com/InteraqtDev/interaqt/compare/v1.5.0...vnull) (2026-05-07)


### Bug Fixes

* harden data migration safety gates ([f002598](https://github.com/InteraqtDev/interaqt/commit/f002598ad2a23bbe9e3ebc80942b42ecdafdad9c))

## [1.5.1](https://github.com/InteraqtDev/interaqt/compare/v1.5.0...v1.5.1) (2026-05-07)


### Bug Fixes

* harden data migration safety gates ([f002598](https://github.com/InteraqtDev/interaqt/commit/f002598ad2a23bbe9e3ebc80942b42ecdafdad9c))

## [1.5.0](https://github.com/InteraqtDev/interaqt/compare/v1.4.0...v1.5.0) (2026-05-06)


### Features

* add data migration phase 1 support ([8143a1b](https://github.com/InteraqtDev/interaqt/commit/8143a1b69147e4a275367915130e48e00f60cc23))
* add two-step migration review ([8c14e1b](https://github.com/InteraqtDev/interaqt/commit/8c14e1bf646ea3d80e6048de39817dbdbe5864b1))

## [1.4.0](https://github.com/InteraqtDev/interaqt/compare/v1.3.0...v1.4.0) (2026-05-02)


### Features

* add dispatch transaction contract ([a52dda9](https://github.com/InteraqtDev/interaqt/commit/a52dda917ba26dc58772fb2932303892cf6bcec4))

## [1.3.0](https://github.com/InteraqtDev/interaqt/compare/v1.2.0...v1.3.0) (2026-05-02)


### Features

* add schema-level data constraints ([be0df4c](https://github.com/InteraqtDev/interaqt/commit/be0df4cf0c908683bb44e883e399c99423035b1e))

## [1.2.0](https://github.com/InteraqtDev/interaqt/compare/v1.1.3...v1.2.0) (2026-05-02)


### Bug Fixes

* atomicize reactive computation updates ([88232b2](https://github.com/InteraqtDev/interaqt/commit/88232b2137028afa22d960d636da4b4e25b62697))
* close PostgreSQL computation concurrency gaps ([5c3c27a](https://github.com/InteraqtDev/interaqt/commit/5c3c27a0ef93721c9b9cf367d103d02c1f2cef70))
* externalize node async hooks in build ([0547a24](https://github.com/InteraqtDev/interaqt/commit/0547a24ef7218bd26c4dcf66ca5e530399169ee6))
* isolate dispatch retry arguments ([5683bd6](https://github.com/InteraqtDev/interaqt/commit/5683bd6d331a29f60e96d90ee90b01ffced1b645))


## [1.1.3](https://github.com/InteraqtDev/interaqt/compare/v1.1.2...v1.1.3) (2026-03-22)

## [1.1.2](https://github.com/InteraqtDev/interaqt/compare/v1.1.1...v1.1.2) (2026-03-22)

## [1.1.1](https://github.com/InteraqtDev/interaqt/compare/v1.1.0...v1.1.1) (2026-03-04)


### Bug Fixes

* correct RealTime.is() type check to match actual _type value ([ab1f329](https://github.com/InteraqtDev/interaqt/commit/ab1f329143a263613ff000dc8725ac3ae2fa71d0))
* patch loop early-exit in applyResultPatch and remove incorrect name length constraint ([8eaa422](https://github.com/InteraqtDev/interaqt/commit/8eaa4226025fe13faad07ab41e5f51d0233c8c5b))

## [1.1.0](https://github.com/InteraqtDev/interaqt/compare/v1.0.0...v1.1.0) (2026-02-21)


### Features

* implement interaction context and refactor activity ([1950dca](https://github.com/InteraqtDev/interaqt/commit/1950dcaf7cdb990d8f7ef9792c4c1bff67b84a1c))

## [1.0.0](https://github.com/InteraqtDev/interaqt/compare/v0.9.0...v1.0.0) (2026-02-20)


### Bug Fixes

* use import type for type-only imports in InteractionCall ([2952e4d](https://github.com/InteraqtDev/interaqt/commit/2952e4d4db098b9b2da9a1d09845ff03e83cd480))

## [0.8.15](https://github.com/InteraqtDev/interaqt/compare/v0.8.14...v0.8.15) (2026-01-29)


### Bug Fixes

* use record instead of oldRecord in Count delete event handling ([06375f0](https://github.com/InteraqtDev/interaqt/commit/06375f0aecf43f7bc1abced4362bea15421abb5f))

## [0.8.14](https://github.com/InteraqtDev/interaqt/compare/v0.8.13...v0.8.14) (2026-01-16)


### Bug Fixes

* propagate computed updates to count callbacks ([0875658](https://github.com/InteraqtDev/interaqt/commit/08756583e217d43f50f5fe928f25d8e0ad16a4b9))

## [0.8.12](https://github.com/InteraqtDev/interaqt/compare/v0.8.11...v0.8.12) (2025-11-17)

## [0.8.11](https://github.com/InteraqtDev/interaqt/compare/v0.8.10...v0.8.11) (2025-11-16)

## [0.8.10](https://github.com/InteraqtDev/interaqt/compare/v0.8.8...v0.8.10) (2025-11-09)


### Bug Fixes

* storage assign table and prop name ([7d5b3d5](https://github.com/InteraqtDev/interaqt/commit/7d5b3d541da341b1eeea8349010db90b929dcce4))
