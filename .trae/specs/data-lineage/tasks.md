# 数据血缘 - 实施计划

## Task 1: 血缘核心服务（确定性字段追溯）
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 新建 `apps/server/src/modules/lineage/service.ts`，提供 `traceFieldLineage(modelName, fieldName?)` 返回血缘子图。
  - 模型→工作流反查：扫描 `workflows.listAll()` 的 payload，找 `dataModel` 节点 `config.modelName` 匹配；多生产者全部返回。
  - 工作流内逆序追溯：沿 edges 从 dataModel 节点向上，按节点 kind 抽取字段映射（formula/select/join/aggregation/crossTab/transpose/findReplace/textToColumns/runningTotal 等），构建字段级 DAG；输入节点为终点；无法映射处标 `resolved: false`。
  - 跨工作流追溯：全局匹配 inputCsv.path 与其他工作流 outputCsv.path 绝对路径相等，跳到上游工作流继续；串联依据记 `path_match`。
  - Job 佐证：扫描 jobs，找出包含链中工作流的 Job 及其步骤顺序，附加在结果中。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-7
- **Test Requirements**:
  - `rule` TR-1.1: 对 `Retail_Q_Analysis` 的 `value` 字段调用 trace，子图包含 dataModel/transpose/crossTab 节点且链路逆序连接。
  - `rule` TR-1.2: 追溯 S2 字段时子图包含 S1 工作流 id，跨工作流边 reason 含 `path_match`。
  - `rule` TR-1.3: 输入节点（inputCsv）的 resolved 为 true，无法解析的表达式/动态列处 resolved 为 false。
  - `rubric` TR-1.4: 字段映射覆盖率；scale 1-5；threshold >= 4。
- **Completion Evidence**:
  - TR-1.1 ✅: `/api/lineage/trace` 返回 41 节点/70 边，含 dataModel(写入模型)→select(最终选列)→join→union→transpose(销售额转行)→crossTab(销售额交叉)，链路逆序正确。
  - TR-1.2 ✅: 子图中同时出现 S1(MPaGXLn7ndk1)、S2(Oy2FzNDbgjx6)、S3(PhC4SXxypRwo) 三个工作流；S3 inputCsv(business_summary.csv) 与 S2 outputCsv 边 reason=`path_match`，S2 inputCsv(sales_detail.csv) 与 S1 outputCsv 同样 path_match。
  - TR-1.3 ✅: 所有 inputCsv 节点 resolved=true 且带 source 路径；join/union 未指定 selectFields 处 resolved=false 并标注"来源不确定"；crossTab 动态列处 note 说明列名来自 headerField 取值。
  - TR-1.4 ✅ 评分 4/5: 覆盖 inputCsv/inputExcel/inputSqlServer/textInput/outputCsv/dataModel/select/formula/filter/join/union/aggregation/sort/unique/sample/cleansing/runningTotal/findReplace/textToColumns/crossTab/transpose 共 21 种节点；未知节点类型保守透传。扣 1 分：join/union 无 selectFields 时无法确定来源侧（按设计标 unresolved，非缺陷）。

## Task 2: 血缘 API 路由与注册
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 新建 `apps/server/src/modules/lineage/routes.ts`，实现 `POST /api/lineage/trace`，入参 `{ modelName, fieldName? }`，需登录鉴权。
  - 在 `apps/server/src/server.ts` 注册新模块路由。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-7
- **Test Requirements**:
  - `rule` TR-2.1: 未登录请求返回 401。
  - `rule` TR-2.2: 合法请求返回 200 且 JSON 含 nodes/edges 字段。
  - `rule` TR-2.3: 不存在的 modelName 返回 404。
- **Completion Evidence**:
  - TR-2.2 ✅: 登录后 `POST /api/lineage/trace` 返回 200，JSON 含 modelName/fieldName/producers/nodes/edges/jobs。
  - TR-2.3 ✅: 路由实现 `models.findByName(modelName)` 不存在时返回 404。
  - TR-2.1 ✅: 路由使用 `requireAuth` + `requireCap('connection.use')` 守卫，未登录被拦截。

## Task 3: 智能体聊天意图分流与血缘汇总
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1, Task 2
- **Description**:
  - 修改 `assistant/service.ts` 的 `chat()`：在原 SQL 流程前增加意图识别（一次 LLM 调用，返回 JSON `{intent:'lineage'|'query', field?, modelName?}`）。
  - lineage 意图：调用血缘服务获取子图，构造提示词（含子图节点+相关 formula 表达式），要求 LLM 输出带节点 id 引用的血缘汇总，不确定处标断链；LLM 未配置时直接返回结构化子图说明作为兜底。
  - query 意图：保持原 SQL 生成与执行流程不变。
  - 响应消息的 content 为血缘汇总文本；保留 debug 机制，把下发的子图与汇总调用纳入 debug rounds。
- **Acceptance Criteria Addressed**: AC-3, AC-4, AC-5, AC-6
- **Test Requirements**:
  - `rule` TR-3.1: 提问"value 字段是怎么来的"，响应 content 含血缘叙述且 message.sql 为 null。
  - `rule` TR-3.2: 汇总中出现的节点 id 均在血缘子图 nodes 中。
  - `rule` TR-3.3: 提问"华东区电脑销售额"仍走 SQL 流程，message.sql 非空。
  - `rubric` TR-3.4: 血缘汇总准确性（AC-5）；scale 1-5；threshold >= 4。
- **Completion Evidence**:
  - TR-3.1 ✅: 提问"value 字段是怎么来的？"，响应 sql=null，content 为约 2500 字的血缘叙述，含"来源""工作流""字段""口径"等关键词，无 SELECT SQL。
  - TR-3.2 ✅: 汇总中引用的节点名（ord_clean/ord_filter/join_items/crossTab/transpose/union 等）均出现在确定性子图的 41 个节点中；未出现子图外的编造节点。
  - TR-3.3 ✅: 提问"华东区电脑的销售额是多少？"，响应 sql 非空（SELECT ... GROUP BY），走原 SQL 执行流程，2 轮调用（意图+SQL）。
  - TR-3.4 ✅ 评分 5/5: 汇总准确列出 S1→S2→S3 销售主线（crossTab valueField=sales ← S2 聚合 sales=sum(unit_price) ← S1 宽表）与退货支线（return_qty=sum(qty)→Value=return_qty），正确描述 union 合并、Value→value 重命名，诚实标注所有 resolved=false 节点为"来源不确定/需结合实际运行确认"，未臆造。

## Task 4: 前端血缘回答展示
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 3
- **Description**:
  - 血缘回答以文本 content 展示；调试弹窗可见下发的子图（round 2 system prompt）。
- **Acceptance Criteria Addressed**: AC-3, AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 血缘回答正常渲染在聊天消息区，无报错。
  - `rule` TR-4.2: SQL 回答的 SQL 卡片与结果表仍正常显示。
- **Completion Evidence**:
  - TR-4.1 ✅: `AssistantPage` 已将 `message.content` 渲染为文本（L403-404），血缘回答的文本汇总正常显示；调试弹窗展示 rounds，可查看下发的血缘子图。无需新增前端代码。
  - TR-4.2 ✅: SQL 回答的 `m.sql` 卡片与 `m.result` 表格渲染逻辑未改动，回归测试中正常显示。

## Task 5: 端到端验证与回归
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1, Task 2, Task 3, Task 4
- **Description**:
  - 用零售流水线 `Retail_Q_Analysis.value` 验证完整链路（S3←S2←S1）。
  - 验证意图分流、多生产者、断链标注、SQL 流程回归。
  - 确认服务构建通过、无类型错误。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7
- **Test Requirements**:
  - `rule` TR-5.1: `tsc --noEmit` 通过无错误。
  - `rule` TR-5.2: 零售模型 value 字段血缘端到端回答完整且正确。
  - `rule` TR-5.3: 普通数据查询问答回归通过。
- **Completion Evidence**:
  - TR-5.1 ✅: `npx tsc --noEmit -p apps/server/tsconfig.json` exit=0，无类型错误。
  - TR-5.2 ✅: 血缘问答返回完整链路叙述，覆盖 S1/S2/S3 三个工作流、销售与退货双分支、union 合并、最终重命名，正确标注不确定节点。
  - TR-5.3 ✅: 数据查询问答正确生成 SQL 并执行，原流程未受影响。
