# 复盘：迁移失败后锁不释放，重试永远报 "Migration is already running"

- 日期：2026-10-13（初版）；2026-12-04 移植到 v4.14.1（main `e10a3c8`）并重新测量
- 关联：PR #56（首次在 fuzz 中观测到，记为「另行跟踪」）、PR #58（同一缺陷换了种子出现）、PR #68（迁移 fuzz 的 ScopedSequence 轴再次暴露该缺陷，并加入可执行登记）
- 证据纪律：每条归因附源码锚点或红-绿实验；新增的 PGLite 用例在两个修复前的 src 上全部为红：origin/main `102d569`（v4.12.0，初版）与 `e10a3c8`（v4.14.1，移植时）。真实 PostgreSQL 格在移植时只在修复后的 src 上运行过。

## 〇、结论

| 编号 | 现象 | 机制 |
|---|---|---|
| L-1 | 一次 `migrate()` 失败后，之后每次重试都报 `Migration is already running: <id>`，只能手工 `forceReleaseMigrationLock()` | `beginMigration` 先取锁（`INSERT` 锁行），再写运行记录（`INSERT` 运行日志）。后者失败时 `beginMigration` 抛错，`Controller.migrate` 还没拿到 `migrationRun`，`catch` 里 `if (migrationRun) finishMigration(...)` 不执行，锁留给一个不存在的运行 |
| L-2 | 迁移已提交（schema、数据、manifest 都已迁移），运行日志却记成 `failed` | 成功记账（`finishMigration('succeeded')`）在事务提交之后单独执行；它失败时被同一个 `catch` 当成迁移失败，再调用 `finishMigration('failed')` |
| L-3 | 迁移失败、记录失败的写入也失败时，调用方看到的是簿记错误，原始原因丢失；锁同时泄漏 | `catch` 里 `await finishMigration('failed')` 的异常直接替换了原始错误；`finishMigration` 先写状态再删锁，状态写入失败时删锁语句不执行 |

L-2、L-3 不在最初的报告里，是按「修类不修例」枚举锁的全部写入点和所有失败出口时发现的。

## 一、修复

- `MonoSystem.beginMigration`：写运行记录失败时，先释放刚取得的锁再抛出原始错误。
- 新增 `completeMigration`：在迁移事务内写成功状态并删除锁行，与 manifest 一起提交。提交之后不再有簿记写入，「已提交但未记成功」的中间态不再产生。
- `finishMigration`（事务外的记账）：状态写入失败时仍尝试释放锁；释放语句本身失败时，错误写明运行 id 和 `forceReleaseMigrationLock` 恢复路径，并以结束这次运行的失败作为 cause。
- `Controller.migrate`：
  - 迁移事务的 COMMIT 返回之后的失败不再记成 `failed`，而是报告「迁移已提交、只是记账失败」。只有 resume 一个 manifest 已提交的旧版本运行时才会走到这里。
  - 失败记账本身失败时，抛出的 `MigrationError` 的消息以原始错误开头，后面附加簿记失败，并在 `details.cause` 保留原始错误。

进程死亡（之后没有任何代码执行）仍然留下锁，这是文档化的契约，恢复方法依旧是 `forceReleaseMigrationLock()`。

仍然存在的一格：COMMIT 语句本身报错、但服务器实际已经提交（例如提交过程中连接断开）时，`Controller.migrate` 无法区分它与真正的回滚，会把这次已提交的运行记成 `failed`。数据库本身（schema、数据、manifest、锁）处于一致的已迁移状态，只有运行日志的状态与之不符。

已经因 v4.14.1 及更早版本泄漏而被锁住的数据库不会被本修复自动解锁：残留的锁行仍需确认没有迁移在运行后调用一次 `forceReleaseMigrationLock()`。

## 二、为什么测试体系没有抓到

- **观测到了，但只登记成文字。** PR #56 的验证记录写明种子 148 / 150 在 kill-resume 后报 "Migration is already running"，并标为「另行跟踪」，但没有可执行的 pin（违反 r35 规则 b：已知问题必须带编码了假设机制的失败断言）。PR #58 之后，新增的目录读取改变了调用计数，同一缺陷改由种子 178 / 116 暴露，旧种子反而转绿。仅凭文字登记，无法分辨「修好了」和「换了种子」。
- **随机故障位置对窄窗口是概率覆盖。** kill-resume fuzz 在第 `5 + int(rng, 40)` 或 `5 + int(rng, 60)` 次调用处注入一次故障。泄漏窗口只有一个调用（一次迁移约 140 次调用中的第 22 次），nightly 的 60 个种子未必落进去。
- **L-2、L-3 需要「成功提交后才失败」或「两次失败」，单一随机故障的 fuzz 结构上碰不到。** L-2 在 fuzz 中不可观测：fuzz 只检查数据与能否收敛，不检查运行日志的状态。
- **修复写成后没有合入，缺陷又存活了近两个月。** 本文初版与修复于 2026-10-13 提交在独立分支上，未进入主线（未留下原因记录），v4.12.0 至 v4.14.1 的发布都带着该缺陷。PR #68 为迁移 fuzz 加入 ScopedSequence 轴后，基础池 1–499 中的 kill-resume 种子 178、230、368 失败于同一窗口，这一次以可执行登记（`migrationGenerativeFuzz.spec.ts` 中一条编码机理的 `test.fails`）钉住，随后按本文移植修复。教训与第一条相同：只要缺陷没有可执行的失败断言，「已有修复」与「已登记」都不能防止它在主线上存活。

## 三、机制落地

| 机制 | 位置 | 修复前的结果（`102d569`） |
|---|---|---|
| 按调用位置穷举：对一次迁移的每个数据库调用各注入一次故障，重试必须收敛（锁为空、最后一次运行 succeeded、数据为 v2），且失败调用的错误必须保留原始原因 | `tests/runtime/migrationBookkeepingFaults.spec.ts` 的 sweep；PR 默认池为簿记写入加每种语句形态的首次出现（144 次调用中的 49 次），nightly 设 `FUZZ_BOOKKEEPING_FULL=1` 覆盖全部调用 | 红：唯一的问题点正是 #22 `INSERT INTO "__interaqt_migration_log"`（锁仍被持有，重试报 already running） |
| 失败路径的确定性格：取锁后写日志失败、事务内成功记账失败、失败记账也失败、释放也失败、resume 已提交的旧运行 | 同文件 `migration bookkeeping failure paths`，PGLite 与真实 PostgreSQL（锁行在 SERIALIZABLE 迁移事务内删除，回滚时必须恢复）；文件已加入 `npm run test:postgres` | 5 格全红 |
| 维度登记 | `tests/runtime/WritingComputationTests.md`「迁移簿记的故障点 × 锁生命周期」 | — |
| fuzz 种子 | `migrationGenerativeFuzz` 178、230、368（基础池 1–499，ScopedSequence 轴加入后），`migrationDestructiveFuzz` 116 | 在 v4.14.1 的 src 上四个种子都报 already running；修复后通过 |
| 可执行登记转为回归 | `migrationGenerativeFuzz.spec.ts`「deterministic regressions: migration lock leak on a failed log insert」（原 `test.fails` 改为 `test`） | 在 v4.14.1 的 src 上为红 |

移植时的重新测量（v4.14.1）：一次迁移仍是 144 次数据库调用，PR 默认池选中其中 49 次；在 v4.14.1 的 src 上，扫描的唯一问题点仍是 #22 `INSERT INTO "__interaqt_migration_log"`，6 个 PGLite 用例全部为红。
