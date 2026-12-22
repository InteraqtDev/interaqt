import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from './System.js';

/**
 * 合并写入的属性初始值先求值、后写入（见 Scheduler.buildPropertyInitialValueListener）。求值代码可能访问
 * 数据库（例如 StateMachine 初始状态的 computeValue 经 this.system.storage 查询），它必须看到在它之前求出的
 * 初始值。所以求值期间第一次访问数据库之前，先把尚未写入的初始值写进去。
 *
 * 拦在 Database 而不是 Storage 的各个方法上：全部读写最终都经过这五个方法，不会漏掉某个入口。
 */
const pendingWrites = new AsyncLocalStorage<(() => Promise<void> | undefined) | undefined>()

const DATABASE_ACCESS_METHODS = ['query', 'insert', 'update', 'delete', 'scheme'] as const
const guardedDatabases = new WeakSet<Database>()

export function guardDatabaseAccess(db: Database) {
    if (guardedDatabases.has(db)) return
    guardedDatabases.add(db)
    const methods = db as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    for (const name of DATABASE_ACCESS_METHODS) {
        const original = methods[name]
        methods[name] = function (this: unknown, ...args: unknown[]) {
            // 没有待写初始值时直接转发，不增加异步步骤。
            const writing = pendingWrites.getStore()?.()
            return writing ? writing.then(() => original.apply(db, args)) : original.apply(db, args)
        }
    }
}

/** 执行 evaluate；它第一次访问数据库之前先完成 writePending。 */
export async function evaluateWithPendingWrites<T>(evaluate: () => T | Promise<T>, writePending: () => Promise<void>): Promise<T> {
    let evaluating = true
    let writing: Promise<void> | undefined
    const beforeAccess = () => {
        // 求值结束后仍在运行的游离异步代码不再触发写入。
        if (!evaluating) return undefined
        return writing ??= withoutPendingWrites(writePending)
    }
    try {
        return await pendingWrites.run(beforeAccess, async () => evaluate())
    } finally {
        evaluating = false
        // 写入失败时抛出写入错误本身，求值代码里的 try/catch 不能吞掉它。
        await writing
    }
}

/** 执行一段不依赖待写初始值的数据库访问（例如只访问计数表的序号分配），不触发提前写入。 */
export function withoutPendingWrites<T>(access: () => T): T {
    return pendingWrites.run(undefined, access)
}
