# 数据血缘（Data Lineage）智能问答 - 产品需求文档

## Overview
- **Summary**: 在 AI 智能体聊天对话框中，为用户提供"字段级数据血缘"问答能力。用户选择一个数据模型后，询问某字段（如 `value`）的来源时，系统确定性地追溯字段在工作流内、跨工作流（含 Job 编排）的完整血缘链路，再由大模型生成人类可读的血缘汇总。
- **Purpose**: 让数据消费者能以自然语言理解数据资产的来龙去脉，降低定位字段来源、排查指标口径的成本；同时避免把图遍历这类确定性逻辑交给大模型而产生幻觉。
- **Target Users**: 数据分析师、业务运营、开发运维（使用 HUSTServer AI 智能体的注册用户）。

## Goals
- 在 AI 聊天中识别"血缘类"提问，并返回该字段从源数据到目标模型的完整血缘叙述。
- 单工作流内的字段血缘由代码**确定性**反推（基于节点 config 与 edges DAG），不依赖大模型。
- 跨工作流的串联以 **inputCsv/outputCsv 绝对路径匹配**为主判据，Job 编排仅作顺序与佐证。
- 大模型仅负责：意图识别+字段消歧、解析 formula 表达式引用的源列、最终人类可读汇总。
- 血缘回答标注"按当前工作流定义"，并能处理多生产者歧义、动态列等边界。

## Non-Goals
- 不做运行时（run-time）数据履历追溯——系统不保存"哪次运行产出当前数据"，血缘反映当前定义。
- 不新增持久化的血缘表（`lineage_nodes/edges`）；血缘在请求时即时计算。
- 不改动工作流引擎的执行逻辑与节点语义。
- 不做前端血缘可视化图谱（v1 以文本汇总 + 结构化 JSON 展示为主）。
- 不修改现有模型的 `source_ref` 结构（v1 通过扫描工作流 payload 反查，后续可优化）。

## Background & Context
- 现有 AI 智能体（`apps/server/src/modules/assistant/service.ts`）仅支持"自然语言 → 只读 SQL"，无 tools/function calling，单次 `/chat/completions` JSON 契约。
- 工作流节点 config 对字段输入输出有显式声明（formula、select、join、aggregation、crossTab、transpose 等），配合 edges DAG 可确定性反推字段血缘。
- 模型 `data_models.source_ref` 对工作流产出仅存 `{parquetPath}`（临时文件），无 workflowId，需扫描工作流 payload 找 `dataModel.config.modelName` 匹配。
- 工作流间数据传递依赖 CSV 绝对路径约定（outputCsv.path = 另一个工作流 inputCsv.path）；Job 的 `job_steps` 只记步骤顺序与 workflowId，不记数据依赖边。
- 现有零售流水线（S1 销售明细宽表 → S2 经营指标聚合 → S3 退货库存交叉建模）可作为验证样例，最终模型 `Retail_Q_Analysis` 含字段 `value`。

## Functional Requirements
- **FR-1**: 提供 `POST /api/lineage/trace` 接口，入参 `{ modelName, fieldName? }`，返回该字段（或模型全部字段）的确定性血缘子图 JSON。
- **FR-2**: 血缘追溯从目标模型的 `dataModel` 节点出发，沿工作流 edges 逆序遍历，依据各节点 config 的字段映射规则构建字段级 DAG，直到命中输入节点（inputCsv / SQL Server）或断链。
- **FR-3**: 跨工作流追溯：以 inputCsv.path 与其他工作流 outputCsv.path 的绝对路径相等作为串联判据，向上游工作流继续追溯；Job 信息（步骤顺序、Job 名称）作为佐证一并返回。
- **FR-4**: AI 聊天入口增加意图分流：一次 LLM 调用返回 `{ intent: 'lineage'|'query', field?, modelName? }` JSON；血缘意图走 FR-2/FR-3 追溯，查询意图保持原 SQL 流程。
- **FR-5**: 血缘问答将"已收敛的血缘子图 + 相关 formula 表达式"作为上下文发给大模型，要求其输出带节点引用的血缘汇总；大模型无法确定时必须明确标注断链，禁止编造。
- **FR-6**: 多生产者（同名模型被多个工作流/Job 产出）时，列出全部候选，让大模型/用户选择或全部展示。
- **FR-7**: 现有 SQL 查询问答行为、接口契约、会话机制保持不变。

## Non-Functional Requirements
- **NFR-1**: 单字段血缘追溯（不含 LLM）P95 < 3s（工作流数量级 < 100 时）。
- **NFR-2**: 血缘问答端到端响应时间不超过现有单次 LLM 调用的 2 倍（即 ≤ 120s，含一次意图 + 一次汇总调用）。
- **NFR-3**: 血缘子图作为提示词上下文时，token 量可控（仅传相关节点与公式，不传整个工作流）。
- **NFR-4**: 实现不引入新的第三方依赖。

## Constraints
- **Technical**: 沿用 OpenAI 兼容单次 JSON 契约，不引入 function calling；服务端完成全部检索后再调用 LLM；服务端 TypeScript + better-sqlite3。
- **Business**: 仅对当前环境（DEV/UAT/PRD）的工作流与模型生效；跨环境不追溯。
- **Dependencies**: 依赖 `workflows.listAll()`、`jobs.listAll/listNodes/listEdges`、模型列表 API；依赖大模型 API 已配置。

## Assumptions
- 工作流 payload 的 JSON 结构稳定（nodes[].kind/config、edges[].source/target）。
- 跨工作流串联使用绝对路径，且路径字符串完全相等（不做归一化/相对路径解析）。
- 大模型能遵守"只引用提供的节点 id，不确定则标注断链"的输出约束。

## Acceptance Criteria

### AC-1: 单工作流字段血缘确定性追溯
- **Type**: `rule`
- **Given**: 存在工作流 S3 含 `dataModel(Retail_Q_Analysis)`，其上游经 `transpose → crossTab(valueField=...)`
- **When**: 调用 `POST /api/lineage/trace` 入参 `{ modelName: 'Retail_Q_Analysis', fieldName: 'value' }`
- **Then**: 返回的血缘子图中包含 dataModel 节点、其上游 transpose、crossTab 节点，且 `value` 字段在各节点的来源映射正确可达
- **Pass Condition**: 子图包含 ≥ 3 个节点，且链路从 dataModel 逆序连接到 crossTab
- **Evidence**: API 响应 JSON 的 nodes/edges 字段

### AC-2: 跨工作流路径匹配追溯
- **Type**: `rule`
- **Given**: S1 的 outputCsv 写入 `sales_detail.csv`，S2 的 inputCsv 读取同一路径
- **When**: 追溯 S2 中某字段的上游
- **Then**: 血缘链能跳到 S1，并继续追溯到 S1 的输入节点
- **Pass Condition**: 返回子图中出现 S1 的工作流 id，且串联依据为 path 相等
- **Evidence**: 子图 nodes 中存在两个不同 workflowId，且 edge 的 reason 含 `path_match`

### AC-3: 聊天意图分流
- **Type**: `rule`
- **Given**: 用户在智能体选择模型 `Retail_Q_Analysis`，提问"value 字段是怎么来的"
- **When**: 发送聊天请求
- **Then**: 系统将其识别为 lineage 意图并返回血缘汇总，而非 SQL 查询结果
- **Pass Condition**: 响应消息 content 包含血缘叙述（含"来源"/"工作流"/"字段"等关键词），不含生成的 SELECT SQL
- **Evidence**: `/api/assistant/chat` 响应 message.content

### AC-4: 血缘汇总基于真实子图（防幻觉）
- **Type**: `rule`
- **Given**: 血缘问答返回的汇总
- **When**: 检查汇总中提到的节点/字段
- **Then**: 汇总中引用的所有工作流节点 id 与字段名均出现在确定性追溯出的子图中
- **Pass Condition**: 汇总中的节点 id 集合 ⊆ 子图 nodes 的 id 集合
- **Evidence**: 对比 debug 中下发的子图与模型返回文本

### AC-5: 血缘回答质量
- **Type**: `rubric`
- **Dimension**: 血缘汇总的准确性与可读性
- **Scale**: 1-5
- **Anchors**: 1 = 完全编造或与子图不符；3 = 链路大致正确但遗漏关键变换节点；5 = 准确列出从源到目标的每一步变换，字段名与表达式引用正确
- **Pass Threshold**: >= 4
- **Evidence**: 以 `Retail_Q_Analysis.value` 为例人工核对汇总与实际工作流定义

### AC-6: 现有 SQL 问答不受影响
- **Type**: `rule`
- **Given**: 用户提问"华东区电脑销售额是多少"
- **When**: 发送聊天请求
- **Then**: 仍走原 SQL 流程，返回生成的 SQL 与查询结果
- **Pass Condition**: 响应 message.sql 非空，result 非空
- **Evidence**: `/api/assistant/chat` 响应

### AC-7: 断链与多生产者处理
- **Type**: `rule`
- **Given**: 某字段血缘在某节点无法确定来源，或同名模型有多个生产者
- **When**: 追溯该字段
- **Then**: 子图在断链处明确标注 `unresolved`，多生产者时列出全部候选工作流
- **Pass Condition**: 断链节点带 `resolved: false` 标记；多生产者时返回数组长度 > 1
- **Evidence**: 追溯结果 JSON 的 resolved 字段与 producers 数组

## Open Questions
- [ ] 大模型未配置时，血缘问答是否返回结构化子图 JSON（无汇总）作为兜底？（倾向：是）
- [ ] 是否需要在前端以折叠卡片展示结构化血缘子图，还是仅文本汇总？（v1 倾向：文本汇总 + 可选展开原始子图）
