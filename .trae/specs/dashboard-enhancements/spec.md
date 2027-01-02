# 仪表板模块系统增强 - Product Requirements Document

## Overview
- **Summary**: 为仪表板模块分四个阶段实现系统级增强，覆盖协作共享、订阅告警、企业安全、交互体验四大方向。
- **Purpose**: 提升仪表板从"单人制作工具"到"团队协作分析平台"的能力闭环。
- **Target Users**: 仪表板作者（dashboard_author）、仪表板查看者（dashboard_viewer）、管理员（admin）。

## Goals
- 阶段一（快速见效）：复制仪表板、数据新鲜度展示、手动刷新、列表搜索、导出权限控制。
- 阶段二（核心协作）：仪表板共享（按用户 ACL）、版本历史与回滚、定时订阅推送、iframe 嵌入与 URL 参数。
- 阶段三（企业能力）：行级安全（RLS）、文件夹分类、阈值告警、服务端查询缓存。
- 阶段四（体验优化）：对齐/分布工具、组合、AI 对话式迭代修改、图表自然语言解读。

## Non-Goals
- 不实现移动端原生 App（仅响应式布局不在本期）。
- 不实现多维数据库/OLAP 引擎。
- 不实现自定义图表插件市场。
- 阶段二/三的邮件推送暂以"站内通知 + 可配置 SMTP"形式提供，SMTP 未配置时仅站内通知。

## Background & Context
- 现有仪表板路由见 [routes.ts](file:///Users/wadesong/Desktop/TEST/HUSTServer/apps/server/src/modules/dashboards/routes.ts)，仅 CRUD，权限为 `dashboard.view`/`dashboard.edit` + owner 编辑。
- 仪表板对所有 `dashboard.view` 用户可见（历史上 `shared` 列已删除）。
- 数据模型：[repo.ts](file:///Users/wadesong/Desktop/TEST/HUSTServer/apps/server/src/modules/dashboards/repo.ts)，payload 为 JSON 字符串。
- 权限模型：[roles.ts](file:///Users/wadesong/Desktop/TEST/HUSTServer/apps/server/src/modules/users/roles.ts)，4 角色 8 能力位。
- 无邮件基础设施；调度基础设施见 `apps/server/src/modules/schedules/`。
- 审计模块已存在（`apps/server/src/modules/audit/`）。
- 前端图表类型与配置见 [types.ts](file:///Users/wadesong/Desktop/TEST/HUSTServer/apps/web/src/features/dashboard/types.ts)。

## Functional Requirements

### 阶段一：快速见效
- **FR-1.1**: 仪表板列表支持按名称模糊搜索。
- **FR-1.2**: 仪表板支持一键复制（含数据集引用，新仪表板归当前用户）。
- **FR-1.3**: 仪表板查看/编辑页展示数据集"数据更新于 X 时间前"。
- **FR-1.4**: 数据集支持手动刷新（重新取数）。
- **FR-1.5**: 新增 `dashboard.export` 能力位，控制 CSV/PNG/PDF 导出；`dashboard_viewer` 默认无导出权。

### 阶段二：核心协作
- **FR-2.1**: 仪表板支持按用户设置访问权限（查看/编辑），覆盖原有"全可见"逻辑。
- **FR-2.2**: 仪表板保存时自动记录版本快照，可查看历史版本列表并回滚。
- **FR-2.3**: 仪表板支持定时订阅（cron），到点导出 PNG/PDF 并通过站内通知发送；配置 SMTP 时同步邮件。
- **FR-2.4**: 仪表板支持 iframe 嵌入（带 token 鉴权的只读 embed 路由）。
- **FR-2.5**: 仪表板 URL 支持 query 参数预设筛选器/切片器状态。

### 阶段三：企业能力
- **FR-3.1**: 数据模型支持行级安全（RLS）规则，按用户属性过滤行。
- **FR-3.2**: 仪表板支持文件夹分类与移动。
- **FR-3.3**: 仪表板 KPI/度量支持阈值告警，超限时站内通知。
- **FR-3.4**: 服务端对模型/SQL 聚合查询结果做 TTL 缓存（多用户共享）。

### 阶段四：体验优化
- **FR-4.1**: 画布多选视觉对象后支持对齐（左/右/上/下/居中）与等距分布。
- **FR-4.2**: 多选视觉对象支持组合/取消组合，整体移动与缩放。
- **FR-4.3**: AI 智能体支持对话式迭代修改已生成的仪表板。
- **FR-4.4**: 图表支持自然语言解读（趋势/异常/占比文字说明）。

## Non-Functional Requirements
- **NFR-1**: 所有新增 API 遵循现有权限中间件模式（`requireAuth` + `requireCap` + owner/ACL 校验）。
- **NFR-2**: 所有新增数据表在 `migrate.ts` 中用 `CREATE TABLE IF NOT EXISTS` 声明，附索引。
- **NFR-3**: 新增审计事件复用现有 `audit.record`。
- **NFR-4**: 前端改动不破坏现有 UAT 测试（350 条用例全绿）。
- **NFR-5**: 服务端聚合查询缓存不影响数据正确性（TTL 可配，默认 60s）。

## Constraints
- **Technical**: SQLite + better-sqlite3；前端 React + Zustand；AI 依赖 `assistant` 模块的 LLM 调用。
- **Business**: 邮件推送依赖 SMTP 配置，未配置时降级为站内通知。
- **Dependencies**: 阶段二订阅复用 `schedules` 模块；阶段三缓存复用现有 `data`/`models` 聚合接口。

## Assumptions
- 用户可通过 UI 配置 SMTP（复用 `settings` 模块或新增）。
- RLS 规则按数据模型维度配置，表达式为简单字段比较。
- AI 迭代修改复用 `dashboardAgent` 的 prompt 构建能力。

## Acceptance Criteria

### AC-1: 仪表板列表搜索
- **Type**: `rule`
- **Given**: 用户在仪表板列表页
- **When**: 在搜索框输入名称关键字
- **Then**: 列表实时过滤出名称包含关键字的仪表板
- **Pass Condition**: 输入"销售"后仅显示名称含"销售"的仪表板
- **Evidence**: 前端列表页搜索框交互 + 本地过滤

### AC-2: 仪表板复制
- **Type**: `rule`
- **Given**: 用户有 `dashboard.edit` 权限且拥有某仪表板
- **When**: 点击"复制"并确认
- **Then**: 创建新仪表板，名称为原名称+"副本"，payload 与原仪表板一致，owner 为当前用户
- **Pass Condition**: `POST /api/dashboards/:id/clone` 返回 201 且新仪表板 widgets 与原一致
- **Evidence**: API 测试 + UAT 用例

### AC-3: 数据新鲜度展示
- **Type**: `rule`
- **Given**: 仪表板已加载数据集
- **When**: 查看数据视图或视觉对象
- **Then**: 显示"数据更新于 X 分钟前"（基于 `fetchedAt`）
- **Pass Condition**: 数据集卡片展示相对时间
- **Evidence**: 前端 UI 断言

### AC-4: 手动刷新数据集
- **Type**: `rule`
- **Given**: 仪表板编辑器中已加载数据集
- **When**: 点击数据集"刷新"按钮
- **Then**: 重新调用取数接口，`fetchedAt` 更新为当前时间
- **Pass Condition**: 刷新后 `fetchedAt` 接近当前时间
- **Evidence**: 前端交互 + API 调用

### AC-5: 导出权限控制
- **Type**: `rule`
- **Given**: 用户仅有 `dashboard.view` 无 `dashboard.export`
- **When**: 尝试导出 CSV/PNG/PDF
- **Then**: 导出按钮不显示或导出接口返回 403
- **Pass Condition**: `dashboard_viewer` 角色导出接口返回 403
- **Evidence**: API 权限测试

### AC-6: 仪表板共享 ACL
- **Type**: `rule`
- **Given**: 仪表板 owner 设置某用户为"查看"权限
- **When**: 该用户访问仪表板列表与详情
- **Then**: 列表中可见该仪表板，可查看但不可编辑
- **Pass Condition**: 非共享用户不可见；查看权限用户可 GET 不可 PUT
- **Evidence**: 共享 API + 权限测试

### AC-7: 版本历史与回滚
- **Type**: `rule`
- **Given**: 仪表板已保存多次
- **When**: 查看版本历史并选择某版本回滚
- **Then**: 当前 payload 替换为所选版本内容
- **Pass Condition**: 回滚后仪表板内容与所选版本一致
- **Evidence**: 版本 API 测试

### AC-8: 定时订阅
- **Type**: `rule`
- **Given**: 用户为仪表板配置每日 9:00 订阅
- **When**: 到达调度时间
- **Then**: 系统生成仪表板截图并发送站内通知
- **Pass Condition**: 调度触发后通知表有记录
- **Evidence**: 调度集成测试

### AC-9: iframe 嵌入
- **Type**: `rule`
- **Given**: 仪表板生成 embed token
- **When**: 以 embed URL 访问（不带登录 cookie）
- **Then**: 返回只读仪表板页面
- **Pass Condition**: embed 路由返回 200 且不要求登录
- **Evidence**: embed 路由测试

### AC-10: URL 参数控制筛选器
- **Type**: `rule`
- **Given**: 仪表板有 region 切片器
- **When**: 访问 `?region=华东`
- **Then**: region 切片器自动选中"华东"
- **Pass Condition**: 切片器状态与 URL 参数一致
- **Evidence**: 前端路由解析测试

### AC-11: 行级安全 RLS
- **Type**: `rule`
- **Given**: 模型配置 RLS 规则 `region = user.region`
- **When**: 用户查询该模型数据
- **Then**: 仅返回该用户 region 的行
- **Pass Condition**: 不同用户查询同一模型得到不同行数
- **Evidence**: 模型查询 + RLS 测试

### AC-12: 文件夹分类
- **Type**: `rule`
- **Given**: 用户创建文件夹"销售看板"
- **When**: 将仪表板移入该文件夹
- **Then**: 仪表板列表按文件夹分组展示
- **Pass Condition**: 仪表板 folder_id 正确关联
- **Evidence**: 文件夹 API + 列表展示

### AC-13: 阈值告警
- **Type**: `rule`
- **Given**: KPI 配置阈值 > 1000 告警
- **When**: KPI 值超过 1000
- **Then**: 生成站内告警通知
- **Pass Condition**: 告警检查触发后通知表有记录
- **Evidence**: 告警规则测试

### AC-14: 服务端查询缓存
- **Type**: `rule`
- **Given**: 两用户对同一模型做相同聚合查询
- **When**: 第二个用户在 TTL 内查询
- **Then**: 命中缓存，响应时间显著低于首次
- **Pass Condition**: 缓存命中日志可查
- **Evidence**: 缓存集成测试

### AC-15: 对齐与分布工具
- **Type**: `rule`
- **Given**: 画布上选中 3 个视觉对象
- **When**: 点击"左对齐"
- **Then**: 三个对象 x 坐标变为相同
- **Pass Condition**: 对齐后所有选中对象 layout.x 相等
- **Evidence**: 前端交互测试

### AC-16: 组合视觉对象
- **Type**: `rule`
- **Given**: 选中 2 个视觉对象并组合
- **When**: 拖动组合
- **Then**: 两个对象同步移动，相对位置不变
- **Pass Condition**: 移动后两对象相对坐标差不变
- **Evidence**: 前端交互测试

### AC-17: AI 对话式迭代修改
- **Type**: `rubric`
- **Dimension**: AI 迭代修改可用性
- **Scale**: 1-5
- **Anchors**: 1 = 无法迭代；3 = 单轮修改可用；5 = 多轮上下文连贯且修改准确
- **Pass Threshold**: >= 3
- **Evidence**: AI 配置时对话迭代测试

### AC-18: 图表自然语言解读
- **Type**: `rubric`
- **Dimension**: 解读质量
- **Scale**: 1-5
- **Anchors**: 1 = 无解读；3 = 基本趋势描述；5 = 含趋势/异常/占比的完整解读
- **Pass Threshold**: >= 3
- **Evidence**: AI 配置时解读面板测试

## Open Questions
- [ ] SMTP 配置是否复用现有 settings 模块的系统配置？
- [ ] RLS 规则表达式是否需要支持 AND/OR 组合？（本期先单条件）
- [ ] 版本历史保留数量上限？（默认 50 版）
