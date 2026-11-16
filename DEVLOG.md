# HUSTServer 开发日报（2026-10-14 ~ 2026-11-01）

按自然日汇总每天完成的功能。内容来自 git 提交记录与工作区未提交改动（`git log` / `git diff`），未写入未完成或未验证的事项。
倒序排列，最新在前。

| 日期 | 当日主题 | 提交数 |
| --- | --- | --- |
| 2026-11-01 | 字段级数据血缘、UAT 自动化测试套件 | 1 |
| 2026-10-31 | 仪表板 AI 智能体、切片器/面板细节完善 | 1 |
| 2026-10-28 | 未保存拦截、X 轴多字段成层与展开下钻、聚合/去重下推 | 2 |
| 2026-10-27 | 主题分离与全屏画布、Electron 桌面版、需求与设计文档 | 2 |
| 2026-10-26 | 仪表板与工作流博客、HANDOFF 更名 | 1 |
| 2026-10-25 | AI 智能体 Text2SQL、数据标签、Alteryx 风格节点补充 | 1 |
| 2026-10-24 | Power BI 视图/插入能力、书签播放、筛选器窗格 | 1 |
| 2026-10-23 | 仪表板 Power BI 设计能力、8 个 Alteryx 风格节点 | 1 |
| 2026-10-22 | 切片器/树状图/分解树、技术博客 | 2 |
| 2026-10-21 | 模型列类型配置、审计日志入模、左侧导航 | 1 |
| 2026-10-19 | 系统审计、数据探索页、Job 导出导入 | 3 |
| 2026-10-17 | 管理员主页看板、Job 日志页、登录日志、模型数据预览 | 11 |
| 2026-10-16 | 仪表板前端、四角色八能力权限、DuckDB 数据模型 | 48 |
| 2026-10-15 | Job 编排（后端 + 前端）、资源与 Schema 管理 | 19 |
| 2026-10-14 | 项目骨架、认证与工作流后端、运调与 SSE、前端页面 | 32 |

10-18、10-20、10-29、10-30 无提交。

---

## 2026-11-01（1 提交）

**字段级数据血缘（确定性图遍历 + LLM 汇总）**
- 新增 `apps/server/src/modules/lineage/{service,routes}.ts`：`POST /api/lineage/trace`，对选中数据模型的字段做确定性逆向追溯。
- 追溯算法：模型→工作流反查（扫描工作流 payload 的 `dataModel.config.modelName`）；工作流内沿 edges 逆序向上，按 21 种节点 kind 调 `mapField`（formula 提取引用列、select 源→别名、join/union 有 selectFields 则精确否则 unresolved、aggregation groupBy 透传、crossTab/transpose 等）；跨工作流以 `outputCsv.path` 建索引，inputCsv 命中路径即跳转到上游工作流的 outputCsv；Job 仅作佐证扫描。
- 智能体聊天意图分流：SQL 循环前先调一次 LLM 判定 `lineage` / `query`，返回 JSON `{intent, field, modelName}`；lineage 走 `traceFieldLineage` + LLM 汇总叙述，query 走原 SQL 流程不变；意图识别或汇总失败均兜底到 query / 纯文本血缘。
- 约束：图遍历用代码（确定性），大模型只做意图识别 + 表达式理解 + 汇总；跨工作流串联以 inputCsv/outputCsv 路径匹配为主。
- 规格与评审：`.trae/specs/data-lineage/{spec,tasks,review}.md`。

**UAT 自动化测试套件**
- 新增 `TEST/UAT/automation/`：Playwright 配置、17 个 spec（auth / connections / explore / workflow-designer / workflow-runs / jobs / models / resources / dashboard-basics / visualizations / filters-slicers-bookmarks / export-theme-readonly / assistant / dashboard-agent / system / desktop / e2e）、seed 数据与截图。
- `TEST/UAT/report/测试报告.md`：UAT 测试报告。

**其他**
- 新增 `apps/server/src/envManager.ts` 环境变量管理；`apps/server/test/helper.ts` 测试辅助。
- `.gitignore` 排除 cookie、duckdb、test-results、UAT 运行时产物。
- 代码已推送到 GitHub `microsoftbi/HUSTServer` main 分支（`7c39626`）。

## 2026-10-31（1 提交）

**仪表板 AI 智能体**
- 服务端新增 `/api/dashboard-agent`：根据描述生成仪表板布局与图表配置（`dashboardAgent/{prompt,schema,service,routes}.ts`）。
- 前端新增 `AgentDashboardDrawer` 抽屉：预览 AI 生成的布局并一键应用到当前仪表板；`useDashboardAgent` hook 管理请求与状态。
- 助手问答返回调试信息，界面可查看下发的模型消息与生成的 SQL。

**切片器 / 面板细节完善**
- 切片器支持相对日期「全部」、日期维度坐标轴与提示使用短日期。
- 修复 Safari/WebKit 下右侧停靠面板按内容宽度撑开导致大片留白，统一改为定宽。
- KPI 扁平卡片横排显示；可视化窗格「参考线/目标带」迁入分析页签并支持搜索。
- 可视化窗格与字段窗格交互优化（`VisualizationsPane`、`FieldsPane`、`SelectionPane`、`BookmarksPane`、`ChartRenderer`）。

**桌面端与文档**
- Electron 打包补充 macOS 图标与局域网访问用途声明。
- 新增 `FDD_DASHBOARD_AGENT.md` 设计文档。

## 2026-10-28（2 提交）

**三个设计界面的未保存更改拦截**
- 新增统一对话框组件（保存并离开 / 不保存离开 / 取消），仪表板编辑器、工作流设计器、Job 编排共用。
- 仪表板编辑器：脏数据比对、返回与预览拦截、`beforeunload` 拦截、未保存徽标。
- 工作流设计器：返回拦截对话框 + `beforeunload`；Job 编排改用统一对话框。

**仪表板层级：X 轴多字段自动成层 + 展开下一级别**
- X 轴井支持多个字段（带层级序号，可移除），拖入多个维度即自动成层，标题自动变为「度量 按 字段A / 字段B」。
- 层级语义收敛到 `axisFields` / `hierarchyFields` / `effectiveDimensions`：完整层级 = X 轴字段 → 钻取井字段；`mode='drill'` 只看当前层，`mode='expand'` 显示 0…level 各层。
- 图上面包屑：上钻、点某层回退、展开下一级别；点柱逐级下钻，多级标签「父 / 子」并用 `dimensionPaths` 保留各层原始值做交叉筛选与高亮。
- 顶层（未下钻）时「上钻」置灰，无可操作项时不再渲染空面包屑。
- 新增 `apps/web/test/hierarchy.test.ts`（7 个用例）。

**聚合与去重下推**
- 服务端新增 `POST /api/data/aggregate`、`POST /api/data/distinct`（SQL Server）与 `POST /api/models/aggregate`（DuckDB 模型库），维度上限 4。
- 查询结果补充 `totalRows`；数据集补充 `fetchedAt` / `rowCount` / `truncated`，前端据此判断是否走服务端下推。
- 切片器与筛选器候选值在截断数据集上改走服务端去重（`usePushedDistinct`），避免候选值缺失。
- 分解树首层分组与根节点合计改用服务端聚合，消除截断数据导致的首层失真。
- `widgetTable`（数据/表格视图）与图表口径对齐：叠加 drill 筛选、`effectiveDimensions`、排序与 Top N。

## 2026-10-27（2 提交）

- 界面主题与画布主题分离；首页审计趋势改为直线图；Job 改为全屏画布。
- 更新锁文件以匹配新增依赖（`@xyflow/react`、`html-to-image`）。
- 新增 Electron 桌面版 `apps/desktop`：主进程、构建/打包脚本、`electron-builder` 配置，根脚本 `desktop:dev` / `desktop:dist`。
- 服务端新增免鉴权 `/api/health` 就绪探测（桌面版轮询后再开窗）。
- 配置调整：前端产物目录可配置（`HUSTSERVER_WEB_DIR`，默认 `apps/web/dist`）；资源库默认迁到数据目录下 `resources`，网页端与桌面版共用。
- 文档：新增 `REQ.md`（需求）、`FDD.md`（详细设计）、`docs/prototypes`（原型），更新 `README.md`、`NOTE.md`。

## 2026-10-26

- 新增仪表板与工作流两篇博客及配套截图。
- `HANDOVER.md` 更名为 `HANDOFF.md`。

## 2026-10-25

- 新增 AI 智能体 Text2SQL 与数据标签。
- 补充 Alteryx 风格工作流节点。

## 2026-10-24

- 复刻 Power BI 视图/插入能力，新增书签播放与筛选器窗格。

## 2026-10-23

- 仪表板补齐 Power BI 设计能力。
- 新增 8 个 Alteryx 风格工作流节点。

## 2026-10-22

- 复刻 Power BI 切片器、树状图与分解树。
- 新增技术博客，记录平台功能与设计取舍。

## 2026-10-21

- 新增数据模型列类型配置与审计日志入模。
- 导航改为左侧导航。

## 2026-10-19

- 新增系统审计，并把登录事件合并到审计列表。
- 新增数据探索页并接入导航。
- Job 支持配置导出与导入。

## 2026-10-17（11 提交）

- 管理员主页看板：数量卡片与新建趋势。
- Job 日志页，接入主页路由与顶部导航。
- 记录登录日志，用户管理中支持查看。
- 仪表板支持只读预览，移除共享功能。
- 数据模型页支持数据预览、透视、新建模型与列统计。
- 控制台 UI 风格统一；保存成功后弹提示；界面显示名改为「私人中台」。
- 修复：连接解密失败不再拖垮整页，改为逐行容错。
- 文档：更新 README、新增用户操作手册、重拍全部截图。

## 2026-10-16（48 提交）

**仪表板前端**
- 设计文档与实施计划；`dashboards` 表、CRUD 接口、SQL 取数 `/api/data/query`。
- 搬运 tinybi 基础层（types/lib/geo）与 UI 基元、`DataTable`；状态存储与取数服务；画布手柄与对齐线。
- 数据源对话框（SQL 连接 / 资源库文件）；列表页与全屏编辑器；导航、首页卡片与路由；编辑器「数据」视图与数据集管理。

**用户角色与权限**
- 四角色八能力常量；`user_roles` 多角色表与老数据回填；能力守卫 `requireCap` 替换内联管理员判断。
- 工作流/Job/连接/仪表板/资源库/schema/data 全部启用能力门禁；前端能力类型与 `RequireCap` 路由守卫，页面按能力渲染。
- 用户管理：右上角按钮弹窗创建用户，新增确认密码校验。

**数据模型（DuckDB）**
- 设计文档与实施计划；模型库路径配置与 `data_models` 表迁移。
- 模型仓储与模型存储服务（staging 原子覆盖 + DuckDB 单写者串行）；engine 新增模型加载模块。
- Job 新增 `load_model` 步骤类型（校验 + 执行 + 模型存储注入）；模型 API 路由；仪表板新增 DuckDB 模型数据源；新增「数据模型」页。

**修复与文档**
- 优雅退出时关闭 DuckDB 连接；staging 覆盖前读取列信息；修复 server 构建。
- 角色权限设计文档、实施计划修正。

## 2026-10-15（19 提交）

- 新增资源与 Schema 管理模块；工作流设计器支持运行预览与输入 Schema 同步。
- Job 编排后端：设计文档与实施计划；四表 + `runs.job_run_id` 幂等迁移；仓储；SQL 步骤执行器（mssql 直连）；顺序执行引擎（abort/continue 失败策略）；8 个 REST 端点与调度联动；scheduler 泛化为通用 cron 注册表；`RunService` 支持 job 触发并按 runId 等待终态；服务启动时起停调度器并完成闭环冒烟。
- Job 前端：类型与主页入口；列表页（人话调度描述、运行入口、删除）；编辑器（步骤编排与调度配置）；运行详情页与路由。
- SQL Server 节点按连接引用并按库表选取，支持连接测试与步骤弹窗编排。
- 文档：README 增加架构章节（分层说明 + Mermaid 架构图 + 技术栈）。

## 2026-10-14（32 提交）

**基础与认证**
- 初始化 pnpm monorepo 骨架与测试链路；配置加载与应用数据目录；SQLite 全量建表迁移与索引。
- bcrypt 密码哈希、用户与会话仓储；认证路由、RBAC 守卫与初始管理员引导；管理员用户管理（增删改查/重置密码/禁用）。

**工作流**
- 工作流 JSON 解析与结构校验；工作流/文件/路径映射仓储与上传存储；运行时路径与连接重映射（PathMapper）。
- 上传/创建/列表/详情/删除与文件绑定路由；连接管理（AES-256-GCM 存取、脱敏、连通性测试）。

**运行与调度**
- vendored HUSTERYX 引擎（事件 sink + 环境变量）；运行仓储与 Recorder（引擎事件落库）；`RunService` 与全局并发队列（含失败重试）；运行路由与 SSE 实时事件。
- 调度时间工具（预设与 Cron 互转）、调度仓储与进程内 Scheduler（node-cron 热更新）、调度路由；运行日志保留期清理；系统设置仓储与管理员设置路由。

**前端**
- 前端骨架（Tailwind / 路由 / API 客户端 / 认证上下文 / 登录页）；工作流列表、上传绑定、详情页；运行详情、调度、连接、用户、设置页与路由。
- Web 版工作流设计器（复用 HUSTERYX）与服务端保存发布接口；服务入口、静态托管与 macOS launchd 常驻脚本。

**修复与文档**
- 修复运行失败被误记为成功的问题，并恢复失败重试。
- README（功能介绍与全页面截图）、需求与实施计划文档。

---

维护方式：每日收尾时在本文件顶部追加一节（日期、主题、功能要点），提交数与明细可用 `git log --date=short` 回溯校对。
