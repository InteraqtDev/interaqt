# 编写 Computation 测试用例指南

本文档提供了如何为自定义 Computation（如 WeightedSummation、Every、Any 等）编写有效测试用例的指南和最佳实践。

## 测试结构概述

编写 Computation 的测试通常遵循以下结构：

1. **设置测试环境** - 定义实体、关系和计算属性
2. **初始化系统** - 配置 Controller 和 MonoSystem
3. **创建测试数据** - 添加记录到系统中
4. **触发变更** - 创建、更新或删除记录
5. **验证结果** - 确认计算产生了预期结果

## 详细步骤

### 1. 设置测试环境

首先，需要定义实体、关系和属性。根据测试场景，创建必要的 Entity 和 Relation 对象：

```typescript
// 创建实体
const userEntity = Entity.create({
  name: 'User',
  properties: [
    Property.create({
      name: 'name',
      type: 'string',
      defaultValue: () => 'user1'
    })
  ]
});

const productEntity = Entity.create({
  name: 'Product',
  properties: [
    Property.create({name: 'price', type: 'number'}),
    Property.create({name: 'quantity', type: 'number'})
  ]
});
```

### 2. 定义计算逻辑

根据要测试的 Computation 类型，定义相应的计算属性。这可以是全局计算（Dictionary）或实体属性：

```typescript
// 全局计算示例（加权求和）
const dictionary = [
  Dictionary.create({
    name: 'totalValue',
    type: 'number',
    collection: false,
    computation: WeightedSummation.create({
      record: productEntity,
      attributeQuery: ['price', 'quantity'],
      callback: (product: any) => {
        return {
          weight: product.quantity || 0,
          value: product.price || 0
        };
      }
    })
  })
];

// 实体属性计算示例
userEntity.properties.push(
  Property.create({
    name: 'everyRequestHandled',
    type: 'boolean',
    computation: Every.create({
      record: requestRelation,
      attributeQuery: ['handled'],
      notEmpty: true,
      callback: (request: any) => {
        return !!request.handled
      },
    })
  })
);
```

### 3. 初始化系统

创建并配置系统和控制器：

```typescript
const system = new MonoSystem();
system.conceptClass = KlassByName;

// 对于全局计算
const controller = new Controller(system, entities, [], [], [], dictionary, []);

// 对于包含关系的实体属性计算
const controller = new Controller(system, entities, relations, [], [], [], []);

await controller.setup(true);
```

### 4. 添加测试数据

创建需要的记录，建立它们之间的关联：

```typescript
// 创建记录
const user = await system.storage.create('User', {name: 'user1'});
const product = await system.storage.create('Product', {price: 10, quantity: 2, buyer: user});

// 查询记录
const user1 = await system.storage.findOne('User', BoolExp.atom({key: 'id', value: ['=', user.id]}), undefined, ['*']);
```

### 5. 测试计算结果

验证初始计算结果是否符合预期：

```typescript
// 验证全局计算结果
const initialTotalValue = await system.storage.get('state', 'totalValue');
expect(initialTotalValue).toBe(0);

// 验证实体属性计算结果
expect(user1.totalPurchaseValue).toBe(20); // 10 * 2
```

### 6. 触发变更并验证增量计算

通过更新、创建或删除数据来触发增量计算，然后验证结果：

```typescript
// 更新数据
await system.storage.update('Product', BoolExp.atom({key: 'id', value: ['=', product.id]}), {quantity: 5});

// 重新获取数据并验证计算结果
const user2 = await system.storage.findOne('User', BoolExp.atom({key: 'id', value: ['=', user.id]}), undefined, ['*']);
expect(user2.totalPurchaseValue).toBe(50); // 10 * 5
```

## 测试场景示例

### 1. 全局加权求和测试

测试场景：
- 创建产品记录并验证总价值
- 更新产品数量并验证总价值更新
- 删除产品并验证总价值减少

```typescript
test('should calculate global weighted summation correctly', async () => {
  // 设置环境...
  
  // 初始值为 0
  const initialValue = await system.storage.get('state', 'totalValue');
  expect(initialValue).toBe(0);
  
  // 创建产品，添加值
  const product1 = await system.storage.create('Product', {price: 10, quantity: 2});
  const product2 = await system.storage.create('Product', {price: 20, quantity: 3});
  
  // 验证计算：(10*2) + (20*3) = 80
  const value1 = await system.storage.get('state', 'totalValue');
  expect(value1).toBe(80);
  
  // 更新产品数量
  await system.storage.update('Product', BoolExp.atom({key: 'id', value: ['=', product1.id]}), {quantity: 5});
  
  // 验证更新后计算：(10*5) + (20*3) = 110
  const value2 = await system.storage.get('state', 'totalValue');
  expect(value2).toBe(110);
});
```

### 2. 实体属性计算测试

测试场景：
- 通过关系连接的记录的属性计算
- 更新关联对象属性，验证计算结果变化
- 删除关联，验证计算结果变化

```typescript
test('should be true when every request of a user is handled', async () => {
  // 设置环境...
  
  // 创建用户和请求
  const user = await system.storage.create('User', {});
  const request1 = await system.storage.create('Request', {handled: false, owner: user});
  const request2 = await system.storage.create('Request', {handled: false, owner: user});
  
  // 验证初始状态（没有全部处理）
  const user1 = await system.storage.findOne('User', BoolExp.atom({key: 'id', value: ['=', user.id]}), undefined, ['*']);
  expect(user1.everyRequestHandled).toBeFalsy();
  
  // 处理第一个请求
  await system.storage.update('Request', BoolExp.atom({key: 'id', value: ['=', request1.id]}), {handled: true});
  
  // 验证中间状态（仍有未处理的请求）
  const user2 = await system.storage.findOne('User', BoolExp.atom({key: 'id', value: ['=', user.id]}), undefined, ['*']);
  expect(user2.everyRequestHandled).toBeFalsy();
  
  // 处理第二个请求
  await system.storage.update('Request', BoolExp.atom({key: 'id', value: ['=', request2.id]}), {handled: true});
  
  // 验证最终状态（所有请求已处理）
  const user3 = await system.storage.findOne('User', BoolExp.atom({key: 'id', value: ['=', user.id]}), undefined, ['*']);
  expect(user3.everyRequestHandled).toBeTruthy();
});
```

### 3. 边界条件测试

测试各种边界条件和特殊情况：

```typescript
test('should handle zero values correctly', async () => {
  // 设置环境...
  
  // 测试零值
  await system.storage.create('Product', {price: 0, quantity: 5});
  const value1 = await system.storage.get('state', 'totalValue');
  expect(value1).toBe(0); // 0*5 = 0
  
  // 测试零系数
  await system.storage.create('Product', {price: 20, quantity: 0});
  const value2 = await system.storage.get('state', 'totalValue');
  expect(value2).toBe(0); // 0*5 + 20*0 = 0
});

test('should handle negative values correctly', async () => {
  // 设置环境...
  
  // 测试正负值
  await system.storage.create('Account', {amount: 100, factor: 1});  // 正资产
  await system.storage.create('Account', {amount: 50, factor: -1});  // 负债务
  
  // 验证计算：(100*1) + (50*-1) = 50
  const netBalance = await system.storage.get('state', 'netBalance');
  expect(netBalance).toBe(50);
});
```

## 最佳实践

1. **测试隔离** - 每个测试用例应当独立，不依赖其他测试的结果

2. **全面覆盖** - 测试各种操作类型（创建、读取、更新、删除）

3. **边界条件** - 包含零值、负值、极端值等边界条件测试

4. **关系测试** - 对于属性计算，确保测试通过关系连接的数据变化

5. **状态验证** - 测试初始状态、中间状态和最终状态

6. **递增复杂度** - 从简单场景开始测试，逐步增加复杂度

7. **清晰的期望值计算** - 在注释中清晰解释计算期望值的逻辑

## 技巧与注意事项

1. 使用 `BoolExp.atom()` 创建查询条件

2. 通过 `system.storage.findOne()` 获取最新记录状态

3. 对于删除关系测试，可以用设置关联为 null 来模拟

4. 确保为复杂计算添加足够的测试用例

5. 使用异步/等待模式正确处理异步操作

6. 调用 `controller.setup(true)` 确保系统正确初始化

7. 如果测试失败，检查计算逻辑、数据更新操作和查询参数

## 维度登记册（r17 复盘引入，新增测试矩阵必须查阅）

历史致命 bug（r5–r17）几乎全部落在「合法声明组合的空白格」上。为任何计算/写路径
新增测试矩阵时，以下维度的**全部取值（含退化点）**必须显式决策——要么覆盖、
要么在测试文件头注明为什么不适用。每轮审查发现的新维度必须回灌本清单。
**新增轴的同时必须对既有同族格做一次回灌审计**（r35 复盘 §三：r32 立了「成员资格
进入+退出双向」轴，但既有 enter-only 测试未按新轴升级，退出面的 fatal 因此多活三轮——
立轴不回灌等于只保护未来的格、放过存量的格）。

| 维度 | 取值（粗体为易漏的退化点） | 历史逃逸案例 |
|------|---------------------------|--------------|
| 关系类型 | 1:1 / n:1 / 1:n / n:n / **对称 n:n（source===target 且同名属性）** / **自引用** | r7 对称删除漏侧、r17 F-3 |
| 物理拓扑 | **combined（三表合一）** / **merged（FK 并入端点行，x:1 默认）** / isolated（n:n 默认） | r6-F3、r17 F-1/F-2 |
| 逐项状态 | 聚合**有无 callback**（注意 Summation/Average/Every/Any/WeightedSummation 无论有无 callback 都持有 link 行级状态） | r17 F-3 |
| 载荷形态 | nested 新建 / **ref 引用既有** / ref+`&` / **同 id ref+`&`（原地更新）** / null 清除 / 数组 replace | r5-F-3、r17 F-2 |
| 载荷嵌套深度 × 子记录拓扑（r27 引入） | 深度 1（宿主的直接属性，矩阵既有格）/ **深度 ≥ 2（嵌套子记录自身携带关系/更深嵌套）× 子记录物理拓扑（merged 子记录经 createRecord 递归、全部支持；combined 子记录只有 value 列被递归写入，其余结构无执行者）**。写路径只消费宿主层分类列表——挂在 combined 子记录分类列表上的任何次级结构（isolated/反向合并/merged-FK 关系、嵌套 combined 新建/ref）此前静默丢失或损坏（无 link 行/无 id/无事件/重复逻辑 id），r27 起在 `preprocessSameRowData` 汇合点 fail-fast。**物理拓扑不改变声明面的合法性**：同一逻辑声明在 merged 拓扑合法而在 combined 拓扑静默损坏，就是矩阵盲格 | r27 F-1（六个形态全漏：isolated n:n / 嵌套新建 n:1 / merged-FK ref / 深度2 combined 新建 / 新建子内嵌 combined ref / 原地 ref 内嵌异 id ref） |
| 操作 | create / update-replace / **update 原地（同 id）** / **抢夺（引用已被占用的排他目标）** / delete 实体 / addRelation / removeRelation | r6-F3、r17 F-1 |
| 路径跳数 | 1 跳 / **2 跳（含连续对称段）** / 3 跳 | r17 F-4 |
| 观察面 | 查询面 / **事件面（用 tests/storage/helpers/eventCompleteness.ts 的预言机）** / 计算面（与朴素重算对照） / 不变量面（无悬挂端点、x:1 排他唯一） | r17 F-2 |
| 计算轨道（机制轴） | 数据驱动（dataDeps）/ **事件驱动（StateMachine trigger / Transform eventDeps）** / **migration 签名（第三个读者：同一声明在 manifest 里是否可见）**。记录级声明：`Entity.retention` → `records[].retention`；`Entity.identity` → `records[].applicationIdentity`（不得写入 `records[].identity`，该键是 MigrationIdentity） | r18 F-1、r18 F-2 |
| 监听名形态（机制轴） | 物理 base 名 / **filtered entity/relation 名** / **merged input 视图名** / 嵌套 filtered 链 | r18 F-1、r18 merged-input 亲缘 bug |
| 底层原语正确性（正交轴） | 被复用原语（`BoolExp.evaluate` / match 求值 / 算术求值）的**代数律/真值表**必须独立于"上层怎么用"断言；同一语义有多实现（SQL `NOT` / 内存 not）时须做**一致性对账**；权限面须有**对抗性断言**（构造应拒绝的组合守卫，断言其拒绝——fail-open 是否定形命题，正向用例测不到） | r19 F-1（NOT 不贯穿 AND/OR，且旧测试把 bug 写进断言） |
| 视图 × 写形态（交叉格，r20 引入） | **filtered relation/entity over 行内记录（merged link、combined 记录）× 全部行内写法**：host-create-with-ref / 同 id `&` 原地翻转 / host-update-replace / host 删除 / 抢夺（flashOut）/ removeRelation（relocate）——行内记录的事件是手工 push 的，不经过 createRecord/updateRecord 的记录级钩子，视图事件必须经 FilteredEntityManager 的 post-write 队列 / 删除快照产生。**抢夺有三个入口形态：create-with-ref / update-with-ref / addRelation（正在创建的是 link record，端点是虚拟 link ref）**——每个入口都是独立的格；手工 push 的旧 link delete 必须伴随 `collectLinkMembershipChecks`（两端实体的成员资格快照，与 deleteRecord 契约同构）。**关系端点声明形态是子维度（r22 引入）：端点为 base entity / 端点为 filtered entity**——link 元数据（sourceRecord/targetRecord）保存声明名，任何以端点名查依赖/视图的读者必须经 `FilteredEntityManager.resolveBaseRecordName` 归一化（唯一收口点）。**create 事件 payload 契约（defaults + payload）本身是有两条消费轨的声明面（r25 引入）：base 名事件与 filtered 视图事件**——行内产生点手工拼 payload 时两条轨都要补齐 default-only 字段，统一经 `NewRecordData.completeEventPayloadWithDefaults`（唯一补齐实现；r22 I-4 只修了视图轨，base 轨漏到 r25——下游 records-match 本地求值按「缺席 ⟺ NULL」解读快照、trigger/eventDep 深度匹配直接失明）。**delete/update 事件 payload 契约（source/target 端点）同理是多产生点声明面（r26 引入）**：delete 的产生点 = DeletionExecutor 规范形 / flashOut create-steal / flashOut merged-replace / relocate / **filtered 视图轨（settleDeletionMemberships 的 payload 来源快照 recordsById 必须携带端点）**；update 的产生点 = canonical updateRelationByName（matchedEntity 带 managedRecordAttributes 端点）/ **行内同 id `&` 原地更新（oldRecord 手工拼，端点须显式补）**。create-steal 分支此前只 push 裸 `LINK_SYMBOL`，端点缺失使 `computeTarget(event.record.source.id)` 失明（r26 F-1）；预言机第 6/7 条（delete/update 端点存在 + 与变更前快照值一致）首跑另抓出 `{id:undefined}` 残缺端点与 `!isRelationSource` 端点左右反转两个兄弟缺陷——存在性断言对「有字段但值错」失明，只有值比对能抓。**identity 逻辑创建是 createRecord 的兄弟产生点（application-key-occupancy M-01 reopen）**：宿主标量 INSERT 与 merged 关系补丁分成两步时，(1) 相关记录（反向 1:1 谓词）的成员资格快照必须在 `patchIdentityHostRelations` **之前**采集——`handleRecordCreation` 只覆盖宿主自身 filtered 视图；(2) 第二步必须写出 merged link 的**完整同行**（FK + link id + `&` 列），不能只写实体 FK——实体嵌套读取（`token.other`）与 `findRelationByName` / filtered relation / `unlink(linkName)` 是同一物理编码的两个读者，只断言实体反向路径会放过「有 FK、无关系行」。载荷形态仍分 id-ref 与 nested 新建；拓扑含 1:1 源侧与 n:1 多侧（FK 在身份宿主上）以及 1:1 抢夺 | r20 F-2（七个行内写法格）、r21 F-2（addRelation 抢夺形态漏网——r19 F-3 只修了 create/update 入口）、r22 F-1（filtered 端点 relation 事件整族缺失——r8 只修了查询面）、r22 I-4（default-only 字段三产生点全漏，只修视图轨）、r25 F-1（同一契约的 base 轨在三产生点全漏——依赖该契约的 r21 F-1 本地求值静默少计、StateMachine trigger 永不触发）、r26 F-1（flashOut create-steal delete 缺端点——同函数内 merged-replace/create 与 DeletionExecutor 都做对了）、application-key-occupancy D-1（identity 插入晚采 related-record 快照）、application-key-occupancy D-2（identity 插入只补实体 FK、merged link 行不落库） |
| 事件模式匹配语义 | update 事件的 `record` 模式按**合并后的当前状态**（`{...oldRecord, ...record}`）匹配——同一声明面（RecordMutationEventPattern）的全部读者（eventDep 匹配器 / StateMachine TransitionFinder）必须共用 `mergedMutationEventView`；「本次更新触及字段 X」用 `keys` 表达。**匹配器与消费者是同一事件的两个读者阶段（r31 引入）**：匹配按合并视图命中后，事件驱动计算的全部消费入口（StateMachine `computeTarget`/`computeValue`、Transform event callback、incremental*）看到的 `record` 必须是**同一合并视图**——否则「匹配命中但回调读不到命中所依据的字段」（computeTarget 读未变更字段得 undefined → 空目标 → 转移无声失效；callback 派生记录字段静默缺失）。收口点：`Scheduler.computeEventBasedDirtyRecordsAndEvents`（keys/oldRecord 原样保留）。数据驱动轨刻意**不**合并（`shouldTriggerUpdateComputation` 的 hasOwnProperty 语义、聚合增量的新旧值对比依赖 partial record 的"本次写入"语义）。**r33 起本轴由 `eventComputationGenerativeFuzz.spec.ts` 机器铺格，r34 扩关系事件轨**：随机 SM/事件 Transform 声明（trigger 菜单 = InteractionEvent create / 宿主 create/update/delete / **link create/delete（recordName=关系名；computeTarget 与 Transform 输出消费 r26 端点完备性契约 source/target.id）** × record 模式 × keys 锚定；computeValue 计数器流派；重叠 eventDep；数组/条件 null 返回）× 随机写入/dispatch/addRelation/removeRelation 流（宿主删除级联 link delete 进模型；同一 SM 不混用 hostDelete 与 link 族保证顺序无关），独立 JS 模型按合并视图 + keys 子集 + 每 (计算,事件) 恰好一跳/一跑重实现匹配语义逐步对账。仍未进生成域（登记）：combined 关系 link 事件名维度、link 属性 update、oldRecord 模式、SM 输出回声触发（echo 域） | r20 F-5（TransitionFinder 按部分 record 匹配，与 eventDep 轨道分裂）；r31 A（同一 r20 契约的消费侧缺口：匹配统一了、消费没统一，存活 11 轮） |
| 引用形态（isReferenceValue） | value[1] 为**单字符串**（简单操作符）/ **字符串对**（between）——引用路径入 JOIN 树的收集器（`collectAtomReferencePaths`）是唯一登记点，direct match 与 EXIST 载荷两个消费方共用 | r12 F-2、r19 F-2、r20 F-1（同一声明面第三次漏网） |
| 本地谓词求值 × 快照完备性（r21 引入） | 任何**在内存中模拟 SQL 谓词**的判定器（`Scheduler.evaluateRecordsMatch` 的 skip/entered 判定、`scopedSequenceMatch` 的 payload 契约）必须与 MatchExp 编译语义**逐操作符对账**（null 三值逻辑、in/not in 的 r20 拆分语义、like/对象值不可判定），且必须区分「**键缺席**」与「**值为 null**」——事件快照的键集合 ≠ DB 行的列集合。**match key 的字段来源**是必测维度：payload 直接字段 / **computed 列（create 事件不携带）** / **嵌套关联路径（update 前置查询裁剪掉未涉及关系）** / **缺席字段（库里 NULL）**，× 操作符极性（正向 = / 负向 !=、not in / IS NULL）。skip 类优化必须同时测「该 skip 的 skip」与「**不该 skip 的没被 skip**」两个方向，且**操作类型三取值（create/update/delete）都要铺**——每种事件的旧/新态快照字段来源不同（create 无旧态、update 用 oldRecord、**delete 的旧态在 event.record 上**） | r21 F-1（四个形态：computed 列 create 少计、['=',null] 少计、['!=',x] 幻影多计、关联路径 match × 自身字段 update 陈旧）、r22 I-3（delete 用错快照字段——r21 只铺了 create/update） |
| 边界值 null/undefined × 操作符载荷 | 每个接受**值载荷**的操作符对 null/undefined 载荷必须显式决策（IS NULL 翻译 / 编译期拆分 / fail-fast），不允许把 null 直接绑参进 SQL（三值逻辑静默零行）。已决策：=/!=（IS NULL 翻译）、in/not in（r20 拆分）、not（仅 null）、**between（r21 fail-fast）**、其余 simpleOp（fail-fast） | r20 I-1（in/not in）、r21 F-3（between 边界 null 静默零行） |
| 概念的寄生位置（r22 引入） | 一个概念/标识符的**每个寄生位置**都是独立的格：filtered entity 出现在被查询名（r5）/ 被监听名（r18）/ 视图（r16–r21）/ **relation 端点声明（r22）** 四个位置，每个位置 × 每个消费面（查询/事件/迁移签名）独立验证。名字有声明名/物理名二元性时必须有**唯一归一化点**（`FilteredEntityManager.resolveBaseRecordName`），新消费点默认经过它。**filtered relation 的谓词有三个查询消费位置（r25 引入）：attributeQuery 子查询（谓词并进子查询 match）/ 普通路径 match（rebased 谓词与路径原子共享外层 JOIN 别名——"同一条边"由别名合并保证）/ EXIST（独立子查询，谓词必须折叠进内层 match，外层 AND 会对不同的边分别成立）**。**机制的每个消费方同理**：`runWithTransactionRetry` 的消费方（Controller.dispatch / MonoStorage.callWithEvents）各自必须显式回答「哪些状态要 attempt 隔离」——dispatch 用 fresh effectsContext，storage 直调用 fresh attemptEvents | r22 F-1（filtered 端点 relation——查询面 r8 修过，事件面漏）、r22 F-2（重试第二消费方无 attempt 隔离——dispatch 有）、r25 F-2（EXIST 位置漏网——attributeQuery 位置 r8 起就做对了） |
| 声明期校验汇合点（r26 收口） | `static.public` 的 required/options/constraints 由 **`validateCreateArgs`（唯一实现，@core）** 在每个 create() 执行——"声明了约束 ⇒ 约束被执行"成为不变量；新增 Klass 必须接线（r16#4 家族的工厂关停）。**元数据即契约**：required/options 写错（如聚合类 record.required=true 而 property-level 合法）会被接线立即暴露，修元数据而非绕过校验 | r25 I-4（merged 守卫）、r26 I-2/I-3（UniqueConstraint/BoolExpressionData）、r26 L-4（九个计算类 + EventSource/SideEffect/Activity/ActivityGroup 一次接线，两处说谎元数据被暴露） |
| 监听声明面二维不变量（r18 引入，r22 扩展，r31 扩展至模式字段面） | 死监听不变量覆盖 (recordName, type) 二维：recordName 必须存在于 storage schema（r18），**type 必须 ∈ {create, update, delete}（r22）**——两根轴都在 `assertListenerReachable` 收口，全部生产者（StateMachine trigger / Transform eventDeps / dataDep 转换 / addSourceMap）自动受保护。**第三根轴（r31）：模式的外层字段名**——事件形状是闭 world（recordName/type/keys/record/oldRecord），未知字段在两个消费轨上失效方向相反且都静默：trigger 轨 deepPartialMatch 永不命中（**under-trigger**，死转移）、eventDep 轨注册面只拷贝已知字段（**over-trigger**，过滤条件静默消失；trigger 才支持的 keys 同）。`validateMutationEventPatternSurface`（TransitionFinder.ts）收口，双生产者接线；record/oldRecord 非对象模式与非法 phase 一并拒绝。**同一声明面上失效方向相反的双轨是本轴的特有形态**：测试必须两个方向各铺一格（永不触发 ≠ 总是触发，单向断言对另一向失明） | r18 F-1（recordName 死监听）、r22 I-2（type typo 死监听——同一声明面的第二根轴）、r31 H7（模式字段 typo——第三根轴，A 的读者枚举顺产） |
| 单事件 × 多监听扇出（r27 引入，r28 扩展到事件驱动轨与同源 records dep） | 同一计算声明 **N 个 dataDeps/eventDeps ⇒ N 个注册监听**；一次 mutation 命中多个监听时的执行次数必须显式决策：**property dep（自身或同一 targetPath）合并为一次**；**事件驱动计算（Transform eventDeps / StateMachine trigger）按 (computation, event) 合并为一次**（r28：重叠 eventDep 模式让 Transform 对同一事件插入 N 份派生记录——callback 收到完全相同的事件对象、无 dep 身份，用户层不可去重；StateMachine 注册期已按 (recordName,type) 折叠所以天然单跑）；**records dep 按 dep 独立执行**（不同 match 的 membership 判定 entered/left/skip 是各 dep 增量语义的一部分）——但**同一 source 的多个 records/global dep + 默认增量计划**是 N 倍执行的静默损坏形态，r28 起声明期 fail-fast（显式 planIncremental + context.depKey 分流是受支持的多 dep 写法）。live Scheduler（buildComputationMutationListener）与 migration 链式 rebuild（queueEvents 入队去重 + runIncrementalRecompute 重放去重）是同一契约的两个消费方 | r27 F-2（双 property dep 单次 update 增量双跑）；r28（Transform 重叠 eventDeps 双插派生行；Custom 同源双 records dep 增量 ×2） |
| id 的 JS 形态（r27b 引入，fuzzer 首跑抓获） | 记录 id 在写路径的身份判定必须对 JS 类型不敏感（`sameRecordId`，String 归一）：**驱动原生形态**（SQLite/PG/MySQL number、PGLite uuid string）× **公开 API 形态**（签名声明 `string`；HTTP 载荷天然 string）。SQL 面 `1='1'` 判相等而 JS `===` 判不等——行匹配查到行、身份判定说"不是同一个"，flashOut 合并/同 id 原地判定被静默跳过（重复逻辑 id 行、字段丢失）。**公开签名声明的输入域必须进测试的生成域**；事件 payload 的 id 形态与读回侧是否强制同型是记录中的开放契约决策 | r27b F-3（8 处 `===` 判定全漏；r24 F-1 驱动侧分裂的 API 侧兄弟格） |
| 行搬迁的携带深度（r27b 引入，r28 收口 G 家族） | flashOut/relocate 的物理行搬迁子树由 `getAttributeQueryDataForRecord` 的**递归深度**隐式决定：sameTableReliance 递归携带（随行搬运）、**notRelianceCombined 不下钻**。守卫判定必须覆盖**整棵搬运子树**（r28：只查根记录的配对漏掉子树成员的多 owner/同住配对），且 host-attr steal 轨与 link-endpoint claim 轨同构接线（r28：F-5 守卫只接了 link-endpoint 轨）。relocate 的搬迁端点**可翻转**（默认端点带子树外配对时移对端；两端都带则 fail-fast）。**reliance 生命周期契约的语义必须跨物理拓扑等价（r28 拓扑等价矩阵）**：combined 的既定契约（re-parent 合法 / displacement fail-fast / 空闲领养合法 / 幂等快照回写合法）在 merged（自引用 1:1 / 合表降级）与 isolated（1:n reliance）上此前两侧皆漏（re-parent 静默双 link、displacement 静默 FK 覆盖、空闲领养被误拒、update 超集新增被误拒），r28 起 owner 占用查询 + createRecord 入口槽位守卫统一收口 | r27b F-4/F-5；r28 G-1（子树/host-attr 轨漏）、seed 187（端点翻转）、reliance 拓扑等价矩阵（8 轨 × 3 拓扑） |
| 物理搬迁 ≠ 逻辑删除（r28 引入，fuzzer seed 270/424 抓获） | flashOut 抢夺 / relocate 解除的「清旧行」是**纯物理操作**（记录逻辑身份不变、随后整体重插新行），绝不能复用逻辑删除的机制：deleteRecordSameRowData 的级联（sameTableReliance 成员按"死亡"处理 → 其 isolated link 行 / 异表 reliance 被物理删除且零事件）、defaultValue 补齐（查询快照对 NULL 列**省略键**+写路径对缺席键应用默认值 ⇒ 显式 null 被静默改写回默认值）、link id 重新发号（搬迁行上的 merged link 逻辑身份改变且零事件）。r28 落地 `clearRowDataForMigration`（无级联清列）+ NULL 物化 + 携带 link id 保留。**判定快照数据缺席键的语义前先问：这份数据来自哪个查询、该查询是否加载了该键** | r28 seed 270（isolated n:n link 连坐删除）、seed 424/446（null→默认值改写）、seed 114（link id 重发号） |
| 同住 ≠ 配对：combined 读取的真相源（r28 引入） | combined x:1 按「同物理行」编译（无 JOIN 无 ON），**行槽位排他不变量**保证一行每类型至多一个实例，但**配对事实的唯一真相源是 link id 列**：孤儿同住（hub 亡故余留 co-tenant）、多 owner reliance 装配都会造出「同住但未配对」的行——裸同行读取产生幻影关联（嵌套读取返回从未 link 的记录、match 路径误命中、删除按幻影配对级联销毁无辜记录）。消费面全枚举：嵌套读取（synthetic `&` + 结果剪枝）/ match 路径（combined 段 IS NOT NULL 守卫原子，对称变体逐一）/ 删除级联（幻影剪枝 + link id 核验）/ **flashOut 行认领刻意按物理同住寻址（physicalRowMatch/physicalRowRead 显式豁免——被领养的独居记录没有配对）**。Setup 面：同对实体的第二条 combined 放置违反行槽位排他（幻影配对/行碰撞/互 reliance 深查询无终止），显式 mergeLinks fail-fast、reliance 自动合表降级为 merged link | r28 seed 123（互 reliance 栈溢出）、136/156（双 combined 对幻影+槽位碰撞）、369（幻影级联+半清 link）、查询面幻影读取（多 owner reliance 孤儿同住） |
| 驱动差异轴（r24 引入，r25 扩展，r26 补 close，r32 扩展系统目录面） | 「PGLite ≈ PostgreSQL 语义」只在 SQL 方言层成立，**驱动机制层必须逐格验证**：id 分配方式 × 读回类型（r24 F-1）；**方言入口对 fieldType 字符串的识别必须覆盖自家 `mapToDBFieldType` 的全部产出形态（大小写、type:'json' vs object/collection，r25 I-1）**；**连接管理幂等不变量（open/openForSchemaRead/close 任意顺序重入不泄漏/不抛错）四驱动逐一验证（r22 I-5 SQLite open → r25 I-2 MySQL open → r26 I-4 四驱动 close）**；atomic 读/写路径与 find/storage-write 的类型归一化对称（r24 I-1 读 → r25 I-3 写）。**环境可得性本身是轴**：env-gated 套件（postgresql* / mysql*）沉睡面提供的置信度为零（r24 复盘）；**timestamp 读写归一化（r26 收口）：JS 面契约 = epoch 毫秒（写接受 Date|ms|ISO，find/atomic 读恒 number），语义类型（Property.type）而非 DB 列型驱动判定——SQLite 的 timestamp 列 fieldType 是 INT，从列型无法识别**。**系统目录读取形态（r32）：MySQL 8 的 information_schema 视图返回大写列头（与查询书写无关，必须显式 alias）**——存在表/列探测（manifest 判存、hasExistingData、additive DDL 规划）在 MySQL 上整族沉睡；**内部框架约束（_System_/_Dictionary_ 唯一索引）在 unique 能力缺失方言上 best-effort 跳过而非 setup 崩溃（shouldSkipConstraintForDialect），用户约束照旧 fail-fast**；**发号器计数器与存量 MAX(id) 的 setup 对账（setupRecordSequences）三驱动同契约（PG r24 起 / SQLite+MySQL r32）——SQLite/MySQL 逻辑 id 列无唯一索引，计数器丢失后的撞号是静默双行** | r24 F-1（PG id 类型分裂存活 22 轮）、r25 I-1（type:'json' 匹配 PG 裸报错——PGLite 掩盖）、r25 I-2（MySQL open 泄漏——r22 只修 SQLite）、r26 I-4（close 幂等是 open 家族的对称面）、r32（information_schema 大写列头 + r31 `_Dictionary_` 约束使 MySQL setup 全量崩溃——两个沉睡 fatal 由新 env-gated 探针唤醒） |
| 概念寄生位置 × 写路径身份消费点（r29 引入，extended fuzzer 首跑抓获四连） | 写路径的身份判定必须区分三个概念面：**声明名**（用户写入时用的名字，type-dispatch 默认值/`__type` 判别按它求值）、**物理名**（`resolvedBaseRecordName`，id 发号序列/record 级事件名/快照对账按它归一）、**记录种类**（filtered/merged-abstract/plain——**不得**作为行占用等物理判定的排除依据；视图与 base 共享 id 字段，按字段判定天然去重）。merged (union) 编译把 input 变成物理 base 上的视图后，四个消费点各自跌倒：发号按声明名（平行序列 id 碰撞静默覆写）、占用按记录种类（merged link 删除物理销毁宿主行）、defaults 按物理名（type-dispatch 默认值整族缺席）、级联事件按声明名（物理名 delete 缺失+视图名双发）。**新增身份消费点时必须显式选择用哪个面并留注释** | r29 MRG-1..4（`mergedWritePathRegressions.spec.ts`）；EXT-1 开放家族（Setup 装配的字段-表一致性，同一个类的声明期面） |
| 宿主属性 to-one/to-many × 计算执行轨（r29 引入，迁移 fuzzer 抓获） | property 级计算读宿主关系属性时，**x:1 返回对象、x:n 返回数组**——集合读取点必须归一（`aggregationTemplate.compute` 单点收口，六种聚合共用）。**同一计算的增量轨与全量轨是两个独立消费者**：运行期增量按 link 事件逐项维护、从不带已填充的 to-one 走全量 compute，60 个计算层 fuzz 种子全绿；只有迁移回填（`runFullRecompute`）/手动全量重算轨现形。计算正确性的验证矩阵必须显式含全量轨（迁移生成 fuzz 天然覆盖） | r29 MIG-1（`migrationGenerativeFuzz.spec.ts` deterministic 组） |
| 预言机读取面 × 名字形态（r30 引入，归因修正实验确立） | **覆盖 = 生成域 × 预言机读取面的乘积**：形状被生成过 ≠ 被观察过。按名字形态（base 名 / filtered entity/relation 名 / merged input 名）分身的概念，其**每个读取 API 面**都是独立的格：实体嵌套读取（经声明属性名）/ relation-name 读（findRelationByName）/ match 路径 / 计算 dataDep 读 / **Modifier 面（orderBy 排序键，r31c）**。r30-A 的形状（filtered relation over combined base）自 r29 起就在 fuzzer 生成域内被反复生成，8 条预言机全绿——因为没有一条**经 filtered 属性名做实体嵌套读取**（第 6 条只读 base 属性面、第 7 条只读 relation-name 面，而 relation-name 面恰好一直正确）。预言机/回归矩阵对每个读取面逐一铺点或显式豁免；「诚实边界」必须双侧登记（生成侧缺什么形状 + **观察侧缺什么面**）。**同一次修复内新增的多个判定点也是读者对**：必须验证它们读同一投影（r30-A：synthetic-`&` 判定读 filtered link、prune 判定读 base 名，同一 PR 内诞生并分叉）。**读取面 × 挂载深度（r31 扩展）**：同一读取面在不同结构深度有独立的挂载/读取实现点——filtered x:n 在**顶层**（findRecords 步骤 3，alias 正确）与在 **x:1 主干之下**（completeXToOneLeftoverRecords 补全枝干，r31 前按 base 名挂载）是两个格；「结果挂载 key」的约定（`alias \|\| attributeName`）必须在**全部**子查询结果挂载点收口（两处补全枝干 + 三处 link x:n + 顶层/goto/batched），r30 只修了读取父级 x:1 的面。**同一真相源的全部消费面（r31c 扩展）**：combined「配对真实性 = link id 列」的真相源有 match 面（buildCombinedSegmentGates，r28）、嵌套读取面（prune + synthetic `&`，r28/r30）、**排序面（buildModifierClause CASE WHEN 门，r31c——孤儿同住行此前按幽灵列值排序）**三个消费面；x:1 子查询谓词（用户 matchExpression / filtered 注入）的消费面有 x:n 独立查询（天然生效）与 **x:1 JOIN 读取（r31c enforceXToOnePredicates 探针收口——此前完全不生效）** | r30 A（fuzzer 第 7b 条落地：未修复代码 extended seed 2 一击变红，修复后 1–120 全绿）；r31 S1（同一 alias 约定的挂载侧缺口：filtered x:n under x:1 挂在 base 名下——filtered 名缺失 + 子集泄漏，7b 预言机只铺了顶层深度）；r31c（7b/7b-deep 升级相等断言——回退谓词修复后 extended seed 3/4/10/12/13/14 红 predicate leak；combined orderBy 幽灵排序以 R28o 装配定谳） |
| 异步产出轨交错 × freshnessKey（r30 引入，r33 机器化，r34 语义分裂收口） | async 计算的「最后产出胜出」不变量必须对**同一数据上下文上全部产出轨的任意交错**成立：产出轨 = async task 完成轨 / **同步 compute 直出轨** / **resolved（asyncReturn 短路）轨** / skip / **迁移重建轨（writeComputationResult/Patch 直写——r34-A5 起重建前按上下文作废旧纪元 task）**。不变量的**载体**决定写者枚举的可见范围：载在 task 行（代理）上时，绕过代理的同步/resolved/迁移写者对它天然不可见（r30-B：sync 新值后旧 pending task 完成仍被判"最新"并覆写）。**freshnessKey 承担两个语义必须显式区分（r34-A）**：排序分区（isLatestAsyncTask 按分区内最大 id，可被 args.freshnessKey 自定义）≠ 作废范围（invalidateUnappliedAsyncTasks 按**数据上下文身份**：property=宿主记录经 record link、global/entity/relation=独占整表）——按分区作废时自定义分区里的旧 task 存活并还魂 r30-B。**task↔record 1:1 link 的置换语义是第三个身份面（r34 fuzz 扩域顺产定谳）**：同宿主新 task 建链会抢走旧 task 的 link（宿主侧排他 replace），脱链行与宿主已删行同形态（record=null），投递时统一由 orphaned-record 守卫停放（skipped）——record 作废只删得到持链行，孤儿守卫兜底脱链行，两个机制合起来 = 无陈旧 apply、无毒丸（r34-B：此前裸 TypeError 永不收敛）。**r33 起本轴由 `asyncComputationGenerativeFuzz.spec.ts` 机器铺格，r34 扩域**：返回类型序列数据驱动、自定义 freshnessKey（偶数种子）、宿主删除 × 悬挂/脱链 task、daemon 对全状态 task 的投递语义对账（applied/stale/orphaned/already-handled/task-not-success 逐字）；值收敛 + task 行三面（status/partition/link）逐位对账。仍未进生成域：entity/relation 级 async、并发 daemon 投递 | r30 B（isLatestAsyncTask 只见 task 行；r2 TOCTOU 加固只枚举了"经过代理的写者"）；r34 A/A5/B（r30 诚实边界的定向探针出货：自定义分区还魂 r30-B、迁移纪元不作废、孤儿 task 毒丸——**登记的诚实边界是下一个 bug 的地址**） |
| 活动图形态 × dispatch 序列（r33 引入） | 活动层的可用性/推进语义由**图形态**（单链层 × group 类型 any/every/race × 嵌套深度 × 分支数）与 **dispatch 序列**（合法推进 / 乱序 / 已剪枝分支 / 已完成实例 / 非头缺 activityId）联合决定——手写夹具只铺「有意义的图 × 正确顺序」（夹具偏置，r30-D2 逃逸机理）。r33 起由 `activityGenerativeFuzz.spec.ts` 机器铺格：独立工作流模型（any 剪枝 / every 全完成 / race 端点完成语义重实现）对每次 dispatch 断言成败 + 错误族 + 持久化状态 JSON 逐字节相等 + stateVersion 递增 + 双实例隔离；**race 组的运行期语义首次获得系统覆盖**。未进生成域（登记）：group-as-root 第二分支头不带 activityId 的实例分叉（文档化 footgun）、并发 dispatch（CAS 面走真实 PG 并发套件）、payload/attributive 守卫面 | r30 D2（跨分支 transfer——整层此前不在任何生成器辖区） |
| 事件流真相源 × 执行轨（r32 引入） | 计算消费的事件流有唯一真相源 = **storage 写路径的完整产出**（写前 matched-entities 快照的完整 oldRecord + **派生事件**：filtered 成员资格 create/delete、级联删除）。任何**手工合成**事件的执行轨（迁移链式 rebuild 的 writeComputationPatch / property 轨 writeComputationResult）都是真相源分叉：r31 修了 oldRecord 不完备的一半，r32-C 的正面断言当场抓获另一半——合成流缺派生事件，链式依赖的聚合对 filtered 成员资格**退出面**失明。收口：applyResult/applyResultPatch 的 storageEvents 捕获参数直接转发 storage 事件流；显式豁免只剩 global dict（无派生事件）与 takeover 强制事件（无写入可捕获）。**测试矩阵含义**：迁移轨的链式依赖回归必须铺「成员资格进入 + 退出」双向（进入面在旧实现下恰好工作——单向断言对退出面失明） | r32 §二.2（r31 测试债的正面断言当场红：sum=50 而非 30） |
| 迁移破坏性删除的审计位置（r32 引入，r33 机器化） | destructive-scope 的精确性只能在两个位置成立：**发现层 = 回滚事务内真实执行**（级联依赖的删除取决于上游迁移后状态，分析性一阶评估对链式依赖必然失真）、**执行层 = 删除以 delete 事件出账 + 提交前双向对账**。「入口预测式断言」对级联删除是结构性失明——批准侧永远无法先验给出正确 ids（r30-E 的 kill-resume 死循环本质）。scope 断言的测试矩阵：seed（一阶）/ 链式依赖 Transform / **级联依赖 `_isDeleted_` 宿主（分析性求值给空集的格）** / 模拟不可用的回退环路（错误报告 → 单次再批准收敛）。**r33 起破坏性变异轨由 `migrationDestructiveFuzz.spec.ts` 机器铺格，r34 扩两格**：随机存量数据 × {Transform 收缩 / `_isDeleted_` 硬删除（link 级联 + 下游 Count）/ 空 fact 退役 / Count changed vs unchanged 决策 / 被拒绝的非空删除与类型变更 / **fact→computed takeover（discard-and-rebuild）** / **计算类型变更 Count→Summation（manifest id removed+added）**} × kill-resume；预言机 = 无关面逐字段保真 + 变异特定朴素重算 + 迁移后增量接线冒烟 | r30 E（unapprovable dead loop）；r32 B1–B4 |
| 迁移 destructive-scope 的适用性 × 可删除记录类型的源 schema 存在性 × 计算决策 × scope 估算路径（issue #55 引入） | 「该重建项是否需要 destructive-scope 审批」只有一个判定（`getDestructiveScopeRecordName`）：**重建输出（rebuildOutput）** ∧ **输出能删除记录（entity/relation 输出或 `_isDeleted_`）** ∧ **可删除的记录类型在迁移前 schema 中存在（源 schema 未知按存在处理）**。读者全集（任何新读者必须经由该函数）：diff 的级联感知 scope（模拟 + 补零条目）、分析性回退 scope（`getDestructiveDeletionScope`）、migrate 入口核对、`getRecomputeBlockingChanges`、`MigrationScheduler` 的硬删除守卫、执行期删除审计的收集器。矩阵必须显式决策的格：宿主/输出记录 {**同一迁移新建**（含同一迁移的 Transform 先填充、`_isDeleted_` 再删除——行全部由迁移产生，不属于存量数据；且模拟与真实执行分配的 id 不同，审批永远无法匹配）/ 已存在且有存量行 / **源 schema 未知**} × 决策 {changed / **state-only**（含**无 bound state 的计算**：计划项 rebuildState=false 且 rebuildOutput=false，调度器不得落入全量输出重算）} × 审批 {不批 / diff 估计值（**空估计 ≠ 安全**：事件驱动 `_isDeleted_` 在 diff 期无 handler，ids=[]、count=存量行数）/ 执行精确 ids / **批准了不会执行的非空删除**（拒绝）/ **批准空集且无实际条目**（与执行期对账同判为一致）} × 估算路径 {回滚事务模拟 / 分析性回退}。预言机：除「批准 == 执行」（相对）与「ids ⊆ 迁移前行」（上界）外，必须有**必要性**断言——每个 destructive-scope 要求所指记录类型必须在 v1 声明面中存在（`migrationDestructiveFuzz` 预言机 0b）；审批助手「批准 diff 要求的一切」会掩蔽过度要求的审批。 | issue #54/#55（新宿主的 `_isDeleted_` 要求批准空范围；state-only 批与不批都被拒绝；修复过程中发现无状态 state-only 计划项落入全量输出重算） |
| 迁移前存量行读取 × 记录在源 schema 中的存在性 × 物理位置 × 驱动（issue #66 引入） | 迁移在应用 schema 之前读取存量行时，读句柄按**新模型**编译（`createMigrationReadHandle` 用迁移计划的 `dbSetup`），会认识源 schema 中不存在的记录并对尚未创建的表或列发出查询。「记录是否在迁移前 schema 中存在」只有一个判定 `sourceSchemaContainsRecord(previousManifest, recordName)`（源 schema 未知按存在处理）；不存在的记录没有存量行，读者直接得到空集，不查询数据库。读者全集（新读者必须经由该判定）：`readManifestRecords`（ScopedSequence no-seed 的 diff 审查 `addScopedSequenceNoSeedReview` 与 migrate 入口核对 `assertScopedSequenceNoSeedDecisions`——后者在 `applyMigrationSchema` 之前运行；computation takeover 的 diff 与入口核对 `readTakeoverScope`）、destructive-scope 适用性 `getDestructiveScopeRecordName`（issue #55 行）。矩阵必须显式决策的格：宿主 {**同一迁移新建**（独立表的 entity / 独立表的 n:n relation）/ 已存在且为空 / 已存在且有存量行 / 源 schema 未知} × 编号初始化 {无 `initializeFrom`（no-seed，期望 `expectedHostCount: 0` 且分配从初始值开始）/ 有 `initializeFrom`（seed 在 schema 应用之后读取，新宿主播种空集）} × 驱动 {PGLite / SQLite / **真实 PostgreSQL**（diff、migrate、应用分属三个进程）}。预言机：迁移后经 dispatch 分配的编号由声明独立推出（每个作用域从 1 开始），并断言无关记录的存量行保留。生成域：`migrationGenerativeFuzz.spec.ts` 的 ScopedSequence 轴（独立 rng 子流，预言机 7）机器铺上述宿主格 × initializeFrom 有无 × kill-resume，并断言 diff 要求集合的必要性与充分性、拒绝格无损、迁移后分配值等于独立模型；仍未进生成域的格：SQLite / 真实 PostgreSQL 驱动、relation 宿主 × initializeFrom、`match` 过滤。样板：`scopedSequence.spec.ts`「migrates a ScopedSequence whose host the previous model does not declare」、`postgresqlScopedSequence.spec.ts` 同名用例 | issue #66（新实体带 ScopedSequence 时 `generateMigrationDiff` 报 `relation does not exist` / `no such table`，所有既有数据库无法生成 diff；issue #55 已为 destructive-scope 读者建立源 schema 存在性维度，但未枚举 `readManifestRecords` 一族） |
| diff 期 destructive-scope 估算 × 已审计算决策（mesh#5372 引入） | diff 在计算决策之前生成，缺省按「所有签名变化的计算都重建输出」估算 scope；`generateMigrationDiff({ includeDestructiveScope: true, decisions })` 改按给定的 computation 决策估算。「哪些计算作为重建起点」只有一个判定 `selectDecidedRebuild`，migrate() 执行与 diff 估算共用，起点之后的传播同为 `buildAffectedRebuildPlan`（判 `unchanged` 的计算不作为起点，但上游被重建时仍随之重建）；签名变化但未决的计算仍按保守假设重建输出；签名未变而被审批人改判 `changed` 的计算同样作为起点（任何带回调的计算都会进审查清单，推荐 `unchanged`）。diff 的其余审查项（handler 要求、兼容性分级）不随决策变化。矩阵必须显式决策的格：传入决策 {不传 / 空列表 / 只给部分计算（签名变化的计算未决）/ 列出的计算全部有决策} × 上游计算决策 {unchanged / changed / state-only} × 下游带回调计算 {推荐值 `unchanged` / 改判 `changed`} × 上游回调 {只改写法、输出不变 / 输出收缩}。预言机：同一决策下 diff 的 scope == dry-run `deletionScope`（相对）；scope ids 与迁移后剩余行 == 由模型独立推出的行（绝对）；上游 `unchanged` 时不得再对下游 `_isDeleted_` 要求 destructive-scope。样板：`migrationDestructiveScopeDecisions.spec.ts` | mesh#5372（上游 Transform 审为 `unchanged` 后，diff 仍对两跳外的 `_isDeleted_` 要求批准一个 migrate() 从不核对的空范围，下游的迁移包生成与无人值守部署据此拒绝） |
| 约束对象变更方向 × 对象种类 × 入口 × 目录状态（mesh#1674 引入） | 约束 DDL 是「已安装集合（数据库目录）→ 声明集合」的对账，唯一实现在 `ManagedConstraints.ts`（期望集合 `buildDesiredManagedConstraints`、目录读取 `readInstalledManagedConstraints`、比较 `reconcileManagedConstraints`）；install、attach、迁移规划与写 manifest 前的不变量全部经由它，任何新的约束 DDL 读者/写者必须接入。**manifest 不是已安装状态的依据**（4.11.2 及更早的迁移会让它记录数据库没有的约束集合）。矩阵必须显式决策的格：变更方向 {新增 / **不变（再次 setup(false) / 无关迁移——NonNull 的非幂等 DDL 只在这一格现形）** / 删除 / **同名改定义**（属性、`where`、NonNull 目标属性；物理名不含定义，`IF NOT EXISTS` 按名字判定，收紧方向会静默不生效）/ 改名替换} × 对象 {UniqueConstraint / 带 `where` 的 UniqueConstraint / NonNullConstraint / Entity.identity / Transform 唯一索引 / 逻辑 id 索引} × 入口 {setup(true) / **setup(false)（只读，可判定的不一致 fail-fast，残留 Transform 索引与不可判定定义不阻止启动）** / 迁移（含 modelHash 不变的对账迁移）} × 目录状态 {框架创建且带定义指纹 / **无指纹的存量对象**（按结构与 PostgreSQL 反解析谓词比较）/ **谓词无法读回**（不可判定，下次迁移重建）/ 4.11.2 遗留的孤立对象与同名旧定义} × 驱动 {PGLite / 真实 PostgreSQL / SQLite / MySQL（仅逻辑 id 与 Transform 索引）}。时序格：删除必须在重算之前、同一事务内（放宽约束的迁移里重算写入只有新声明允许的行）；验证失败必须连同删除一起回滚。预言机：迁移后的框架约束对象集合 = 对 v2 全新 `setup(true)` 的集合（`migrationGenerativeFuzz` 预言机 5，独立安装路径）+ 由 v2 声明独立推出的写入接受/拒绝（预言机 6，绝对断言）；新库路径（每个测试 `setup(true)` 重建库）对「旧对象残留」结构性失明，迁移格必须在 v1 声明约束。样板：`migrationConstraintReconciliation.spec.ts`（C1–C20 × PGLite/SQLite/PostgreSQL）、`tests/storage/managedConstraintCatalog.spec.ts`。 | mesh#1674（删除/替换 UniqueConstraint 后旧唯一索引残留；同族：同名改定义被跳过、NonNull 在第二次迁移与 setup(false) 失败、identity 索引残留、diff 不列约束 DDL） |
| 迁移簿记的故障点 × 锁生命周期（迁移锁泄漏修复引入） | 迁移锁从 `beginMigration` 取得到运行结束为止，**进程内的每一条失败路径都必须释放它**：成功的记账与释放和 manifest 在同一事务内提交（`completeMigration`）；事务外的失败经 `finishMigration` 记账，状态写入失败也照样尝试释放；只有进程死亡或释放语句本身失败才留下锁，后者的错误必须给出 `forceReleaseMigrationLock` 的恢复路径。调用方看到的始终是**原始失败**，簿记失败只能附加不能替换。矩阵必须显式决策的格：故障位置 {取锁之前 / **取锁之后、写运行记录之前**（此前锁泄漏的位置）/ 迁移主体（事务外的 schema 阶段、事务内的重算与约束阶段、manifest 写入、事务内的成功记账）/ 事务提交之后} × 叠加故障 {单一 / 失败记账也失败 / 释放也失败} × 运行来源 {新运行 / resume 失败运行 / **resume manifest 已提交但未记成功的运行**（旧版本可能留下，失败不得记成 failed）}。预言机：对一次迁移的**每一个数据库调用**各注入一次故障，重试必须收敛（锁为空、最后一次运行 succeeded、数据为 v2）——按调用位置穷举而不是靠 fuzz 种子撞到窗口：种子的故障点随调用计数漂移（PR #56 记录的 148/150 → PR #58 后的 178/116 → 迁移 fuzz 加入 ScopedSequence 轴后基础池的 178/230/368），文字登记的「已知问题」不构成防线。样板：`migrationBookkeepingFaults.spec.ts`（PR 默认池：簿记写入 + 每种语句形态的首次出现；nightly：`FUZZ_BOOKKEEPING_FULL=1` 全部调用）。 | 迁移锁泄漏（`beginMigration` 取锁后写运行记录失败，锁留给不存在的运行，之后每次 migrate 报 already running；同族：提交后的成功记账失败被记成 failed、失败记账的错误覆盖原始错误） |
| 共享关联记录 × 增量反查唯一性（r35 引入，A1 收口顺产） | 增量计算按事件反查数据行时，**查询条件必须完整表达"这次增量属于谁"**：关联实体可被多个宿主共享（n:n 共享 target / n:1 多宿主 / 深路径共享深层记录），无宿主约束的 `findOne(relation, {side.id})` 是「任取一条指向该实体的 link」——每个宿主的贡献状态读写同一条 link（聚合值静默算错）。**无唯一性保证的 findOne 语义上是"任取"，凡当"恰好那条"用皆潜伏缺陷**。掩蔽机理是**行扫描序**：PGLite/PG 的 MVCC 更新把行移到扫描序末尾，逐宿主处理恰好"轮转"到各自正确的 link；SQLite 稳定 rowid 序下确定性错——**扫描序敏感性是驱动差异轴的新取值**，计算层 fuzz 增设 `FUZZ_COMP_DRIVER=sqlite` 变体（nightly），值预言机只有在两种行序模型上都跑过才算覆盖该轴 | r35（aggregationTemplate update 分支缺宿主约束——PGLite-only 的计算 fuzz + 一致性矩阵全体失明；`aggregationSharedTargetUpdate.spec.ts` 固化，双驱动矩阵） |
| 执行路径断言（r35 引入，performance-debt-plan Phase 0） | 计算的**值正确**与**执行路径正确**是两个观察面：全量重算兜底会把路由/守卫缺陷折叠成"值对但慢"（filtered targetPath 家族在 r19–r32 十轮记录期间不可红-绿验证的根因）。`tests/runtime/helpers/perfProbe.ts` 提供确定性计数判据：**compute() 调用数 =0（增量声明形态）/ fullRecompute 信封 reason 归因 / SERIALIZABLE attempt 数 =0（无隔离级升级重启）**。凡声称"该形态走增量"的修复/回归，必须附计数断言（`filteredRelationAggregationIncrementality.spec.ts` 样板：成员资格 × 操作 × 聚合形态矩阵 + 对照组 + 已知恒全量形态的探针灵敏度自检）；性能敏感路径的改动应带该轴 | r35（A1 判据落地时发现记录已陈旧：风暴形态已被历轮修复消除，但从未有判据能证明——「值断言绿」≠「路径断言绿」） |
| 回调契约的同步性 × 声明形态（r35b 引入） | 每个 function 声明面的**消费方式（await 与否）是契约的一部分**：同步消费面（聚合 callback / `Property.computed` / `Property.defaultValue` / `Dictionary.defaultValue` / `RealTime.nextRecomputeTime` / `Custom.createState`/`planIncremental`）收到 async 函数时，Promise 被 `!!`（恒 true）/ `Number()`（NaN→0）/ JSON 序列化（"{}"）静默强转落库——类型系统（`Function`）与直觉（到处都是 async 回调）都不拦。收口：`PublicFieldDef.synchronous` 元数据 + `assertSynchronousFunctionArg`（声明期，@core klassValidation）+ 聚合消费点 thenable 守卫（`aggregationTemplate.assertSyncCallbackResult`，兜底 transpile 退化/同步函数返回 Promise）。**新增 function 声明面时必须显式决策 synchronous 标记**；异步合法面（Transform/Custom compute/StateNode.computeValue/RealTime.callback/Condition）在回归里正面钉住防过度收紧 | r35b（Count async callback 恒计满——`leaveRequestSimple.ts` 夹具自身就是活体样本（async computed 落 "{}"），存活 35 轮无人察觉；`reviewFixesR35.spec.ts` + taboo 格） |
| 隐式量化算子的否定语义（r35b 引入） | x:n 路径原子隐含存在量化（∃ 相关行满足谓词），**NOT 与量化子不对易**：¬(∃ 满足) ≠ ∃ 不满足。exist 原子的编译必须保证否定按根记录量化——父路径含 x:n 段时整条路径折叠进 EXISTS（`MatchExp.existAtomCorrelation` 收敛判定：'root' = 反向路径关联根 + 外层零 JOIN；'parent' = 全 x:1 / '&' / 对称段的既有编译），否则外层扇出行逐行求值 NOT EXISTS，「有一个不含匹配终端的中间行」就放行本应排除的根。**EXISTS 关联引用的解析作用域是独立缺陷格**：关联原子必须预解析绑定直接外层查询的别名（`isResolvedFieldReference`，含前缀链）——按 contextRootEntity（最外层根）路径解析在嵌套 EXIST 下绑错表（r25#7 真相）。矩阵：{正向, NOT} × 中段基数 {全 x:1, 1:n, n:n, 双 x:n} × 终段基数 {x:1, x:n} × **中段声明形态 {普通关系, filtered relation}** × {find, update 选择, delete 选择} × 双驱动（`existCorrelationScope.spec.ts`）。**登记边界**：对称段中间路径维持 'parent' 编译（NOT 语义仍按扇出行）；**中段 filtered relation 同样维持 'parent'**（rebased link 谓词 AND 在外层、与路径原子共享 JOIN 别名才有「同一条边」语义——root 折叠会把量化域扩大到全部 base 边，r35 收口自查的邻格探针当场抓获该回归，`hasRebasedPathPredicate` 内部标记收口）；x:n **值原子**（`groups.name = 'G1'`）的 NOT 仍是 SQL 三值 per-row 语义（无组根既不在正集也不在补集）——量化语义未显式声明的面，改动是契约决策不是修复 | r35b（NOT × 多段 exist 误报族 + 嵌套 exist 空集族——存活自 exist 引入；`existJoinPruning.spec.ts` 只铺了正向；filtered 中段 × exist 在既有全量测试中零覆盖） |
| 运行时派生定义 × 登记面 × 持有 Controller 图（controller-retention 任务引入） | 框架在 setup / migration / storage 编译期合成的派生定义（非用户声明）必须走**唯一非注册构造路径**（`Entity/Relation/Property.derive`，汇合点），不得进入 `X.instances` 用户声明注册表——注册表无移除路径，任何运行时 `X.create()` 合成点都是永久滞留格。取值 = 派生 Klass {Entity / Relation / Property} × 合成路径 {bound-state 属性注入（install 轨 / **migration 轨（`setup(false)` / `createMigrationBaseline` 各自再走一批）**）/ merged 编译（`__type` 判别列 / transformed item / 虚拟 base entity / **虚拟 base relation（仅 filtered-input-into-merged 触发——filtered-over-merged 不触发）** / rebase filtered input）} × 观察面 {注册表长度（经 `KlassByName` 快照）/ `stringifyAllInstances` 纯净性 / `WeakRef` 可回收性 / **闭包捕获物（bound-state `defaultValue` 不得捕获 `RecordBoundState`——它持有 controller；只捕获纯值）**}。**保留链有两族**：Property 直接链与 merged 派生 Entity/Relation 经 clone 图的间接链——只断言一族对另一族失明。**观察时点是判别维度**：断言必须在 setup 后、destroy 前捕获证据（destroy 后观察放过「setup 期登记 + destroy 期反注册」的截断式伪修复）。allowlist spec（`runtimeCreateSiteAllowlist.spec.ts`）把「运行时合成一律走 derive」机器化为源码结构谓词，新增运行时 `X.create()` 站点必须显式决定用户声明 vs 派生定义 | controller-retention（问题陈述只覆盖 Property 直接链；Entity/Relation 间接链由因果实验「只截断 Property 后三 WeakRef 仍存活」揭示——每轮 `Entity+3 / Relation+3+ / Property+9` 登记、Controller/System/Database 永久存活、PGLite 每轮 RSS +≈215 MB） |
| 迁移期状态图变更 × 作用域 × bound state 所有权 × rebuild 标志（migration-state-machine-state-remap 引入） | StateMachine 的持久化 `currentState` 是**受状态图约束的持久化事实**，不是「有默认值、可整体重置」的附属数据。状态图变更类型 {初始态改名（`stateSignature` 变、双真计划）/ **非初始态改名（`stateSignature` 不变——签名只看默认值，`rebuildState=false`，只看标志会漏）** / 删除节点（removed 无 added 配对）/ 仅新增节点（不需要映射）} × 作用域 {property 级 / global 级} × bound state 所有权 {输出路径不拥有（StateMachine 的 `currentState`、Custom `createState` 的应用语义状态——走映射/重置）/ **输出路径拥有（Transform 的 `sourceRecordId`/`transformIndex`、聚合值与逐项贡献、RealTime 时间戳——`ownsStateOnRebuild` 声明，重置即破坏：键坍缩→唯一索引崩溃或重复行）**} × rebuild 标志组合 {`rebuildState && rebuildOutput` / `rebuildState && !rebuildOutput`（state-only 项在 `if (!item.rebuildOutput) continue` 处跳出——扫描/映射必须挂在 continue 之前）/ `!rebuildState && rebuildOutput`（映射施加以「批准决策存在」为触发面，不能只看标志）}。**验收断言必须双面**：迁移后执行依赖该状态的 Interaction（`error` 为 undefined 且**输出值与 bound state 列都变化**）——只断言迁移计划/handler 返回值放过「迁移成功但下次交互静默 skip」的坏形态；**只改输出值不改状态列的错误实现必须被 currentState 列断言区分**。映射决策组合面（同 dataContext 的 computation 决策）{changed / state-only / **unchanged / unrebuildable（不播种计划→映射被静默丢弃，validateApprovedDiff 必须拒绝）**}。升级窗口（旧 manifest 无 `stateGraph` 字段→「不比较」降级）是独立格：映射要求不产生，合法性不变量（宽口径：rebuild 项触发即扫单列）是唯一防线。样板：`migrationStateMachineStateGraph.spec.ts`（31 用例）+ `postgresqlMigration.spec.ts` 的 `"PostgreSQL state graph mapping migration"` | migration-state-machine-state-remap 机制 A/B/C/D/G（迁移后下一次交互静默无效——`TransitionFinder.findNextState` 对未知名返回 null → `ComputationResult.skip()`，error undefined；PR #51 的两行修复只覆盖机制 A 且放大机制 D 暴露面） |
| 首写幂等键竞争 × 事务终结 × 隔离级别 × 方言解析 | 两个独立 Controller / PostgreSQL 连接从「同一 `(namespace, key)` 均不存在」开始竞争：首个 dispatch 成功提交时，结果应为一个 `applied`、一个 `replayed`、一次 Interaction resolve 和一条事件；首个 dispatch 在 resolve 失败并回滚时，等待者应插入幂等行并 `applied`，回滚事务不得留下事件或幂等事实。对已存在的 `succeeded` / `in_flight` 行重复调用 claim 时分别映射为 `IDEMPOTENCY_CONFLICT` / `IDEMPOTENCY_IN_FLIGHT`，并在同一事务中继续读取该行。SQLite 与 PGLite 覆盖无竞争的两种现存状态；真实 PostgreSQL 双连接覆盖提交与回滚交错。单 Controller 单连接不作为并发格（驱动将事务串行化）。**隔离级别轴**：READ COMMITTED 是缺陷格（败者的 INSERT 被胜者的未提交行阻塞，胜者提交后被唤醒；旧写法得到唯一冲突并使 PostgreSQL 事务中止）；SERIALIZABLE 是**行为不变的邻格**——败者先经 `load` 读取该键，胜者的 `finish`（带 WHERE 的 UPDATE）也读取该键，PostgreSQL 的可串行化冲突检测在 INSERT 与 `ON CONFLICT DO NOTHING` 两种写法下都报 `40001`，`runWithTransactionRetry` 在新事务中重试后读到已提交结果；该格作为不得回归的固定格，**不能**证明修复本身（旧实现同样通过，只有 READ COMMITTED 格在旧实现上失败）。**方言解析轴**：冲突安全路径由 `getSchemaDialect(db).name`（postgres / sqlite）选择，与 MonoSystem 其余方言判定一致；未声明 `schemaDialect` 的驱动按框架默认视为 postgres，用 `schemaDialect` 为 undefined 的 PGLite 覆盖（裸读 `db.schemaDialect?.name` 的实现在该格失败）。MySQL 无 dispatch 事务，保留唯一冲突路径，不是可达格。业务事务（`runInBusinessTransaction`）内的同 key 竞争不在本格覆盖范围内。 | 同 key 的 PostgreSQL 并发首次 claim：旧实现捕获唯一冲突（SQLSTATE `23505`）后在已中止的事务内继续查询，返回 SQLSTATE `25P02`（`current transaction is aborted`），而不是文档约定的 `replayed` / `IDEMPOTENCY_CONFLICT`；`postgresqlConcurrency.spec.ts` + `dispatchIdempotency.spec.ts` |
| 框架持有的顶层事务入口 × 需要 SERIALIZABLE 的计算（entity-retention-serializable-retry 引入） | 框架自己开启的每个顶层存储事务都会通过 `storage.create/update/delete` 产生正常的 mutation 事件并运行下游计算；计算在 READ COMMITTED 下以 `RequireSerializableRetry` 要求升级（data-based Transform 的 update/delete patch、非 `atomic-safe` 的 Custom、entity/relation 全量替换、全量重算）。**入口收敛到一个助手**：事务外的 storage 写（`withAtomicTransaction`）、`handleAsyncReturn`、`maintainEntityRetention`（含 `runAfterSuccessfulDispatch` 自动挂钩）、`cleanupAsyncTasks` 都经 `runInRetryableTransaction`（`src/runtime/frameworkTransaction.ts`）：事务外升级重试，事务内直接在外层事务执行一次、不重试；**v4.11.2 及以前 `maintainEntityRetention` 与 `cleanupAsyncTasks` 直接调用 `runInTransaction`，默认 READ COMMITTED 且不升级**。dispatch 与业务事务各自持有尝试循环（业务事务契约为 fail-fast、不升级），migration 固定 SERIALIZABLE。`frameworkTransactionEntrySites.spec.ts` 把「新增入口必须显式决策」机器化：`src/` 内其余直接调用点（不按文件、按所在函数和次数登记）一律变红。矩阵：入口 × 被删除/修改记录的下游消费者 {无计算消费者（旧 retention 用例全部落在此格）/ 不要求 SERIALIZABLE：Count、Summation、WeightedSummation、Average、Every、Any、`atomic-safe` 的 Custom、经被删关系的属性 Count / **要求 SERIALIZABLE：默认并发的 Custom、data-based Transform 源、被一并删除的关系作为 data-based Transform 源、attributeQuery 穿过框架声明的 `_<property>_task` link 的计算**（`cleanupAsyncTasks` 只有经此才可达）/ 只监听 create 的 event-based Transform（输出是过去 create 事件的事实，不随源行删除）} × 调用上下文 {顶层 / 外层 READ COMMITTED 事务内（只执行一次、原样传播信号）/ 外层 SERIALIZABLE 事务内} × retention 模式 {ttl / cap} × 驱动 {PGLite / **真实 PostgreSQL**}。期望值必须由存活行独立推出（绝对断言），并且矩阵必须同时含要求与不要求 SERIALIZABLE 的消费者，否则无法区分入口是否升级（`entityRetention.spec.ts`、`asyncTaskRetention.spec.ts`、`postgresqlEntityRetention.spec.ts`、`frameworkTransactionEntrySites.spec.ts`）。**维护失败语义轴**（同一行的后续决策）：失败目标 × 位置 {第一个 / 中间} × 调用上下文 {顶层 / 调用方事务内}——顶层时失败目标不阻塞后续目标，全部跑完后抛 `MaintenanceError`（`report` = 已提交的删除，`failures` 按处理顺序），调用方事务内第一个错误原样抛出、后续目标不执行；TTL 批粒度 {一批 / 多批，失败落在后一批}——每批一个事务，已提交的批保留，`report` 计入；隔离级别沿批传递 {首批 READ COMMITTED 失败后升级 / 后续批直接从 SERIALIZABLE 开始}；cap 一次扫描、一个事务；自动挂钩结果 {关闭 / 成功 / 失败} × 路径 {dispatch / 业务事务}——结果写在 `DispatchResponse.entityRetention`，失败记日志，不设置 `error`、不 reject、不改变 `postCommitPhase`。`cleanupAsyncTasks` 同一失败语义（每张 task 表一个事务，不分批：单条 DELETE，常规情况下不运行计算） | 下游应用（Mesh）在 v4.11.1 上的验收：retention 实体是 data-based Transform 的源，每次清理都抛 `RequireSerializableRetry`，按实体循环在该实体处中止，后续实体永不清理；开启自动挂钩时 dispatch 在事实已提交后 reject。修复首版逐处手写升级重试，嵌套调用时做 4 次必然失败的重试（与 `withAtomicTransaction` 的既有语义漂移），评审时发现；评审记录的相邻项（自动挂钩提交后 reject、单个实体失败阻塞后续实体、整个实体一个事务）在后续修复中按上述失败语义处理（复盘：`agentspace/output/entity-retention-serializable-retry-retrospective.md` 第四、五节） |
| setup attach 接受模式 × 库中模型方向 × 超集层 × 驱动（mesh#2826 引入） | attach 的接受判定只有一个入口 `resolveManifestMode`（`src/runtime/setupAcceptance.ts`：exact / declared-compatible / accepted / mismatch），超集校验在 declared-compatible 与 accepted 都运行。**迁移侧的兼容分类**（`classifyMigrationCompatibility`，结果写进 manifest 的 `compatibleFrom` / `compatibility`）是同一行的另一半：迁移类型 {加列（无默认值）/ 加表（含新表上带默认值的属性）/ 已有表上新增约束（unique、non-null）/ 已有 computation 修改（决策 changed vs **unchanged**）/ 状态重映射 / 已有记录上新增依赖应用侧默认值的 fact 属性 / **模型不变的迁移（保留声明）** / 两步兼容迁移（**只声明紧邻的上一个模型，不传递**）} × manifest 来源 {当前迁移 / install / **4.12.x 遗留（无声明字段——严格相等，报错逐字不变）**}；每条不兼容规则至少要有一格只有它能抓。矩阵必须显式决策的格：选项形态 {布尔 / `setup()` / `{}` / `{ install: false }` / `acceptModelHashes: []`——这五格必须与 4.12.0 逐字一致，报错文本用字面量断言 / 非空接受集} × 库中 hash {等于声明（exact，含带接受集）/ 在接受集（accepted）/ 不在（mismatch，报错含实际值与接受集）} × 库中模型相对代码的方向 {**更新（回滚：expand-only 加列、加表，必须启动并读出既有行）** / **更旧（新代码误把旧 hash 当兼容，是超集校验的自然负向格：缺列、缺表、类型不同）**——框架迁移不删列、不改类型，所以负向格只能从这个方向或带外 DDL 构造} × 超集层 {逻辑层（`getStorageBlockingChanges(声明, 库中)` 加 computed 物理位置变更）/ 物理层存在性（加法计划的 create-table / add-column）/ 物理层类型（PostgreSQL `udt_name` 对 `to_regtype`、SQLite 声明文本、MySQL `data_type`）/ 约束对象（与 attach 同一判定，新模型多装的 unique、NonNull 判为不兼容）}，每层至少要有一格只有它能抓（例：目录里有同名列而库中模型没有该属性，只有逻辑层能抓）× `requireSchemaSuperset` {默认 / false（attach 阶段约束核对仍运行，报错不得建议对新库迁移旧代码）} × 驱动 {PGLite / SQLite（不支持 NonNull）/ **真实 PostgreSQL** / MySQL（只能用 install 构造，无 dispatch）}。**无误报是独立格**：覆盖全部列形态的富模型（各基数关系、filtered entity、json / object / collection / boolean / timestamp、Count、Dictionary、StateMachine bound state、交互事件表）在每个驱动上必须通过——误报会阻断生产回滚。样板：`setupAcceptModelHashes.spec.ts`、`migrationDeclaredCompatibility.spec.ts`、`postgresqlMigration.spec.ts` 的 `"PostgreSQL setup acceptModelHashes"` 与 `"PostgreSQL migration-declared compatibility"` | mesh#2826（迁移落库后旧版本 Pod 一律 `Model manifest mismatch`，迁移后拨回、canary 期间旧 Pod 重启、Rollout 自动 abort 全部不可用） |
| 框架内部锁读的列面 × 读者 × 宿主拓扑（mesh#3283 引入） | 计算 handle 在行锁下重读的快照只在 handle 内部消费时，列面必须等于消费集合，不能用 `'*'`：property StateMachine 的 `lockRecord` 重读 = {`id`、bound `currentState` 列、输出属性（`computeValue` 的上一个值）}；data-based Transform update 路径对映射行的 `lockRows` 读 = {`id`、`transformIndex`}。`'*'` 只展开值属性，`lockRecord` 的关联行加锁轮本来就没有可锁的行，所以收窄列面不改变锁集合。**快照外流的读不在此列**：`storage.update` 的前置读（`find record for updating`）供 update 事件的 `oldRecord`（trigger 的 `record` 模式按 `{...oldRecord, ...record}` 匹配、副作用、`storage.listen`）与同行 `computed` 重算使用，消费者是用户代码，列面必须保持完整值属性。矩阵必须显式决策的格：宿主 {实体 / **独立表 relation（n:n）** / **并入端点行的 relation（n:1）**} × 观察面 {SQL 选择列（列名经存储映射解析，不按属性名字符串匹配）/ 转移结果 / `computeValue` 收到的上一个值 / 后续转移读到的当前状态} × 并发 {真实 PostgreSQL 的状态机转移串行化与 Transform 映射行对齐（`postgresqlConcurrency.spec.ts`）}。样板：`eventComputationLockReadColumns.spec.ts` | mesh#3283（移动、删除、恢复文件夹时每个被转移的节点、每个转移的属性整行重读一次，宽列含向量与全文） |
| 更新前快照的列 × 声明入口 | 在独立 `DBSetup` 和 `Controller.setup` 上分别检查普通实体、关系、filtered 重声明及 merged 输入。覆盖默认值、同行 `computed`、计算输出、自然键和 filtered 视图对基表列的重声明。合法声明要对照 SQL 投影、数据库中的原值和事件字段，包含直接更新与同行嵌套更新。 | `tests/storage/oldRecordExclusion.spec.ts`、`excludeFromOldRecord.spec.ts` |
| 更新前快照的列 × 计算消费者 | 分别检查 dataDep 的 match、attributeQuery、事件模式和 ScopedSequence 的作用域。显式列、通配符与关系路径依赖都要覆盖写入 `undefined`。对普通列同值写入断言跳过重算。带 `transfers` 参数的第三方计算在启用与关闭排除时均应能启动。 | `excludeFromOldRecordRouting.spec.ts`、`declarationTabooFuzz.spec.ts` |
| 更新前快照的列 × 事件来源 | 存储更新、全局字典变化触发的宿主更新、迁移接管时生成的更新分别断言 `record`、`oldRecord` 与数据库行。ScopedSequence 在物理基表和 filtered 视图上分别覆盖作用域拒绝、已编号成员、同批退出的成员及无关的非成员。 | `excludedSyntheticOldRecord.spec.ts` |

**正交轴说明（r19 复盘引入）**：数据形态轴与机制轴都长在"响应式数据流"上（mutation → 事件 → 计算）。
底层逻辑原语（`BoolExp.evaluate`、match 求值、算术求值）是数据流的**上游依赖**，不产生 mutation、不进事件流、
不注册监听——所有数据流预言机对它失明。它的正确性契约是**数学事实**（真值表 / 代数律），绝不能由"当前实现怎么跑"
定义。r19 F-1 的教训尤其尖锐：`boolexp.spec.ts` 两处旧测试的注释写明了"实现不传播 inverse"，却把这个错误行为
`expect(...).not.toBe(true)` 固化成绿灯——**测试不是漏写，是替 bug 挡住了所有想修它的人**。写原语测试时必须问：
断言的是语义应该是什么，还是实现现在是什么？

**机制轴说明（r18 复盘引入）**：前七根轴描述"声明的数据形状"，后两根描述"同一声明被哪个机制消费"。
同一个声明面（如 trigger/eventDep 的 `recordName + type`）的**每一个读者都是一根轴**——bug 住在读者之间的
差集里，按特性组织的测试与行覆盖率对此都失明。**路由/订阅类修复的强制清单**：修复某一读者的路由缺陷时，
必须枚举同一声明面的全部读者（数据驱动轨、事件驱动轨、migration 签名、`addSourceMap` 等扩展点）并逐一验证；
能在汇合点收口（共用同一条归一化/校验管线）的优先于逐读者修补。setup 期的死监听不变量
（`ComputationSourceMapManager.assertListenerReachable`）是订阅面的结构性守卫——新增事件生产者/消费者时
它会自动拒绝不可达监听，测试矩阵无需为"监听可达性"逐格铺点。

配套设施：
- `tests/storage/helpers/eventCompleteness.ts` — 事件完备性预言机（数据 diff ⟺ 事件流）、
  INV-3 排他侧唯一、正反查询一致性断言；
- `tests/storage/writePathTopologyMatrix.spec.ts` — 拓扑 × 操作矩阵样板；
- `tests/runtime/symmetricAggregationMatrix.spec.ts` — 对称 × 全聚合、朴素重算预言机样板；
- `tests/storage/symmetricPathMatrix.spec.ts` — 跳数 × 端点形态矩阵样板。

### 整并原则（r17 第四轮补充）

矩阵覆盖某格后，同格的点状旧用例应删除以降低重复维护面，判定标准：
1. 旧用例断言集是矩阵断言的**真子集**（同一代码路径、同等或更弱强度）→ 删；
2. 独有断言（独有声明形态 / 事件契约细节 / 独有格）→ 先迁入矩阵，再删；
3. 删除后必须以变异测试复验（回退 src 至该 bug 修复前，确认矩阵仍变红）。
历史 review-fixes 文件中矩阵未覆盖的缺陷回归（守卫链/Activity/migration 等）不属于重复面，保留。
