/**
 * Destructive scope of the migration diff under reviewed computation decisions.
 *
 * `generateMigrationDiff({ includeDestructiveScope: true })` runs before any decision exists, so it
 * estimates the scope as if every changed computation rebuilt its output. A computation the
 * reviewer then decides `unchanged` starts no rebuild in migrate(), so nothing downstream of it is
 * rebuilt on its account, yet the diff kept demanding a `destructive-scope` decision for the
 * `_isDeleted_` of a record two hops away. `generateMigrationDiff({ includeDestructiveScope: true, decisions })`
 * estimates the scope under the given decisions with the selection migrate() executes, and keeps
 * the conservative assumption for a changed computation without a decision.
 *
 * Model: a Transform mirrors `Source` rows into `Derived`; a dictionary collects the `Derived`
 * labels; a `Host` row is hard-deleted when the dictionary lacks its name. v2 only replaces the
 * Transform callback. The dictionary and the hard deletion keep their signatures, but each has a
 * callback, so the diff still lists them for review (recommended `unchanged`).
 *
 * Matrix (registered in tests/runtime/WritingComputationTests.md):
 *  - v2 callback: same output, different text (rewritten) / drops the source "b" (shrink);
 *  - decisions passed to the diff: none / empty list / only the computations downstream of the
 *    Transform (the changed Transform undecided) / every listed computation decided, with the
 *    Transform `unchanged` / `changed` / `state-only`, and the downstream `_isDeleted_` at its
 *    recommendation or overridden to `changed`;
 *  - oracles: the diff scope equals the dry-run `deletionScope` for the same decisions (relative),
 *    and the scope ids and the rows left after migrate() equal the rows derived from the model by
 *    hand (absolute).
 */
import { describe, expect, test } from "vitest";
import { Controller, Custom, Dictionary, Entity, KlassByName, MonoSystem, Property, Transform } from "interaqt";
import type { MigrationDecision, MigrationDiffFile } from "interaqt";
import { PGLiteDB } from "@drivers";

type Row = Record<string, unknown>;
type ComputationReview = Extract<MigrationDecision, { kind: "computation" }>;
type ComputationDecision = ComputationReview["decision"];
type Scope = { dataContext: string; ids?: string[] };

const SOURCE = "DecScopeSource";
const DERIVED = "DecScopeDerived";
const HOST = "DecScopeHost";
const DERIVED_OUTPUT = `entity:${DERIVED}`;
const HOST_IS_DELETED = `property:${HOST}._isDeleted_`;

// CAUTION the callback text takes part in the computation signature, so each version must pick a
//  different literal; a closure variable would not change the signature.
const MIRROR_V1 = function (row: Row) { return { label: row.label }; };
const MIRROR_REWRITTEN = function (row: Row) { const label = row.label; return { label }; };
const MIRROR_SHRINK = function (row: Row) { return row.label === "b" ? null : { label: row.label }; };
type Callback = (row: Row) => Row | null;

function buildModel(callback: Callback) {
    const source = new Entity({ name: SOURCE, properties: [new Property({ name: "label", type: "string" }, { uuid: "dec-scope-source-label" })] }, { uuid: "dec-scope-source" });
    const derived = new Entity({
        name: DERIVED,
        properties: [new Property({ name: "label", type: "string" }, { uuid: "dec-scope-derived-label" })],
        computation: new Transform({ record: source, attributeQuery: ["label"], callback } as any, { uuid: "dec-scope-transform" }),
    } as any, { uuid: "dec-scope-derived" });
    const derivedLabels = new Dictionary({
        name: "decScopeDerivedLabels", type: "object", collection: false,
        computation: new Custom({
            name: "DecScopeDerivedLabels",
            dataDeps: { derived: { type: "records", source: derived, attributeQuery: ["label"] } },
            compute: async (deps: { derived: Row[] }) => ({ labels: deps.derived.map(item => String(item.label)).sort() }),
        }, { uuid: "dec-scope-labels-computation" }),
    } as any, { uuid: "dec-scope-labels" });
    const host = new Entity({
        name: HOST,
        properties: [
            new Property({ name: "name", type: "string" }, { uuid: "dec-scope-host-name" }),
            new Property({
                name: "_isDeleted_", type: "boolean",
                computation: new Custom({
                    name: "DecScopeHostOrphaned",
                    dataDeps: { derived: { type: "global", source: derivedLabels } },
                    compute: async (deps: { derived?: { labels?: string[] } }, record: Row) => !(deps.derived?.labels ?? []).includes(String(record.name)),
                }, { uuid: "dec-scope-host-orphaned" }),
            }, { uuid: "dec-scope-host-is-deleted" }),
        ],
    }, { uuid: "dec-scope-host" });
    return { entities: [source, derived, host], dict: [derivedLabels] };
}

function newSystem(db: PGLiteDB) {
    const system = new MonoSystem(db);
    system.conceptClass = KlassByName;
    return system;
}

async function idsByField(controller: Controller, record: string, field: string) {
    const rows = await controller.system.storage.find(record, undefined, undefined, ["id", field]) as Row[];
    return Object.fromEntries(rows.map(row => [String(row[field]), String(row.id)]));
}

async function values(controller: Controller, record: string, field: string) {
    return Object.keys(await idsByField(controller, record, field)).sort();
}

/**
 * v1 with sources and hosts "a" and "b", then the v2 controller over the same database and its
 * diff generated without decisions.
 */
async function prepare(callback: Callback) {
    const db = new PGLiteDB();
    const v1 = new Controller({ system: newSystem(db), ...buildModel(MIRROR_V1), relations: [], eventSources: [] });
    await v1.setup(true);
    for (const label of ["a", "b"]) await v1.system.storage.create(SOURCE, { label });
    for (const name of ["a", "b"]) await v1.system.storage.create(HOST, { name });
    const derivedIds = await idsByField(v1, DERIVED, "label");
    const hostIds = await idsByField(v1, HOST, "name");
    expect(Object.keys(derivedIds).sort()).toEqual(["a", "b"]);
    expect(Object.keys(hostIds).sort()).toEqual(["a", "b"]);
    const controller = new Controller({ system: newSystem(db), ...buildModel(callback), relations: [], eventSources: [] });
    const generated = await controller.generateMigrationDiff({ includeFunctionText: true, includeDestructiveScope: true });
    /** A decision for every listed computation: the recommendation unless overridden by data context. */
    const decide = (overrides: Record<string, ComputationDecision>): ComputationReview[] => generated.requiredDecisions.flatMap(requirement =>
        requirement.kind === "computation"
            ? [{ kind: "computation" as const, id: requirement.id, dataContext: requirement.dataContext, decision: overrides[requirement.dataContext] ?? requirement.recommendedDecision, reason: "reviewed by test" }]
            : []);
    return { db, v1, controller, generated, derivedIds, hostIds, decide };
}

/** The approved diff: the given computation decisions, plus the diff's destructive scopes when `approveScopes`. */
function approve(diff: MigrationDiffFile, decisions: MigrationDecision[], approveScopes: boolean): MigrationDiffFile {
    const scopeDecisions = diff.requiredDecisions.flatMap((requirement): MigrationDecision[] => {
        if (requirement.kind === "computation") return [];
        if (requirement.kind === "destructive-scope") {
            return approveScopes ? [{ kind: "destructive-scope", dataContext: requirement.dataContext, recordName: requirement.recordName, ids: requirement.ids, reason: "reviewed by test" }] : [];
        }
        throw new Error(`unexpected requirement in this model: ${requirement.kind}`);
    });
    return { ...diff, status: "approved", decisions: [...decisions, ...scopeDecisions] };
}

const scopeView = (scopes: Scope[]) => scopes
    .map(scope => ({ dataContext: scope.dataContext, ids: [...(scope.ids || [])].sort() }))
    .sort((left, right) => left.dataContext.localeCompare(right.dataContext));

type Ids = Record<string, string>;

describe("migration diff destructive scope under reviewed computation decisions", () => {
    test("without decisions the scope assumes the changed Transform rebuilds its output", async () => {
        const { db, generated } = await prepare(MIRROR_REWRITTEN);
        // The rebuild would delete nothing, but a hard deletion over stored rows is always listed.
        expect(scopeView(generated.safety.destructiveScopes)).toEqual([{ dataContext: HOST_IS_DELETED, ids: [] }]);
        expect(generated.requiredDecisions.filter(item => item.kind === "destructive-scope")).toHaveLength(1);
        await db.close();
    });

    test.each([
        { variant: "rewritten", callback: MIRROR_REWRITTEN },
        { variant: "shrink", callback: MIRROR_SHRINK },
    ])("$variant callback, Transform decided unchanged: no scope is required and the stored rows are kept", async ({ callback }) => {
        const { db, controller, decide } = await prepare(callback);
        const decisions = decide({ [DERIVED_OUTPUT]: "unchanged" });
        const diff = await controller.generateMigrationDiff({ includeFunctionText: true, includeDestructiveScope: true, decisions });
        expect(diff.safety.destructiveScopes).toEqual([]);
        expect(diff.requiredDecisions.filter(item => item.kind === "destructive-scope")).toEqual([]);
        const approvedDiff = approve(diff, decisions, false);
        expect((await controller.migrate({ approvedDiff, dryRun: true })).deletionScope).toEqual([]);
        await controller.migrate({ approvedDiff });
        // `unchanged` keeps the stored output, even where the new callback would drop a row.
        expect(await values(controller, DERIVED, "label")).toEqual(["a", "b"]);
        expect(await values(controller, HOST, "name")).toEqual(["a", "b"]);
        await db.close();
    });

    test.each<{ variant: string; callback: Callback; overrides: Record<string, ComputationDecision>; scope: (derived: Ids, hosts: Ids) => Scope[]; hostsLeft: string[] }>([
        {
            variant: "rewritten, Transform changed", callback: MIRROR_REWRITTEN, overrides: { [DERIVED_OUTPUT]: "changed" },
            scope: () => [{ dataContext: HOST_IS_DELETED, ids: [] }], hostsLeft: ["a", "b"],
        },
        {
            variant: "shrink, Transform changed", callback: MIRROR_SHRINK, overrides: { [DERIVED_OUTPUT]: "changed" },
            scope: (derived, hosts) => [{ dataContext: DERIVED_OUTPUT, ids: [derived.b] }, { dataContext: HOST_IS_DELETED, ids: [hosts.b] }],
            hostsLeft: ["a"],
        },
        {
            variant: "shrink, Transform state-only", callback: MIRROR_SHRINK, overrides: { [DERIVED_OUTPUT]: "state-only" },
            scope: () => [], hostsLeft: ["a", "b"],
        },
        {
            // The hard deletion keeps its signature; rebuilding it is the reviewer's choice, and the
            // scope must follow that choice even though the Transform is not rebuilt.
            variant: "rewritten, Transform unchanged, _isDeleted_ changed", callback: MIRROR_REWRITTEN,
            overrides: { [DERIVED_OUTPUT]: "unchanged", [HOST_IS_DELETED]: "changed" },
            scope: () => [{ dataContext: HOST_IS_DELETED, ids: [] }], hostsLeft: ["a", "b"],
        },
    ])("$variant: the diff scope is the scope migrate() checks", async ({ callback, overrides, scope, hostsLeft }) => {
        const { db, controller, derivedIds, hostIds, decide } = await prepare(callback);
        const decisions = decide(overrides);
        const diff = await controller.generateMigrationDiff({ includeFunctionText: true, includeDestructiveScope: true, decisions });
        // Absolute: only "b" loses its mirrored row, and with it the host of the same name.
        expect(scopeView(diff.safety.destructiveScopes)).toEqual(scopeView(scope(derivedIds, hostIds)));
        const approvedDiff = approve(diff, decisions, true);
        const dryRun = await controller.migrate({ approvedDiff, dryRun: true });
        expect(scopeView(dryRun.deletionScope)).toEqual(scopeView(diff.safety.destructiveScopes));
        await controller.migrate({ approvedDiff });
        expect(await values(controller, HOST, "name")).toEqual(hostsLeft);
        await db.close();
    });

    test("a real deletion under changed is still required and refused without approval", async () => {
        const { db, v1, controller, hostIds, decide } = await prepare(MIRROR_SHRINK);
        const decisions = decide({ [DERIVED_OUTPUT]: "changed" });
        const diff = await controller.generateMigrationDiff({ includeFunctionText: true, includeDestructiveScope: true, decisions });
        expect(diff.requiredDecisions.filter(item => item.kind === "destructive-scope" && item.dataContext === HOST_IS_DELETED)).toEqual([
            expect.objectContaining({ recordName: HOST, ids: [hostIds.b] }),
        ]);
        await expect(controller.migrate({ approvedDiff: approve(diff, decisions, false) })).rejects.toThrow(/Destructive migration scope mismatch/);
        expect(await values(v1, HOST, "name")).toEqual(["a", "b"]);
        await db.close();
    });

    test.each<{ label: string; pick: (decide: (overrides: Record<string, ComputationDecision>) => ComputationReview[]) => MigrationDecision[] | undefined }>([
        { label: "absent", pick: () => undefined },
        { label: "an empty list", pick: () => [] },
        // Only the dictionary and the hard deletion are decided (their recommendation, `unchanged`).
        { label: "given only downstream of the Transform", pick: decide => decide({}).filter(decision => decision.dataContext !== DERIVED_OUTPUT) },
    ])("decisions $label: the undecided changed Transform keeps the conservative assumption", async ({ pick }) => {
        const { db, controller, generated, derivedIds, hostIds, decide } = await prepare(MIRROR_SHRINK);
        const diff = await controller.generateMigrationDiff({ includeFunctionText: true, includeDestructiveScope: true, decisions: pick(decide) });
        expect(scopeView(diff.safety.destructiveScopes)).toEqual(scopeView([
            { dataContext: DERIVED_OUTPUT, ids: [derivedIds.b] },
            { dataContext: HOST_IS_DELETED, ids: [hostIds.b] },
        ]));
        expect(scopeView(diff.safety.destructiveScopes)).toEqual(scopeView(generated.safety.destructiveScopes));
        await db.close();
    });
});
