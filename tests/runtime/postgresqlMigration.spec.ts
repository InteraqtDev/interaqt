import { describe, expect, test } from "vitest";
import {
  Action,
  Any,
  Average,
  Controller,
  ComputationResult,
  Custom,
  Dictionary,
  Entity,
  Every,
  Expression,
  Interaction,
  InteractionEventEntity,
  KlassByName,
  MatchExp,
  MonoSystem,
  NonNullConstraint,
  Payload,
  PayloadItem,
  Property,
  RealTime,
  Relation,
  StateMachine,
  StateNode,
  StateTransfer,
  Transform,
  UniqueConstraint,
  WeightedSummation,
  createMigrationManifest,
  hashMigrationDiff,
  readMigrationManifest,
} from "interaqt";
import { PostgreSQLDB } from "@drivers";
import {
  DEFAULT_MISMATCH_MESSAGE,
  captureError,
  controllerFor,
  install as installAcceptModel,
  migrateTo as migrateAcceptModel,
  recordingLogger,
  richController,
  setupLogs,
  stripDeclaredCompatibility,
} from "./helpers/setupAcceptanceFixtures.js";
import { migrateWithApproval } from "./helpers/migrationApproval.js";

const describeIfPostgres = process.env.INTERAQT_POSTGRES_DATABASE ? describe : describe.skip;
const dbOptions = {
  host: process.env.PGHOST,
  port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
};

async function approveGeneratedMigrationDiff(controller: Controller, options: {
  computationDecisions?: Record<string, "changed" | "unchanged" | "state-only" | "unrebuildable">;
  stateMappings?: Record<string, Record<string, string | null>>;
} = {}) {
  const diff = await controller.generateMigrationDiff({ includeDestructiveScope: true });
  return {
    ...diff,
    status: "approved" as const,
    decisions: [
      ...diff.decisions,
      ...diff.requiredDecisions.map(requirement => {
        if (requirement.kind === "computation") {
          return {
            kind: "computation" as const,
            id: requirement.id,
            dataContext: requirement.dataContext,
            decision: options.computationDecisions?.[requirement.id] || requirement.recommendedDecision,
            reason: "approved by PostgreSQL migration test",
          };
        }
        if (requirement.kind === "event-rebuild-handler") {
          return {
            kind: "event-rebuild-handler" as const,
            dataContext: requirement.dataContext,
            handlerRef: requirement.dataContext,
            reason: "approved by PostgreSQL migration test",
          };
        }
        if (requirement.kind === "async-completion-handler") {
          return {
            kind: "async-completion-handler" as const,
            dataContext: requirement.dataContext,
            handlerRef: requirement.dataContext,
            reason: "approved by PostgreSQL migration test",
          };
        }
        if (requirement.kind === "computation-takeover") {
          return {
            kind: "computation-takeover" as const,
            dataContext: requirement.dataContext,
            computationId: requirement.computationId,
            targetType: requirement.targetType,
            previousAuthority: requirement.previousAuthority,
            nextAuthority: requirement.nextAuthority,
            oldDataStrategy: requirement.oldDataStrategy,
            expectedExistingCount: requirement.expectedExistingCount,
            expectedHostCount: requirement.expectedHostCount,
            destructiveScopeRef: requirement.destructiveScopeRef,
            reason: "approved by PostgreSQL migration test",
          };
        }
        if (requirement.kind === "empty-fact-record-removal") {
          return {
            kind: "empty-fact-record-removal" as const,
            recordName: requirement.recordName,
            tableName: requirement.tableName,
            expectedCount: requirement.expectedCount,
            reason: "approved by PostgreSQL migration test",
          };
        }
        if (requirement.kind === "scoped-sequence-seed" || requirement.kind === "scoped-sequence-no-seed" || requirement.kind === "constraint-removal") {
          return {
            ...requirement,
            reason: "approved by PostgreSQL migration test",
          };
        }
        if (requirement.kind === "state-graph-mapping") {
          return {
            kind: "state-graph-mapping" as const,
            dataContext: requirement.dataContext,
            mapping: options.stateMappings?.[requirement.dataContext] || Object.fromEntries(
              requirement.removedStateNames.map((removed, index) => [
                removed,
                index < requirement.addedStateNames.length ? requirement.addedStateNames[index] : null,
              ]),
            ),
            reason: "approved by PostgreSQL migration test",
          };
        }
        return {
          kind: "destructive-scope" as const,
          dataContext: requirement.dataContext,
          recordName: requirement.recordName,
          ids: requirement.ids,
          reason: "approved by PostgreSQL migration test",
        };
      }),
    ],
  };
}

async function tableColumns(system: MonoSystem, tableName: string) {
  const dbHandle = (system as unknown as { db: PostgreSQLDB }).db;
  const columns = await dbHandle.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [tableName],
  );
  return columns.map(column => column.column_name);
}

async function tableExists(system: MonoSystem, tableName: string) {
  const dbHandle = (system as unknown as { db: PostgreSQLDB }).db;
  const rows = await dbHandle.query<{ exists: number }>(
    `SELECT 1 AS "exists" FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1`,
    [tableName],
  );
  return rows.length > 0;
}

describeIfPostgres("PostgreSQL migration integration", () => {
  test("runs compute migration against real PostgreSQL and persists manifest", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_compute`;
    const ProductV1 = new Entity({
      name: "PgMigrationProduct",
      properties: [
        new Property({ name: "price", type: "number" }, { uuid: "pg-migration-product-price" }),
      ],
    }, { uuid: "pg-migration-product" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    const controllerV1 = new Controller({ system: systemV1, entities: [ProductV1], relations: [] });
    await controllerV1.setup(true);
    const product = await systemV1.storage.create("PgMigrationProduct", { price: 21 });
    await systemV1.destroy();

    const doublePrice = new Custom({
      name: "PgMigrationDoublePrice",
      dataDeps: { current: { type: "property", attributeQuery: ["price"] } },
      compute: async (deps: any) => deps.current.price * 2,
    }, { uuid: "pg-migration-double-price-computation" });
    const ProductV2 = new Entity({
      name: "PgMigrationProduct",
      properties: [
        new Property({ name: "price", type: "number" }, { uuid: "pg-migration-product-price" }),
        new Property({ name: "doublePrice", type: "number", computation: doublePrice }, { uuid: "pg-migration-product-double-price" }),
      ],
    }, { uuid: "pg-migration-product" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({ system: systemV2, entities: [ProductV2], relations: [] });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);
    const plan = await controllerV2.migrate({ approvedDiff });

    expect(plan.changedComputations.map(item => item.dataContext)).toEqual(["property:PgMigrationProduct.doublePrice"]);
    const migrated = await systemV2.storage.findOne("PgMigrationProduct", MatchExp.atom({ key: "id", value: ["=", product.id] }), undefined, ["*"]);
    expect(migrated.doublePrice).toBe(42);
    const manifest = await readMigrationManifest(controllerV2);
    expect(manifest?.modelHash).toBe(createMigrationManifest(controllerV2).modelHash);
    await systemV2.destroy();
  });

  test("runs a PostgreSQL computation safety matrix in one approved migration", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_matrix`;
    const ProductV1 = new Entity({
      name: "PgMatrixProduct",
      properties: [
        new Property({ name: "price", type: "number" }, { uuid: "pg-matrix-product-price" }),
        new Property({ name: "weight", type: "number" }, { uuid: "pg-matrix-product-weight" }),
        new Property({ name: "status", type: "string" }, { uuid: "pg-matrix-product-status" }),
      ],
    }, { uuid: "pg-matrix-product" });
    const UserV1 = new Entity({
      name: "PgMatrixUser",
      properties: [new Property({ name: "name", type: "string" }, { uuid: "pg-matrix-user-name" })],
    }, { uuid: "pg-matrix-user" });
    const OwnsProductV1 = new Relation({
      source: UserV1,
      sourceProperty: "products",
      target: ProductV1,
      targetProperty: "owner",
      name: "PgMatrixOwnsProduct",
      type: "1:n",
    }, { uuid: "pg-matrix-owns-product" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    await new Controller({ system: systemV1, entities: [ProductV1, UserV1], relations: [OwnsProductV1] }).setup(true);
    const user = await systemV1.storage.create("PgMatrixUser", { name: "Alice" });
    const product1 = await systemV1.storage.create("PgMatrixProduct", { price: 10, weight: 1, status: "open" });
    const product2 = await systemV1.storage.create("PgMatrixProduct", { price: 20, weight: 2, status: "closed" });
    await systemV1.storage.addRelationByNameById("PgMatrixOwnsProduct", user.id, product1.id);
    await systemV1.storage.addRelationByNameById("PgMatrixOwnsProduct", user.id, product2.id);
    await systemV1.destroy();

    const ProductV2 = new Entity({
      name: "PgMatrixProduct",
      properties: [
        new Property({ name: "price", type: "number" }, { uuid: "pg-matrix-product-price" }),
        new Property({ name: "weight", type: "number" }, { uuid: "pg-matrix-product-weight" }),
        new Property({ name: "status", type: "string" }, { uuid: "pg-matrix-product-status" }),
        new Property({
          name: "doublePrice",
          type: "number",
          computation: new Custom({
            name: "PgMatrixDoublePrice",
            dataDeps: { current: { type: "property", attributeQuery: ["price"] } },
            // CAUTION 数据必须取自声明的 dataDeps：链式重建/增量路径传入的 record 只是
            //  dirty-record 骨架（可能只有 id），record.price 在这些路径下是 undefined。
            compute: async (deps: any) => deps.current.price * 2,
          }, { uuid: "pg-matrix-double-price-computation" }),
        }, { uuid: "pg-matrix-product-double-price" }),
        new Property({
          name: "clock",
          type: "number",
          computation: new RealTime({
            attributeQuery: ["price"],
            callback: async (now: Expression) => now.subtract(now).add(3),
            nextRecomputeTime: () => 1000,
          }, { uuid: "pg-matrix-realtime-property-computation" }),
        }, { uuid: "pg-matrix-product-clock" }),
        new Property({
          name: "lifecycle",
          type: "string",
          computation: new StateMachine({
            states: [
              new StateNode({ name: "new" }, { uuid: "pg-matrix-state-new" }),
              new StateNode({ name: "seen" }, { uuid: "pg-matrix-state-seen" }),
            ],
            transfers: [
              new StateTransfer({
                trigger: { recordName: "PgMatrixProduct", type: "update" },
                current: new StateNode({ name: "new" }, { uuid: "pg-matrix-state-new" }),
                next: new StateNode({ name: "seen" }, { uuid: "pg-matrix-state-seen" }),
                computeTarget: (event: any) => ({ id: event.record.id }),
              }, { uuid: "pg-matrix-state-transfer" }),
            ],
            initialState: new StateNode({ name: "new" }, { uuid: "pg-matrix-state-new" }),
          }, { uuid: "pg-matrix-state-machine-computation" }),
        }, { uuid: "pg-matrix-product-lifecycle" }),
      ],
    }, { uuid: "pg-matrix-product" });
    const UserV2 = new Entity({
      name: "PgMatrixUser",
      properties: [
        new Property({ name: "name", type: "string" }, { uuid: "pg-matrix-user-name" }),
        new Property({
          name: "avgPrice",
          type: "number",
          computation: new Average({ property: "products", attributeQuery: ["price"] }, { uuid: "pg-matrix-user-average-computation" }),
        }, { uuid: "pg-matrix-user-avg-price" }),
        new Property({
          name: "weightedPrice",
          type: "number",
          computation: new WeightedSummation({
            property: "products",
            attributeQuery: ["price", "weight"],
            callback: (product: any) => ({ value: product.price, weight: product.weight }),
          }, { uuid: "pg-matrix-user-weighted-computation" }),
        }, { uuid: "pg-matrix-user-weighted-price" }),
        new Property({
          name: "hasOpen",
          type: "boolean",
          computation: new Any({
            property: "products",
            attributeQuery: ["status"],
            callback: (product: any) => product.status === "open",
          }, { uuid: "pg-matrix-user-any-computation" }),
        }, { uuid: "pg-matrix-user-has-open" }),
        new Property({
          name: "allPriced",
          type: "boolean",
          computation: new Every({
            property: "products",
            attributeQuery: ["price"],
            callback: (product: any) => product.price > 0,
            notEmpty: true,
          }, { uuid: "pg-matrix-user-every-computation" }),
        }, { uuid: "pg-matrix-user-all-priced" }),
      ],
    }, { uuid: "pg-matrix-user" });
    const OwnsProductV2 = new Relation({
      source: UserV2,
      sourceProperty: "products",
      target: ProductV2,
      targetProperty: "owner",
      name: "PgMatrixOwnsProduct",
      type: "1:n",
    }, { uuid: "pg-matrix-owns-product" });
    const transform = new Transform({
      record: ProductV2,
      attributeQuery: ["id", "price", "status"],
      callback: (product: any) => product.status === "open" ? { price: product.price } : null,
    }, { uuid: "pg-matrix-transform-computation" });
    const OpenProductSnapshot = new Entity({
      name: "PgMatrixOpenProductSnapshot",
      properties: [new Property({ name: "price", type: "number" }, { uuid: "pg-matrix-open-snapshot-price" })],
      computation: transform,
    }, { uuid: "pg-matrix-open-snapshot" });
    const totalCount = new Dictionary({
      name: "pgMatrixProductCount",
      type: "number",
      collection: false,
      computation: new Custom({
        name: "PgMatrixAsyncCount",
        compute: async () => ComputationResult.async({ value: 2 }),
        asyncReturn: async () => 0,
      }, { uuid: "pg-matrix-async-count-computation" }),
    }, { uuid: "pg-matrix-product-count-dict" });
    const clockDict = new Dictionary({
      name: "pgMatrixClock",
      type: "number",
      collection: false,
      computation: new RealTime({
        callback: async (now: Expression) => now.subtract(now).add(5),
        nextRecomputeTime: () => 1000,
      }, { uuid: "pg-matrix-realtime-global-computation" }),
    }, { uuid: "pg-matrix-clock-dict" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({
      system: systemV2,
      entities: [ProductV2, UserV2, OpenProductSnapshot],
      relations: [OwnsProductV2],
      dict: [totalCount, clockDict],
    });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);
    const plan = await controllerV2.migrate({
      approvedDiff,
      handlers: {
        asyncCompletion: {
          "global:pgMatrixProductCount": async ({ args }: any) => args.value,
        },
        eventRebuild: {
          "property:PgMatrixProduct.lifecycle": async () => "migrated",
        },
      },
    });

    expect(plan.blockingChanges).toHaveLength(0);
    expect(plan.rebuildPlan.map(item => item.dataContext)).toEqual(expect.arrayContaining([
      "property:PgMatrixProduct.doublePrice",
      "property:PgMatrixProduct.clock",
      "property:PgMatrixProduct.lifecycle",
      "property:PgMatrixUser.avgPrice",
      "property:PgMatrixUser.weightedPrice",
      "property:PgMatrixUser.hasOpen",
      "property:PgMatrixUser.allPriced",
      "entity:PgMatrixOpenProductSnapshot",
      "global:pgMatrixProductCount",
      "global:pgMatrixClock",
    ]));
    const migratedProduct = await systemV2.storage.findOne("PgMatrixProduct", MatchExp.atom({ key: "id", value: ["=", product1.id] }), undefined, ["*"]);
    expect(migratedProduct.doublePrice).toBe(20);
    expect(migratedProduct.clock).toBe(3);
    expect(migratedProduct.lifecycle).toBe("migrated");
    const migratedUser = await systemV2.storage.findOne("PgMatrixUser", MatchExp.atom({ key: "id", value: ["=", user.id] }), undefined, ["*"]);
    expect(migratedUser.avgPrice).toBe(15);
    expect(migratedUser.weightedPrice).toBe(50);
    expect(migratedUser.hasOpen).toBe(true);
    expect(migratedUser.allPriced).toBe(true);
    expect(await systemV2.storage.dict.get("pgMatrixProductCount")).toBe(2);
    expect(await systemV2.storage.dict.get("pgMatrixClock")).toBe(5);
    const snapshots = await systemV2.storage.find("PgMatrixOpenProductSnapshot", undefined, undefined, ["price"]);
    expect(snapshots.map(item => item.price)).toEqual([10]);
    await systemV2.destroy();
  });

  test("keeps PostgreSQL dry-run read-only while reporting schema and safety gates", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_dryrun_matrix`;
    const probe = new Custom({
      name: "PgDryRunCode",
      dataDeps: { current: { type: "property", attributeQuery: ["name"] } },
      compute: async (_deps: any, record: any) => record.name.toUpperCase(),
    }, { uuid: "pg-dryrun-code-computation" });
    const ProbeV1 = new Entity({
      name: "PgDryRunProbe",
      properties: [
        new Property({ name: "name", type: "string" }, { uuid: "pg-dryrun-name" }),
        new Property({ name: "code", type: "string", computation: probe }, { uuid: "pg-dryrun-code" }),
      ],
    }, { uuid: "pg-dryrun-probe" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    await new Controller({ system: systemV1, entities: [ProbeV1], relations: [] }).setup(true);
    await systemV1.storage.create("PgDryRunProbe", { name: "a" });
    await systemV1.destroy();

    const ProbeV2 = new Entity({
      name: "PgDryRunProbe",
      properties: [
        new Property({ name: "name", type: "string" }, { uuid: "pg-dryrun-name" }),
        new Property({ name: "tag", type: "string" }, { uuid: "pg-dryrun-tag" }),
      ],
    }, { uuid: "pg-dryrun-probe" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({ system: systemV2, entities: [ProbeV2], relations: [] });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);
    const plan = await controllerV2.migrate({ approvedDiff, dryRun: true });

    expect(plan.schemaPlan?.preRecomputeDDL.some(operation => operation.kind === "add-column")).toBe(true);
    expect(plan.blockingChanges.join("\n")).toMatch(/PgDryRunProbe\.code/);
    expect(plan.blockingChanges.join("\n")).toMatch(/computed attribute physical cleanup is not supported/);
    const columns = await tableColumns(systemV2, "PgDryRunProbe");
    expect(columns).not.toContain(plan.schemaPlan!.preRecomputeDDL.find(operation => operation.logicalPath === "PgDryRunProbe.tag")?.columnName);
    await systemV2.destroy();
  });

  test("reports PostgreSQL event, async, output ownership, and fact deletion safety gates", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_safety_gates`;
    const SourceV1 = new Entity({
      name: "PgSafetySource",
      properties: [new Property({ name: "name", type: "string" }, { uuid: "pg-safety-source-name" })],
    }, { uuid: "pg-safety-source" });
    const Throwaway = new Entity({
      name: "PgSafetyThrowaway",
      properties: [new Property({ name: "name", type: "string" }, { uuid: "pg-safety-throwaway-name" })],
    }, { uuid: "pg-safety-throwaway" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    await new Controller({ system: systemV1, entities: [SourceV1, Throwaway], relations: [] }).setup(true);
    await systemV1.storage.create("PgSafetySource", { name: "A" });
    await systemV1.storage.create("PgSafetyThrowaway", { name: "must block" });
    await systemV1.destroy();

    const SourceV2 = new Entity({
      name: "PgSafetySource",
      properties: [
        new Property({ name: "name", type: "string" }, { uuid: "pg-safety-source-name" }),
        new Property({
          name: "status",
          type: "string",
          computation: new StateMachine({
            states: [
              new StateNode({ name: "open" }, { uuid: "pg-safety-open" }),
              new StateNode({ name: "closed" }, { uuid: "pg-safety-closed" }),
            ],
            transfers: [
              new StateTransfer({
                trigger: { recordName: "PgSafetySource", type: "update" },
                current: new StateNode({ name: "open" }, { uuid: "pg-safety-open" }),
                next: new StateNode({ name: "closed" }, { uuid: "pg-safety-closed" }),
                computeTarget: (event: any) => ({ id: event.record.id }),
              }, { uuid: "pg-safety-transfer" }),
            ],
            initialState: new StateNode({ name: "open" }, { uuid: "pg-safety-open" }),
          }, { uuid: "pg-safety-state-machine" }),
        }, { uuid: "pg-safety-status" }),
        new Property({
          name: "asyncValue",
          type: "number",
          computation: new Custom({
            name: "PgSafetyAsync",
            compute: async () => ComputationResult.async({ value: 1 }),
            asyncReturn: async () => 0,
          }, { uuid: "pg-safety-async-computation" }),
        }, { uuid: "pg-safety-async-value" }),
      ],
    }, { uuid: "pg-safety-source" });
    const customEntity = new Custom({
      name: "PgSafetyCustomEntity",
      compute: async () => [{ label: "unsafe" }],
    }, { uuid: "pg-safety-custom-entity-computation" });
    const UnsafeOutput = new Entity({
      name: "PgSafetyUnsafeOutput",
      properties: [new Property({ name: "label", type: "string" }, { uuid: "pg-safety-unsafe-label" })],
      computation: customEntity,
    }, { uuid: "pg-safety-unsafe-output" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({ system: systemV2, entities: [SourceV2, UnsafeOutput], relations: [] });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);

    await expect(controllerV2.migrate({ approvedDiff, dryRun: true })).rejects.toThrow(/Missing migration (event rebuild|async completion) handler/);
    const plan = await controllerV2.migrate({
      approvedDiff,
      dryRun: true,
      handlers: {
        eventRebuild: {
          "property:PgSafetySource.status": async () => "open",
        },
        asyncCompletion: {
          "property:PgSafetySource.asyncValue": async ({ args }: any) => args.value,
        },
      },
    });
    const blocking = plan.blockingChanges.join("\n");
    expect(blocking).toMatch(/unsupported-destructive-schema-change: PgSafetyThrowaway/);
    expect(blocking).toMatch(/entity:PgSafetyUnsafeOutput/);
    expect(blocking).toMatch(/data-based Transform with sourceRecordId and transformIndex/);
    await systemV2.destroy();
  });

  test("drops approved empty fact tables on PostgreSQL", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_empty_fact_cleanup`;
    const ProductV1 = new Entity({
      name: "PgEmptyFactProduct",
      properties: [new Property({ name: "name", type: "string" }, { uuid: "pg-empty-fact-product-name" })],
    }, { uuid: "pg-empty-fact-product" });
    const RetiredV1 = new Entity({
      name: "PgEmptyFactRetired",
      properties: [new Property({ name: "note", type: "string" }, { uuid: "pg-empty-fact-retired-note" })],
    }, { uuid: "pg-empty-fact-retired" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    await new Controller({ system: systemV1, entities: [ProductV1, RetiredV1], relations: [] }).setup(true);
    expect(await tableExists(systemV1, "PgEmptyFactRetired")).toBe(true);
    await systemV1.destroy();

    const ProductV2 = new Entity({
      name: "PgEmptyFactProduct",
      properties: [new Property({ name: "name", type: "string" }, { uuid: "pg-empty-fact-product-name" })],
    }, { uuid: "pg-empty-fact-product" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({ system: systemV2, entities: [ProductV2], relations: [] });
    const diff = await controllerV2.generateMigrationDiff();
    expect(diff.requiredDecisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "empty-fact-record-removal", recordName: "PgEmptyFactRetired", expectedCount: 0 }),
    ]));
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);
    const plan = await controllerV2.migrate({ approvedDiff });

    expect(plan.schemaPlan?.postRecomputeDDL).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "drop-empty-fact-table", logicalPath: "PgEmptyFactRetired" }),
    ]));
    expect(await tableExists(systemV2, "PgEmptyFactRetired")).toBe(false);
    await systemV2.destroy();
  });

  test("creates PostgreSQL post-recompute constraints after a combined backfill", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_constraints_matrix`;
    const AccountV1 = new Entity({
      name: "PgConstraintMatrixAccount",
      properties: [
        new Property({ name: "email", type: "string" }, { uuid: "pg-constraint-matrix-email" }),
      ],
    }, { uuid: "pg-constraint-matrix-account" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    await new Controller({ system: systemV1, entities: [AccountV1], relations: [] }).setup(true);
    await systemV1.storage.create("PgConstraintMatrixAccount", { email: "a@example.com" });
    await systemV1.destroy();

    const normalizedEmail = new Custom({
      name: "PgConstraintMatrixNormalizedEmail",
      dataDeps: { current: { type: "property", attributeQuery: ["email"] } },
      compute: async (_deps: any, record: any) => record.email.toLowerCase(),
    }, { uuid: "pg-constraint-matrix-normalized-computation" });
    const AccountV2 = new Entity({
      name: "PgConstraintMatrixAccount",
      properties: [
        new Property({ name: "email", type: "string" }, { uuid: "pg-constraint-matrix-email" }),
        new Property({ name: "normalizedEmail", type: "string", computation: normalizedEmail }, { uuid: "pg-constraint-matrix-normalized" }),
      ],
      constraints: [
        new NonNullConstraint({ name: "normalized_email_required", property: "normalizedEmail" }, { uuid: "pg-constraint-matrix-normalized-not-null" }),
        new UniqueConstraint({ name: "normalized_email_unique", properties: ["normalizedEmail"] }, { uuid: "pg-constraint-matrix-normalized-unique" }),
      ],
    }, { uuid: "pg-constraint-matrix-account" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({ system: systemV2, entities: [AccountV2], relations: [] });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);
    const plan = await controllerV2.migrate({ approvedDiff });

    // 只断言本实体的两条用户约束：schema 级 verificationDDL 还包含系统表约束
    // （如 r31 起 _Dictionary_ key 的唯一守恒律），精确总数断言会随系统约束演化而脆化。
    expect(plan.schemaPlan?.verificationDDL.filter(operation => operation.logicalPath?.startsWith("PgConstraintMatrixAccount"))).toHaveLength(2);
    expect(plan.schemaPlan?.postRecomputeDDL.length).toBeGreaterThanOrEqual(2);
    const migrated = await systemV2.storage.findOne("PgConstraintMatrixAccount", undefined, undefined, ["*"]);
    expect(migrated.normalizedEmail).toBe("a@example.com");
    await expect(systemV2.storage.create("PgConstraintMatrixAccount", { email: "b@example.com", normalizedEmail: null })).rejects.toThrow();
    await expect(systemV2.storage.create("PgConstraintMatrixAccount", { email: "c@example.com", normalizedEmail: "a@example.com" })).rejects.toThrow();
    await systemV2.destroy();
  });

  test("resumes PostgreSQL schema migration using operation log", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_resume`;
    const ProductV1 = new Entity({
      name: "PgMigrationResumeProduct",
      properties: [
        new Property({ name: "name", type: "string" }, { uuid: "pg-migration-resume-name" }),
      ],
    }, { uuid: "pg-migration-resume-product" });
    const systemV1 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV1.conceptClass = KlassByName;
    await new Controller({ system: systemV1, entities: [ProductV1], relations: [] }).setup(true);
    await systemV1.destroy();

    const ProductV2 = new Entity({
      name: "PgMigrationResumeProduct",
      properties: [
        new Property({ name: "name", type: "string" }, { uuid: "pg-migration-resume-name" }),
        new Property({ name: "tag", type: "string" }, { uuid: "pg-migration-resume-tag" }),
        new Property({ name: "category", type: "string" }, { uuid: "pg-migration-resume-category" }),
      ],
    }, { uuid: "pg-migration-resume-product" });
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({ system: systemV2, entities: [ProductV2], relations: [] });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2);
    const dryRunPlan = await controllerV2.migrate({ approvedDiff, dryRun: true });
    const firstOperation = dryRunPlan.schemaPlan!.preRecomputeDDL[0];
    await (systemV2 as any).db.scheme(firstOperation.sql!);

    const states = controllerV2.scheduler.createStates();
    const schemaPlan = await (systemV2 as any).prepareMigrationSchema(controllerV2.entities, controllerV2.relations, states);
    const modelHash = createMigrationManifest(controllerV2, schemaPlan.schema).modelHash;
    const approvedDiffHash = hashMigrationDiff(approvedDiff);
    const migrationId = "pg-operation-resume-migration";
    const operationKey = `schema:0:${firstOperation.kind}:${firstOperation.tableName || ""}:${firstOperation.columnName || ""}:${firstOperation.logicalPath || ""}:${firstOperation.sql || firstOperation.description}`;
    await (systemV2 as any).db.scheme(`INSERT INTO "__interaqt_migration_log" ("id", "modelHash", "approvedDiffHash", "phase", "status", "createdAt", "updatedAt") VALUES ('${migrationId}', '${modelHash}', '${approvedDiffHash}', 'pending', 'failed', 'now', 'now')`);
    await (systemV2 as any).db.scheme(`INSERT INTO "__interaqt_migration_operation_log" ("migrationId", "operationKey", "status") VALUES ('${migrationId}', '${operationKey.replace(/'/g, "''")}', 'succeeded')`);

    await controllerV2.migrate({ approvedDiff });

    const dbHandle = (systemV2 as unknown as { db: PostgreSQLDB }).db;
    const columns = await dbHandle.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
      ["PgMigrationResumeProduct"],
    );
    const columnNames = columns.map(column => column.column_name);
    expect(columnNames).toContain(dryRunPlan.schemaPlan!.preRecomputeDDL[0].columnName);
    expect(columnNames).toContain(dryRunPlan.schemaPlan!.preRecomputeDDL[1].columnName);
    await systemV2.destroy();
  });
});

// M-05（migration-state-machine-state-remap）：真实 PostgreSQL 上的状态映射对照。
// property 级 StateMachine `pending → approved → archived`，转移由 Approve/Archive 交互触发；
// 非初始改名（approved → accepted，机制 B 形态：rebuildState=false，映射由批准决策触发）与
// 初始改名（pending → queued，机制 A 形态：rebuildState && rebuildOutput 双真）各迁移一次，
// 迁移后执行依赖该状态的 Interaction，断言输出值与持久化 currentState 双面。
describeIfPostgres("PostgreSQL state graph mapping migration", () => {
  // 迁移后读取持久化 currentState 的唯一可信途径是 bound state 列本身（输出值可能被
  // event rebuild handler 改写）；列名由 Scheduler.getBoundStateName 固定派生。
  const STATUS_COLUMN = "_PgStateMapTicket_status_bound_currentState";
  // event rebuild handler 的合约是 ({ controller, dataContext, record })，record 的
  // bound-state 列在输出重建前已被映射施加改写为新名（设计 §3.3 顺序）。
  const statusFromMappedState = async ({ record }: any) => record[STATUS_COLUMN] ?? record.status;

  function buildStateMapModel(stateNames: string[], initialStateName: string) {
    const node = (name: string) => new StateNode({ name }, { uuid: `pg-state-map-node-${name}` });
    const machine = new StateMachine({
      states: stateNames.map(name => node(name)),
      transfers: [
        new StateTransfer({
          trigger: { recordName: InteractionEventEntity.name, type: "create", record: { interactionName: "PgStateMapApproveTicket" } },
          current: node(stateNames[0]),
          next: node(stateNames[1]),
          computeTarget: (event: any) => ({ id: event.record.payload.ticketId }),
        }, { uuid: "pg-state-map-transfer-approve" }),
        new StateTransfer({
          trigger: { recordName: InteractionEventEntity.name, type: "create", record: { interactionName: "PgStateMapArchiveTicket" } },
          current: node(stateNames[1]),
          next: node(stateNames[2]),
          computeTarget: (event: any) => ({ id: event.record.payload.ticketId }),
        }, { uuid: "pg-state-map-transfer-archive" }),
      ],
      initialState: node(initialStateName),
    }, { uuid: "pg-state-map-state-machine" });
    const Ticket = new Entity({
      name: "PgStateMapTicket",
      properties: [
        new Property({ name: "title", type: "string" }, { uuid: "pg-state-map-ticket-title" }),
        new Property({ name: "status", type: "string", computation: machine }, { uuid: "pg-state-map-ticket-status" }),
      ],
    }, { uuid: "pg-state-map-ticket" });
    return { Ticket };
  }

  // Interaction 必须用静态工厂 Interaction.create：只有它注入 _Interaction_ event entity，
  // new 出的实例不会注册进 storage schema，StateMachine 的 trigger 监听会因未知名被拒绝。
  function buildStateMapInteractions() {
    const ticketPayload = () => Payload.create({
      items: [PayloadItem.create({ name: "ticketId", type: "string", required: true })],
    });
    return {
      approve: Interaction.create({ name: "PgStateMapApproveTicket", action: Action.create({ name: "PgStateMapApproveTicket" }), payload: ticketPayload() }),
      archive: Interaction.create({ name: "PgStateMapArchiveTicket", action: Action.create({ name: "PgStateMapArchiveTicket" }), payload: ticketPayload() }),
    };
  }

  async function setupStateMapV1(database: string) {
    const { Ticket } = buildStateMapModel(["pending", "approved", "archived"], "pending");
    const interactions = buildStateMapInteractions();
    const system = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    system.conceptClass = KlassByName;
    const controller = new Controller({
      system,
      entities: [Ticket],
      relations: [],
      eventSources: [interactions.approve, interactions.archive],
    });
    await controller.setup(true);
    return { system, controller, interactions };
  }

  async function readStateMapTicket(system: MonoSystem, ticketId: unknown) {
    return system.storage.findOne("PgStateMapTicket", MatchExp.atom({ key: "id", value: ["=", ticketId] }), undefined, ["*", STATUS_COLUMN]);
  }

  test("non-initial state rename maps persisted currentState on PostgreSQL and the next interaction works", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_state_map_b`;
    const { system, controller, interactions } = await setupStateMapV1(database);
    const user = { id: "pg-state-map-user" };
    const pendingTicket = await system.storage.create("PgStateMapTicket", { title: "stays-pending" });
    const approvedTicket = await system.storage.create("PgStateMapTicket", { title: "was-approved" });
    await controller.dispatch(interactions.approve, { user, payload: { ticketId: String(approvedTicket.id) } });
    expect((await readStateMapTicket(system, approvedTicket.id))[STATUS_COLUMN]).toBe("approved");
    await system.destroy();

    // V2：approved -> accepted（非初始改名）。rebuildState=false——若映射只挂在 rebuildState
    // 分支上，本场景会静默丢失（机制 B）。
    const { Ticket: TicketV2 } = buildStateMapModel(["pending", "accepted", "archived"], "pending");
    const interactionsV2 = buildStateMapInteractions();
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({
      system: systemV2,
      entities: [TicketV2],
      relations: [],
      eventSources: [interactionsV2.approve, interactionsV2.archive],
    });
    const diff = await controllerV2.generateMigrationDiff();
    expect(diff.requiredDecisions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: "state-graph-mapping",
        dataContext: "property:PgStateMapTicket.status",
        removedStateNames: ["approved"],
        addedStateNames: ["accepted"],
      }),
    ]));
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2, {
      stateMappings: { "property:PgStateMapTicket.status": { approved: "accepted" } },
    });
    await controllerV2.migrate({
      approvedDiff,
      handlers: { eventRebuild: { "property:PgStateMapTicket.status": statusFromMappedState } },
    });

    // 迁移后：输出值与持久化 currentState 都在新图名下；未转移记录不受影响。
    const migratedApproved = await readStateMapTicket(systemV2, approvedTicket.id);
    expect(migratedApproved[STATUS_COLUMN]).toBe("accepted");
    expect(migratedApproved.status).toBe("accepted");
    const migratedPending = await readStateMapTicket(systemV2, pendingTicket.id);
    expect(migratedPending[STATUS_COLUMN]).toBe("pending");

    // 迁移后的下一次交互必须有效：accepted --archive--> archived。
    const dispatchResult = await controllerV2.dispatch(interactionsV2.archive, { user, payload: { ticketId: String(approvedTicket.id) } });
    expect(dispatchResult.error).toBeUndefined();
    const afterArchive = await readStateMapTicket(systemV2, approvedTicket.id);
    expect(afterArchive[STATUS_COLUMN]).toBe("archived");
    expect(afterArchive.status).toBe("archived");
    await systemV2.destroy();
  });

  test("initial state rename maps persisted currentState on PostgreSQL and the next interaction works", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_state_map_a`;
    const { system, controller, interactions } = await setupStateMapV1(database);
    const user = { id: "pg-state-map-user" };
    const pendingTicket = await system.storage.create("PgStateMapTicket", { title: "stays-pending" });
    const approvedTicket = await system.storage.create("PgStateMapTicket", { title: "was-approved" });
    await controller.dispatch(interactions.approve, { user, payload: { ticketId: String(approvedTicket.id) } });
    await system.destroy();

    // V2：pending -> queued（初始态改名）。stateSignature 变化使 rebuildState=rebuildOutput=true
    // 同时为真——机制 A 的双真组合此前会跳过状态重建。
    const { Ticket: TicketV2 } = buildStateMapModel(["queued", "approved", "archived"], "queued");
    const interactionsV2 = buildStateMapInteractions();
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({
      system: systemV2,
      entities: [TicketV2],
      relations: [],
      eventSources: [interactionsV2.approve, interactionsV2.archive],
    });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2, {
      stateMappings: { "property:PgStateMapTicket.status": { pending: "queued" } },
    });
    await controllerV2.migrate({
      approvedDiff,
      handlers: { eventRebuild: { "property:PgStateMapTicket.status": statusFromMappedState } },
    });

    // 未转移过的记录：currentState 从 pending 映射到 queued（不是无差别重置）。
    const migratedPending = await readStateMapTicket(systemV2, pendingTicket.id);
    expect(migratedPending[STATUS_COLUMN]).toBe("queued");
    expect(migratedPending.status).toBe("queued");
    // 已转移到 approved 的记录：名字在新图中仍合法，不受映射影响。
    const migratedApproved = await readStateMapTicket(systemV2, approvedTicket.id);
    expect(migratedApproved[STATUS_COLUMN]).toBe("approved");

    // 迁移后：queued --approve--> approved 必须生效（否则表现为 dispatch 成功但静默无效）。
    const dispatchResult = await controllerV2.dispatch(interactionsV2.approve, { user, payload: { ticketId: String(pendingTicket.id) } });
    expect(dispatchResult.error).toBeUndefined();
    const afterApprove = await readStateMapTicket(systemV2, pendingTicket.id);
    expect(afterApprove[STATUS_COLUMN]).toBe("approved");
    expect(afterApprove.status).toBe("approved");
    await systemV2.destroy();
  });

  // 审计轮 7 补强（验证缺口直接闭合，M-05）：映射施加与合法性扫描都写在真实连接的
  // 迁移重算事务里；PGLite 上的 N2/N6 回滚断言不能作为真实 PG 事务语义的完成证明
  // （AGENTS.md：驱动差异须以真实驱动复验）。本场景与 PGLite N2 同形：改名 + 正确映射
  // + 另一条记录被腐蚀为图外名 ghost——不变量必须在事务内发现 ghost 并整体回滚，
  // 已施加的映射写（approved→accepted）不得残留。
  test("invariant failure on PostgreSQL rolls back the applied state mapping in-transaction", async () => {
    const database = `${process.env.INTERAQT_POSTGRES_DATABASE!}_state_map_c`;
    const { system, controller, interactions } = await setupStateMapV1(database);
    const user = { id: "pg-state-map-user" };
    const approvedTicket = await system.storage.create("PgStateMapTicket", { title: "was-approved" });
    const ghostTicket = await system.storage.create("PgStateMapTicket", { title: "corrupted" });
    await controller.dispatch(interactions.approve, { user, payload: { ticketId: String(approvedTicket.id) } });
    // 探针 F 同法：直接把一条记录的持久化 currentState 写成图外名（迁移路径外的腐蚀）。
    await system.storage.atomic.replace({ recordName: "PgStateMapTicket", id: ghostTicket.id as string, field: STATUS_COLUMN }, "ghost");
    expect((await readStateMapTicket(system, ghostTicket.id))[STATUS_COLUMN]).toBe("ghost");
    await system.destroy();

    const { Ticket: TicketV2 } = buildStateMapModel(["pending", "accepted", "archived"], "pending");
    const interactionsV2 = buildStateMapInteractions();
    const systemV2 = new MonoSystem(new PostgreSQLDB(database, dbOptions));
    systemV2.conceptClass = KlassByName;
    const controllerV2 = new Controller({
      system: systemV2,
      entities: [TicketV2],
      relations: [],
      eventSources: [interactionsV2.approve, interactionsV2.archive],
    });
    const approvedDiff = await approveGeneratedMigrationDiff(controllerV2, {
      stateMappings: { "property:PgStateMapTicket.status": { approved: "accepted" } },
    });

    let migrationError: unknown;
    try {
      await controllerV2.migrate({
        approvedDiff,
        handlers: { eventRebuild: { "property:PgStateMapTicket.status": statusFromMappedState } },
      });
    } catch (error) {
      migrationError = error;
    }
    // 不用 expect().rejects：迁移意外成功的红灯形态下 vitest 会序列化整个 MigrationPlan，
    // diff 输出足以 OOM（实现轮 5 实测同型问题，见 migrationStateMachineStateGraph N2 注释）。
    expect(migrationError).toBeInstanceOf(Error);
    expect(String(migrationError)).toMatch(/property:PgStateMapTicket\.status[\s\S]*ghost[\s\S]*pending, accepted, archived/);

    // 真实 PG 事务回滚：approved 记录的映射写与 ghost 记录都保持迁移前事实；非法名
    // 既没被静默放过，也没被 rebuildStateDefaults 洗白成合法初始名。
    const rolledBackApproved = await readStateMapTicket(systemV2, approvedTicket.id);
    expect(rolledBackApproved[STATUS_COLUMN]).toBe("approved");
    const rolledBackGhost = await readStateMapTicket(systemV2, ghostTicket.id);
    expect(rolledBackGhost[STATUS_COLUMN]).toBe("ghost");
    await systemV2.destroy();
  });
});

// N-1 model acceptance (one2x-ai/mesh#2826) on real PostgreSQL: the catalog type reader uses
// pg_catalog type names and resolves declared types with to_regtype, and the
// schema plan reads the live catalog over a pooled connection — PGLite does not cover the
// PostgreSQL driver's 'INT GENERATED ALWAYS AS IDENTITY' row id or its 'INT' logical id.
describeIfPostgres("PostgreSQL setup acceptModelHashes", () => {
  const openDatabase = (suffix: string) => new PostgreSQLDB(`${process.env.INTERAQT_POSTGRES_DATABASE!}_${suffix}`, dbOptions);

  test("expand-only (added column): N-1 code starts with the accepted hash and reads existing rows", async () => {
    const db = openDatabase("accept_expand");
    const { controller: v1, hash: hashA } = await installAcceptModel(db);
    await v1.system.storage.create("AcceptProduct", { name: "before", price: 1 });
    const { controller: v2, hash: hashB } = await migrateAcceptModel(db, { sku: true });
    await v2.system.storage.create("AcceptProduct", { name: "after", price: 2, sku: "S-2" });
    // Exercise the explicit path: drop the declaration the migration recorded (4.12.x shape).
    await stripDeclaredCompatibility(v2);

    const { logger, infos } = recordingLogger();
    const rollback = controllerFor(db, {}, logger);
    await rollback.setup({ install: false, acceptModelHashes: [hashB] });
    const rows = await rollback.system.storage.find("AcceptProduct", undefined, undefined, ["*"]);
    expect(rows.map(row => [row.name, row.price]).sort()).toEqual([["after", 2], ["before", 1]]);
    expect(setupLogs(infos)).toEqual([expect.objectContaining({ manifestMode: "accepted", declaredModelHash: hashA, acceptedModelHash: hashB })]);

    const error = await captureError(controllerFor(db).setup(false));
    expect(error.message).toBe(DEFAULT_MISMATCH_MESSAGE);
    await db.close();
  });

  test("no false positive: every column shape of a richer model passes the catalog check after an expand-only migration", async () => {
    const db = openDatabase("accept_rich");
    const { controller: v1, publish } = richController(db, false);
    await v1.setup(true);
    const hashA = (await readMigrationManifest(v1))!.modelHash;
    const author = await v1.system.storage.create("RichUser", {
      name: "ann", age: 30, active: true, joinedAt: Date.now(), profile: { city: "x" }, meta: { a: [1] }, tags: ["t1"], avatar: { url: "u" },
    });
    const post = await v1.system.storage.create("RichPost", { title: "p1", author: { id: author.id } });
    await v1.dispatch(publish, { user: { id: "rich-user" }, payload: { postId: String(post.id) } });
    const { controller: v2 } = richController(db, true);
    await migrateWithApproval(v2);
    const hashB = (await readMigrationManifest(v2))!.modelHash;
    expect((await readMigrationManifest(v2))!.compatibleFrom).toEqual([hashA]);

    // Declared by the migration: the previous release starts with setup(false).
    await richController(db, false).controller.setup(false);

    await stripDeclaredCompatibility(v2);
    const { controller: rollback } = richController(db, false);
    await rollback.setup({ install: false, acceptModelHashes: [hashB] });
    const users = await rollback.system.storage.find("RichUser", undefined, undefined, ["name", "postCount", ["posts", { attributeQuery: ["title", "status"] }]]);
    expect(users.map(user => [user.name, Number(user.postCount), user.posts.map((item: any) => item.status)])).toEqual([["ann", 1, ["published"]]]);
    await db.close();
  });

  test("a missing column or an incompatible column type refuses startup and names the column", async () => {
    const db = openDatabase("accept_negative");
    const { hash: hashA } = await installAcceptModel(db);
    const missing = await captureError(controllerFor(db, { sku: true }).setup({ install: false, acceptModelHashes: [hashA] }));
    expect(missing.name).toBe("SchemaSupersetError");
    expect(missing.details?.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "missing-column", logicalPath: "AcceptProduct.sku" }),
      expect.objectContaining({ kind: "model-difference", logicalPath: "AcceptProduct.sku" }),
    ]));
    const missingTable = await captureError(controllerFor(db, { category: true }).setup({ install: false, acceptModelHashes: [hashA] }));
    expect(missingTable.details?.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "missing-table", recordNames: ["AcceptCategory"] }),
    ]));
    const retyped = await captureError(controllerFor(db, { priceType: "string" }).setup({ install: false, acceptModelHashes: [hashA] }));
    expect(retyped.details?.violations).toEqual(expect.arrayContaining([expect.objectContaining({
      kind: "incompatible-column-type", logicalPath: "AcceptProduct.price", expectedType: "text", actualType: "float8",
    })]));
    await db.close();
  });

  test("unique and NonNull constraints the newer model added are incompatible and named", async () => {
    const db = openDatabase("accept_constraints");
    await installAcceptModel(db);
    const { hash: hashB } = await migrateAcceptModel(db, { sku: true, skuUnique: true, skuRequired: true });
    const error = await captureError(controllerFor(db).setup({ install: false, acceptModelHashes: [hashB] }));
    expect(error.name).toBe("SchemaSupersetError");
    expect(error.details?.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "constraint-mismatch", status: "extra", constraintKind: "unique", tableName: "AcceptProduct" }),
      expect.objectContaining({ kind: "constraint-mismatch", status: "extra", constraintKind: "non-null", tableName: "AcceptProduct" }),
    ]));
    expect(error.details?.violations).toHaveLength(2);
    const attachError = await captureError(controllerFor(db).setup({ install: false, acceptModelHashes: [hashB], requireSchemaSuperset: false }));
    expect(attachError.message).toContain("admitted through acceptModelHashes");
    await db.close();
  });
});

// Compatibility declared by the migration (one2x-ai/mesh#2826) on real PostgreSQL.
describeIfPostgres("PostgreSQL migration-declared compatibility", () => {
  const openDatabase = (suffix: string) => new PostgreSQLDB(`${process.env.INTERAQT_POSTGRES_DATABASE!}_${suffix}`, dbOptions);

  test("expand-only migration declares compatibleFrom; N-1 starts with setup(false) and reads", async () => {
    const db = openDatabase("declared_expand");
    const { controller: v1, hash: hashA } = await installAcceptModel(db);
    await v1.system.storage.create("AcceptProduct", { name: "before", price: 1 });
    const { controller: v2, hash: hashB } = await migrateAcceptModel(db, { sku: true });
    expect((await readMigrationManifest(v2))!.compatibleFrom).toEqual([hashA]);
    const { logger, infos } = recordingLogger();
    const rollback = controllerFor(db, {}, logger);
    await rollback.setup(false);
    expect((await rollback.system.storage.find("AcceptProduct", undefined, undefined, ["*"])).map(row => row.name)).toEqual(["before"]);
    expect(setupLogs(infos)).toEqual([expect.objectContaining({ manifestMode: "declared-compatible", declaredModelHash: hashA, acceptedModelHash: hashB })]);
    await db.close();
  });

  test("a role allowed to read only the manifest table passes the superset check; its missing privilege surfaces as a permission error", async () => {
    const db = openDatabase("declared_restricted");
    await installAcceptModel(db);
    await migrateAcceptModel(db, { sku: true });
    const role = "interaqt_restricted_reader";
    await db.scheme(`DROP ROLE IF EXISTS ${role}`);
    await db.scheme(`CREATE ROLE ${role} LOGIN PASSWORD 'restricted'`);
    await db.scheme(`GRANT SELECT ON "__interaqt_migration_manifest" TO ${role}`);
    // open() first connects to the default database; without an explicit one pg would pick the role's name.
    const restrictedOptions = { ...dbOptions, user: role, password: "restricted", database: "postgres" };
    const restricted = new PostgreSQLDB(`${process.env.INTERAQT_POSTGRES_DATABASE!}_declared_restricted`, restrictedOptions);
    try {
      // The role sees only the manifest table through information_schema, yet the product table is there:
      // what exists must not depend on what the connecting role may touch.
      const previousRelease = controllerFor(restricted);
      const error = await captureError(previousRelease.setup(false));
      expect(error.name).not.toBe("SchemaSupersetError");
      // The attach goes on past the superset check; the missing privilege surfaces as PostgreSQL's own permission error.
      expect(error.message).toMatch(/permission denied/);
    } finally {
      await restricted.close();
      await db.scheme(`DROP OWNED BY ${role}`);
      await db.scheme(`DROP ROLE ${role}`);
      await db.close();
    }
  });

  test("a migration adding constraints declares nothing; N-1 is refused with the reason; a legacy manifest keeps the 4.12.0 text", async () => {
    const db = openDatabase("declared_constraint");
    await installAcceptModel(db);
    const { controller: v2 } = await migrateAcceptModel(db, { sku: true, skuUnique: true, skuRequired: true });
    const manifest = (await readMigrationManifest(v2))!;
    expect(manifest.compatibleFrom).toEqual([]);
    expect(manifest.compatibility?.reasons).toEqual(expect.arrayContaining([
      expect.stringMatching(/^constraint added on existing table "AcceptProduct": unique/),
      expect.stringMatching(/^constraint added on existing table "AcceptProduct": non-null/),
    ]));
    const error = await captureError(controllerFor(db).setup(false));
    expect(error.message).toContain("was classified incompatible: constraint added on existing table");

    await stripDeclaredCompatibility(v2);
    const legacy = await captureError(controllerFor(db).setup(false));
    expect(legacy.message).toBe(DEFAULT_MISMATCH_MESSAGE);
    await db.close();
  });
});
