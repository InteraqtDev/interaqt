/**
 * 迁移 kill-resume 故障注入助手（从 migrationGenerativeFuzz 抽取的唯一实现）：
 * 包装 Database，在第 N 次 DB 调用处抛错模拟进程崩溃。arm() 后开始计数；
 * 触发一次后自动解除（恢复路径不再受扰）。
 */
import type { Database } from '@runtime';

export function createFaultInjectedDb(inner: Database, faultAtCall: number): Database & { arm: () => void } {
    let armed = false
    let calls = 0
    const interceptable = new Set(['scheme', 'query', 'insert', 'update', 'delete'])
    const wrapper = new Proxy(inner as object, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver)
            if (prop === 'arm') return () => { armed = true; calls = 0 }
            if (typeof value === 'function' && interceptable.has(String(prop))) {
                return (...args: unknown[]) => {
                    if (armed && ++calls >= faultAtCall) {
                        armed = false
                        throw new Error(`[fault-injection] simulated crash at db call #${calls} (${String(prop)})`)
                    }
                    return (value as (...a: unknown[]) => unknown).apply(target, args)
                }
            }
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        }
    })
    return wrapper as Database & { arm: () => void }
}

/**
 * Scripted variant for deterministic fault matrices: counts every intercepted call and
 * throws according to rules that name the failing call by position (`atCall`, counted
 * from `start()`) or by statement text (`sql`; each rule fires `times` times, default once).
 */
export type ScriptedFaultRule = { atCall?: number, sql?: RegExp, times?: number }

export function createScriptedFaultDb(inner: Database) {
    let started = false
    let calls = 0
    let rules: Array<ScriptedFaultRule & { remaining: number }> = []
    const failures: string[] = []
    let statements: string[] = []
    const interceptable = new Set(['scheme', 'query', 'insert', 'update', 'delete'])
    const control = {
        /** Starts counting from zero and replaces the rules. */
        start(nextRules: ScriptedFaultRule[] = []) {
            started = true
            calls = 0
            statements = []
            rules = nextRules.map(rule => ({ ...rule, remaining: rule.times ?? 1 }))
        },
        stop() { started = false; rules = [] },
        get calls() { return calls },
        /** Statement text of every counted call since start(), by position (index 0 is call #1). */
        get statements() { return [...statements] },
        /** Statements the rules made fail, in order. */
        get failures() { return [...failures] },
    }
    const wrapper = new Proxy(inner as object, {
        get(target, prop, receiver) {
            if (prop === 'faults') return control
            const value = Reflect.get(target, prop, receiver)
            if (typeof value === 'function' && interceptable.has(String(prop))) {
                return (...args: unknown[]) => {
                    if (started) {
                        calls++
                        const sql = typeof args[0] === 'string' ? args[0] : ''
                        statements.push(sql)
                        const rule = rules.find(item => item.remaining > 0 && (
                            (item.atCall !== undefined && item.atCall === calls) ||
                            (item.sql !== undefined && item.sql.test(sql))
                        ))
                        if (rule) {
                            rule.remaining--
                            failures.push(sql)
                            throw new Error(`[fault-injection] simulated failure at db call #${calls} (${String(prop)}): ${sql.trim().slice(0, 120)}`)
                        }
                    }
                    return (value as (...a: unknown[]) => unknown).apply(target, args)
                }
            }
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        }
    })
    return wrapper as Database & { faults: typeof control }
}
