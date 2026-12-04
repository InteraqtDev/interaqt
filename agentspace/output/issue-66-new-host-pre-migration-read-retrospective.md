# 复盘：新宿主的 ScopedSequence 迁移无法生成 diff（issue #66）为什么逃过了测试体系

- 日期：2026-12-04
- 关联：issue #66；issue #55（destructive-scope 适用性，同一维度的另一组读者，复盘见 `issue-55-destructive-scope-applicability-retrospective.md`）
- 证据纪律：每条归因附源码锚点或红-绿实验；新增用例全部在 v4.14.0 的 `migration.ts` 上做了敏感性实验。

---

## 〇、结论

| 编号 | 缺陷 | 逃逸机理 | 盲区类型 |
|------|------|---------|---------|
| D-1 | 新增实体（或 n:n 关系）带无 `initializeFrom` 的 ScopedSequence 时，`generateMigrationDiff()` 在 PGLite / PostgreSQL 上报 `relation "<Host>" does not exist`，在 SQLite 上报 `no such table`；`migrate()` 的入口核对有同样的查询 | ScopedSequence 迁移用例的宿主全部在 v1 中已存在；迁移生成 fuzz 的 `addEntity` 变异不携带 ScopedSequence；issue #55 建立的「源 schema 存在性」维度只覆盖了 destructive-scope 读者 | 手写矩阵缺格 + 生成域缺计算类型 + 维度建立后未枚举同族读者 |

影响面：所有已有数据库在这类迁移上都无法生成 diff，也就无法迁移。全新安装（`setup(true)`）不经过 diff 生成，不受影响。

## 一、根因：按新模型编译的读句柄读取迁移前的存量行

`generateMigrationDiff` 与 `migrate` 在应用 schema 之前需要读取若干记录的存量行：ScopedSequence 无种子初始化要求宿主为空（`addScopedSequenceNoSeedReview`、`assertScopedSequenceNoSeedDecisions`），computation takeover 需要统计已有输出（`readTakeoverScope`）。三者都经由 `readManifestRecords`。

读句柄由 `createMigrationReadHandle` 根据迁移计划中的 `dbSetup` 创建，而 `dbSetup` 来自 `prepareMigrationAdditive` 对**新模型**的 `compileSchema`。因此读句柄认识新模型中新增的记录，会把它翻译成尚未创建的表（或尚未添加的列）并发出查询。v4.14.0 的 `readManifestRecords` 只在「没有任何查询句柄」的回退分支里查看旧 manifest；有句柄时直接查询，对源 schema 中不存在的记录同样如此。

正确的语义在回退分支里早已存在：源 schema 不含该记录时返回空集。修复把这条判定提到函数开头，并与 issue #55 的 `getDestructiveScopeRecordName` 收敛到同一个判定 `sourceSchemaContainsRecord(manifest, recordName)`（源 schema 未知按存在处理）。

读者枚举（修类不修例第 1 条）：

| 读者 | 修复前对新记录的行为 | 是否可达 |
|---|---|---|
| `addScopedSequenceNoSeedReview`（diff） | 查询不存在的表，diff 生成失败 | 可达（issue 场景） |
| `assertScopedSequenceNoSeedDecisions`（migrate 入口，位于 `applyMigrationSchema` 之前） | 同上，迁移失败 | 可达（手写已批准 diff 时） |
| `readTakeoverScope`（diff 与入口核对） | 同上 | 不可达：`isFactToComputationTakeover` 要求旧模型中存在该属性 |
| `getDestructiveScopeRecordName` | 已正确（issue #55 修复） | — |
| `seedScopedSequenceInitializers`（`initializeFrom` 播种） | 正确：在 schema 应用之后运行，读取的是已创建的空表 | — |
| `getCascadeAwareDeletionScope` 的模拟 | 正确：在回滚事务内先执行新 schema 的 DDL 再读取 | — |

## 二、为什么测试体系没有抓到

### 2.1 手写矩阵：宿主生命周期只取了「已存在」

`scopedSequence.spec.ts` 中的迁移用例覆盖了「已存在且为空」（允许 no-seed）、「已存在且有存量行」（阻止 no-seed）、「已存在且有存量值」（`initializeFrom` 播种）三格，宿主全部在 v1 中声明。「宿主在本次迁移中新建」这一格从未出现。`postgresqlScopedSequence.spec.ts` 只覆盖运行期并发分配，没有迁移用例。

### 2.2 生成域：`addEntity` 变异不携带 ScopedSequence

`migrationGenerativeFuzz.spec.ts` 有 `addEntity` 变异，并断言新实体迁移后为空；但生成域中的计算类型不包含 ScopedSequence（`migrationGenerativeFuzz.spec.ts`、`migrationDestructiveFuzz.spec.ts`、`fuzzSchema.ts` 与 `fuzzOps.ts` 中均无该类型）。新实体只携带普通属性，issue 中的 `noseq` 对照恰好是 fuzz 能覆盖的形态。

### 2.3 维度已建立，但没有枚举同族读者

issue #55 的复盘已经把「可删除记录类型在源 schema 中的存在性」登记为维度，并让 destructive-scope 的六个读者收敛到 `getDestructiveScopeRecordName`。`readManifestRecords` 同样读取「迁移前的存量行」，回答的也是「该记录在源 schema 中是否存在」，但它属于 ScopedSequence / takeover 的审查路径，不在当时的读者表里。判定写成了两份内联表达式，第二份只出现在回退分支中。这正是 AGENTS.md「修类不修例」第 2 条所说的重复判定漂移。

## 三、机制落地与敏感性证据

| 机制 | 位置 | 敏感性实验（v4.14.0 的 `migration.ts` 上运行） |
|---|---|---|
| 唯一判定 `sourceSchemaContainsRecord`，`readManifestRecords` 与 `getDestructiveScopeRecordName` 共用 | `src/runtime/migration.ts` | — |
| 确定性矩阵：新宿主 {entity / n:n relation} × {无 / 有 `initializeFrom`} × {PGLite / SQLite}，经 dispatch 断言每个作用域从 1 开始分配，并断言无关存量行保留 | `tests/runtime/scopedSequence.spec.ts` | 修复前 3 格红（entity × PGLite、entity × SQLite、relation × PGLite）；`initializeFrom` 格修复前即为绿，作为保护格保留（播种在 schema 应用之后运行） |
| 真实 PostgreSQL 格：diff、migrate、应用（`setup(false)` 后 dispatch）分属三个 `MonoSystem` | `tests/runtime/postgresqlScopedSequence.spec.ts` | 修复前红（`relation "PgScopedNewHostMessage" does not exist`），修复后绿 |
| 维度登记 | `tests/runtime/WritingComputationTests.md`「迁移前存量行读取 × 记录在源 schema 中的存在性」行 | — |

## 四、仍然存在的缺口

迁移生成 fuzz 的生成域仍不含 ScopedSequence。把它加入 `addEntity` / `addProperty` 变异会改变随机数调用顺序，现有种子池（基础池 1–499）需要整体重新验证，因此不在本次修复中进行，作为单独的后续任务处理。在此之前，新宿主这一格只由上述确定性用例覆盖。
