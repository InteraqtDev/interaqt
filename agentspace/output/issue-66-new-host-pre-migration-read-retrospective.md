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

## 四、生成域补齐（后续任务）

迁移生成 fuzz 新增 ScopedSequence 轴（`tests/runtime/migrationGenerativeFuzz.spec.ts`）。它与约束轴一样使用独立 rng 子流，不消耗主决策流，既有种子的 schema、数据操作和变异决策保持不变。宿主由本轴独占（数据操作决策器不认识它），所以「宿主是否为空、存量值是否齐全」由本轴决定，期望结果可以从声明独立推出：

- 格：宿主 {本次迁移新建 entity / 新建 n:n relation / v1 已存在（可带 `seq` 事实属性与存量行）} × initializeFrom 有无，偶数种子叠加 kill-resume；
- 预言机 7a：diff 对该 dataContext 的要求集合等于由声明推出的集合（必要且充分，审批助手「批准一切」不能掩蔽多要求）；7b：已存在、有行、无 initializeFrom 必须拒绝，且拒绝前后数据不变；7c：存量行保真；7d：迁移后每次写入的分配值等于独立模型（每个 scope 从 initialValue 或 initializeFrom 的存量最大值起，按 step 递增）。

敏感性证据：把 `readManifestRecords` 退回 v4.14.0 的形态（去掉 `sourceSchemaContainsRecord` 判定）后，默认种子池 1–6 中的种子 3、5、6 失败（`relation "MgS<n>SqH" does not exist`）；让 `seedScopedSequenceInitializers` 跳过播种后，种子 1、2 在预言机 7d 失败（含一个 kill-resume 种子）。在新轴下，夜间配置（种子 1–60、`FUZZ_MIG_OPS=14`）全部通过；基础池 1–499（默认 `FUZZ_MIG_OPS=12`）中 496 个种子通过，3 个 kill-resume 种子（178、230、368）失败。

这 3 个失败是迁移锁泄漏这一已有缺陷，与新轴无关：`beginMigration` 先取得迁移锁，再写 `__interaqt_migration_log` 的 pending 行；注入的故障恰好落在这次写入上时，`beginMigration` 抛错，`migrationRun` 仍为 undefined，`Controller.migrate` 的 catch 不调用 `finishMigration`（唯一的释放路径），锁留在一个没有日志行的 migrationId 上，恢复时的 `migrate` 报 "Migration is already running"。三个种子的故障点都已确认在 `MonoSystem.ts` 的这次写入上。种子 178、230 在 main 的原始 fuzz 文件上同样失败；368 是新轴使 DB 调用数后移后新落到这次写入上的种子。该缺陷以可执行登记钉住：`migrationGenerativeFuzz.spec.ts` 的 "known-broken pins from migration-fuzz findings" 组（一条前置条件 `test`，一条编码机理的 `test.fails`）；临时加入「写日志失败时释放锁」后，`test.fails` 一条转为通过，三个种子也通过。

该缺陷已在随后的 `fix(migration)` 变更中修复（复盘见 `migration-lock-leak-retrospective.md`）：`beginMigration` 在写日志失败时释放刚取得的锁，成功记账与释放移入 manifest 所在的迁移事务。登记组改为确定性回归（`test.fails` 改为 `test`），种子 178、230、368 在修复后通过。

仍未进生成域的格：SQLite 与真实 PostgreSQL 驱动（迁移 fuzz 只跑 PGLite）、relation 宿主 × initializeFrom、ScopedSequence 的 `match` 过滤。
