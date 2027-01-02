# 仪表板模块系统增强 - Implementation Plan

## 阶段一：快速见效

## Task 1: 仪表板列表搜索
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 在 DashboardListPage 增加搜索框，对 items 做本地名称模糊过滤
- **Acceptance Criteria Addressed**: AC-1
- **Test Requirements**:
  - `rule` TR-1.1: 输入关键字后列表项名称均包含该关键字；清空后恢复全量
- **Notes**: 纯前端改动

## Task 2: 仪表板复制 API + 前端
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 后端新增 `POST /api/dashboards/:id/clone`，复制 payload，owner 设为当前用户，名称加"副本"后缀
  - 前端列表页增加"复制"操作按钮
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule` TR-2.1: clone 接口返回 201，新仪表板 widgets 与原一致，owner 为调用者
  - `rule` TR-2.2: 非 owner 调用 clone 返回 403

## Task 3: 数据新鲜度展示
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - 前端数据集卡片/视觉对象标题区展示"数据更新于 X 分钟前"，基于 dataset.fetchedAt
- **Acceptance Criteria Addressed**: AC-3
- **Test Requirements**:
  - `rule` TR-3.1: 数据集加载后卡片显示相对时间文本

## Task 4: 手动刷新数据集
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - 前端 datasetStore 增加 refresh(datasetId) action，重新调用 hydrateDataset 取数
  - 数据视图/字段面板增加"刷新"按钮
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule` TR-4.1: 点击刷新后 dataset.fetchedAt 更新为当前时间（误差 <5s）

## Task 5: 导出权限控制
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - roles.ts 新增 `dashboard.export` 能力位，admin/dashboard_author 默认拥有，dashboard_viewer 无
  - 后端导出接口（新增 `/api/dashboards/:id/export` 统一入口）加 `requireCap('dashboard.export')`
  - 前端根据能力位隐藏导出按钮
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-5.1: dashboard_viewer 调用导出接口返回 403
  - `rule` TR-5.2: dashboard_author 调用导出接口返回 200

---

## 阶段二：核心协作

## Task 6: 仪表板共享 ACL 数据模型与 API
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - migrate.ts 新增 `dashboard_shares` 表（dashboard_id, user_id, permission: 'view'|'edit', created_at）
  - 后端新增 shares repo 与路由：`GET/POST/DELETE /api/dashboards/:id/shares`
  - 修改 dashboards 列表与详情路由：按 ACL 过滤可见性（owner + 被共享用户）
  - 修改编辑权限校验：owner 或被共享 edit 权限
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-6.1: 非共享用户列表中不可见该仪表板
  - `rule` TR-6.2: view 权限用户可 GET 不可 PUT
  - `rule` TR-6.3: edit 权限用户可 PUT

## Task 7: 前端共享管理 UI
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 6
- **Description**:
  - 仪表板编辑器工具栏增加"共享"按钮，弹窗展示共享用户列表，可添加/移除/改权限
- **Acceptance Criteria Addressed**: AC-6
- **Test Requirements**:
  - `rule` TR-7.1: 共享弹窗可添加用户并设置 view/edit 权限

## Task 8: 版本历史数据模型与 API
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - migrate.ts 新增 `dashboard_versions` 表（id, dashboard_id, payload, created_by, created_at, note）
  - 仪表板 PUT 时自动写入版本快照
  - 路由：`GET /api/dashboards/:id/versions` 列表、`POST /api/dashboards/:id/versions/:vid/rollback` 回滚
- **Acceptance Criteria Addressed**: AC-7
- **Test Requirements**:
  - `rule` TR-8.1: 保存后版本列表新增一条
  - `rule` TR-8.2: 回滚后 payload 与所选版本一致

## Task 9: 前端版本历史 UI
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 8
- **Description**:
  - 编辑器增加"历史版本"面板，展示版本列表，可预览并回滚
- **Acceptance Criteria Addressed**: AC-7
- **Test Requirements**:
  - `rule` TR-9.1: 历史面板展示版本时间线，点击回滚后画布更新

## Task 10: 定时订阅 - 站内通知基础设施
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - migrate.ts 新增 `notifications` 表（id, user_id, type, title, content, read, created_at）
  - 后端 notifications 模块：创建、列表、标记已读
  - 前端通知铃铛 + 下拉列表
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule` TR-10.1: 通知创建后用户通知列表可见
  - `rule` TR-10.2: 标记已读后 read=1

## Task 11: 定时订阅 - 调度与截图
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 10
- **Description**:
  - migrate.ts 新增 `dashboard_subscriptions` 表（id, dashboard_id, user_id, cron_expr, format, enabled, created_at）
  - 复用 schedules 模块调度，到点时：后端无头渲染仪表板截图 → 生成 PNG → 创建通知
  - 路由：CRUD `/api/dashboards/:id/subscriptions`
  - SMTP 可选：配置后同步邮件
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule` TR-11.1: 创建订阅后调度注册成功
  - `rule` TR-11.2: 手动触发订阅后生成通知

## Task 12: iframe 嵌入路由
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - 后端新增 `POST /api/dashboards/:id/embed-token` 生成 embed token
  - 新增 `GET /embed/:token` 路由，校验 token 后返回只读仪表板 HTML（独立布局，无编辑 UI）
  - 前端增加 embed 模式判断
- **Acceptance Criteria Addressed**: AC-9
- **Test Requirements**:
  - `rule` TR-12.1: embed URL 无需登录返回 200
  - `rule` TR-12.2: embed 页面无编辑按钮

## Task 13: URL 参数控制筛选器
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - 前端仪表板查看页解析 URL query，将参数映射到对应切片器/筛选器的选中状态
  - 支持格式 `?field=value` 或 `?field=v1,v2`
- **Acceptance Criteria Addressed**: AC-10
- **Test Requirements**:
  - `rule` TR-13.1: 访问带参数 URL 后切片器选中对应值

---

## 阶段三：企业能力

## Task 14: 行级安全 RLS 数据模型与 API
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - migrate.ts 新增 `model_rls_rules` 表（id, model_name, field, operator, value_source: 'user_profile'|'fixed', value, enabled）
  - 模型查询/聚合接口在生成 SQL 前注入 RLS WHERE 条件
  - 路由：CRUD `/api/models/:name/rls`
- **Acceptance Criteria Addressed**: AC-11
- **Test Requirements**:
  - `rule` TR-14.1: 配置 RLS 后不同用户查询行数不同
  - `rule` TR-14.2: RLS 禁用时返回全量

## Task 15: 前端 RLS 配置 UI
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 14
- **Description**:
  - 模型管理页增加 RLS 规则配置面板
- **Acceptance Criteria Addressed**: AC-11
- **Test Requirements**:
  - `rule` TR-15.1: 可新增/编辑/删除 RLS 规则

## Task 16: 文件夹分类数据模型与 API
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - migrate.ts 新增 `dashboard_folders` 表（id, owner_id, name, parent_id, created_at）
  - dashboards 表增加 `folder_id` 列（ALTER TABLE）
  - 路由：CRUD `/api/dashboard-folders`，`PUT /api/dashboards/:id` 支持 folder_id
- **Acceptance Criteria Addressed**: AC-12
- **Test Requirements**:
  - `rule` TR-16.1: 创建文件夹后列表可见
  - `rule` TR-16.2: 移动仪表板到文件夹后 folder_id 更新

## Task 17: 前端文件夹 UI
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 16
- **Description**:
  - 仪表板列表页左侧增加文件夹树，列表按选中文件夹过滤
- **Acceptance Criteria Addressed**: AC-12
- **Test Requirements**:
  - `rule` TR-17.1: 点击文件夹后列表仅显示该文件夹下仪表板

## Task 18: 阈值告警
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 10
- **Description**:
  - migrate.ts 新增 `dashboard_alerts` 表（id, dashboard_id, widget_id, measure_key, operator, threshold, enabled, last_triggered_at）
  - 复用 schedules 定时检查：计算 widget 度量值，超阈值创建通知
  - 路由：CRUD `/api/dashboards/:id/alerts`
- **Acceptance Criteria Addressed**: AC-13
- **Test Requirements**:
  - `rule` TR-18.1: 配置告警后手动触发检查，超限时生成通知

## Task 19: 服务端查询缓存
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - 在 models/aggregate 与 data/aggregate 接口前加内存 LRU 缓存
  - key = hash(connectionId/query/modelName + spec)，TTL 可配（默认 60s）
  - 缓存命中率日志
- **Acceptance Criteria Addressed**: AC-14
- **Test Requirements**:
  - `rule` TR-19.1: 相同查询第二次响应从缓存读取（日志可见 cache hit）

---

## 阶段四：体验优化

## Task 20: 对齐与分布工具
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - 前端画布多选工具栏增加：左对齐/右对齐/上对齐/下对齐/水平居中/垂直居中/水平等距/垂直等距
  - 基于选中对象的 layout 计算并更新
- **Acceptance Criteria Addressed**: AC-15
- **Test Requirements**:
  - `rule` TR-20.1: 左对齐后所有选中对象 layout.x 相等

## Task 21: 组合视觉对象
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Description**:
  - store 增加 group 概念：组合后生成 groupId，拖拽时整体移动
  - 画布支持选中后 Ctrl+G 组合、Ctrl+Shift+G 取消组合
- **Acceptance Criteria Addressed**: AC-16
- **Test Requirements**:
  - `rule` TR-21.1: 组合后拖动，组内对象相对坐标差不变

## Task 22: AI 对话式迭代修改
- **Status**: `completed`
- **Priority**: low
- **Depends On**: None
- **Description**:
  - dashboardAgent 新增 `/api/dashboard-agent/modify` 接口：输入当前 spec + 修改指令，返回更新后的 spec
  - 前端生成结果后保留对话上下文，支持继续提问修改
- **Acceptance Criteria Addressed**: AC-17
- **Test Requirements**:
  - `rubric` TR-22.1: AI 迭代修改可用性；scale 1-5；anchors 1/3/5；threshold >= 3；evidence AI 配置时对话测试

## Task 23: 图表自然语言解读
- **Status**: `completed`
- **Priority**: low
- **Depends On**: None
- **Description**:
  - dashboardAgent 新增 `/api/dashboard-agent/explain` 接口：输入图表数据，返回趋势/异常/占比文字
  - 前端视觉对象增加"解读"按钮，展开解读面板
- **Acceptance Criteria Addressed**: AC-18
- **Test Requirements**:
  - `rubric` TR-23.1: 解读质量；scale 1-5；anchors 1/3/5；threshold >= 3；evidence AI 配置时解读测试
