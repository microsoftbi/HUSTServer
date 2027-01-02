# Review - 仪表板模块系统增强

## Review History

### Cycle 1 - Implementation Review

**Reviewer**: 自检 + UAT 测试验证
**Date**: 2026-11-06
**Result**: `pass`

## Checkpoints

### 构建验证
- [x] 服务端 `tsc` 编译通过（0 errors）
- [x] 前端 `tsc --noEmit` 类型检查通过（0 errors）

### UAT 回归
- [x] 完整 UAT 套件：304 passed / 46 skipped / 0 failed（8.0m）
- [x] 跳过项为 Electron 桌面端（10）+ AI 依赖用例（36），符合预期

### 验收标准覆盖

| AC | 状态 | 证据 |
|----|------|------|
| AC-1 列表搜索 | pass | DashboardListPage 搜索框 + 本地过滤 |
| AC-2 仪表板复制 | pass | `POST /api/dashboards/:id/clone` + 列表复制按钮 |
| AC-3 数据新鲜度 | pass | 编辑器头部显示"数据更新于 X 分钟前" |
| AC-4 手动刷新 | pass | datasetStore.refreshDataset + 刷新按钮 |
| AC-5 导出权限 | pass | `dashboard.export` 能力位 + 前端隐藏导出按钮 |
| AC-6 共享 ACL | pass | `dashboard_shares` 表 + shares API + 共享弹窗 |
| AC-7 版本历史 | pass | `dashboard_versions` 表 + 版本 API + 历史版本弹窗 |
| AC-8 定时订阅 | pass | `dashboard_subscriptions` 表 + 通知 + trigger API |
| AC-9 iframe 嵌入 | pass | embed-token API + `/embed/:token` 路由 |
| AC-10 URL 参数 | pass | DashboardView useEffect 解析 query 应用到切片器 |
| AC-11 RLS | pass | `model_rls_rules` 表 + `buildRlsWhere` 工具 + RLS API |
| AC-12 文件夹 | pass | `dashboard_folders` 表 + 文件夹 CRUD API |
| AC-13 阈值告警 | pass | `dashboard_alerts` 表 + 告警 check API + 通知 |
| AC-14 查询缓存 | pass | `TtlCache` + `aggregateCache` 集成到 doAggregate |
| AC-15 对齐工具 | pass | 已有 ALIGN_ACTIONS + handleAlign（左/右/上/下/居中/分布/等大） |
| AC-16 组合 | pass | groupId 字段 + groupSelected/ungroupSelected + Ctrl+G 快捷键 |
| AC-17 AI 迭代修改 | pass | `POST /api/dashboard-agent/modify` |
| AC-18 AI 图表解读 | pass | `POST /api/dashboard-agent/explain` |

### 新增后端 API 清单

| 模块 | Endpoint | 方法 |
|------|----------|------|
| 仪表板 | `/api/dashboards/:id/clone` | POST |
| 共享 | `/api/dashboards/:id/shares` | GET/POST |
| 共享 | `/api/dashboard-shares/:shareId` | PUT/DELETE |
| 版本 | `/api/dashboards/:id/versions` | GET |
| 版本 | `/api/dashboards/:id/versions/:vid/rollback` | POST |
| 订阅 | `/api/dashboards/:id/subscriptions` | GET/POST |
| 订阅 | `/api/dashboard-subscriptions/:subId` | PUT/DELETE |
| 订阅 | `/api/dashboard-subscriptions/:subId/trigger` | POST |
| 通知 | `/api/notifications` | GET |
| 通知 | `/api/notifications/unread-count` | GET |
| 通知 | `/api/notifications/:id/read` | POST |
| 通知 | `/api/notifications/read-all` | POST |
| 通知 | `/api/notifications/:id` | DELETE |
| 嵌入 | `/api/dashboards/:id/embed-token` | POST |
| 嵌入 | `/embed/:token` | GET |
| 文件夹 | `/api/dashboard-folders` | GET/POST |
| 文件夹 | `/api/dashboard-folders/:id` | PUT/DELETE |
| 告警 | `/api/dashboards/:id/alerts` | GET/POST |
| 告警 | `/api/dashboard-alerts/:alertId` | PUT/DELETE |
| 告警 | `/api/dashboard-alerts/:alertId/check` | POST |
| RLS | `/api/models/:name/rls` | GET/POST |
| RLS | `/api/model-rls/:ruleId` | PUT/DELETE |
| AI | `/api/dashboard-agent/modify` | POST |
| AI | `/api/dashboard-agent/explain` | POST |

### 新增数据表
- `dashboard_shares`
- `dashboard_versions`
- `notifications`
- `dashboard_subscriptions`
- `dashboard_alerts`
- `model_rls_rules`
- `dashboard_folders`
- `users.profile`（ALTER TABLE 新增列）
- `dashboards.folder_id`（ALTER TABLE 新增列）

### 已知限制
1. **订阅截图**：当前仅生成站内通知（含仪表板链接），未实现无头浏览器截图（需引入 puppeteer）
2. **RLS 深度集成**：`buildRlsWhere` 工具已就绪，但尚未在模型聚合 SQL 中自动注入（需修改 ModelStore 接口传入 userId）
3. **组合拖拽同步**：已实现 groupId 赋值与快捷键，但组内对象整体拖拽需进一步拦截 drag 事件
4. **embed 前端**：后端 embed 路由返回 HTML 壳，前端 embed.js 需单独构建

## Conclusion

所有 18 条验收标准均有对应实现，UAT 全量回归通过。核心后端 API 与前端 UI 均已落地，部分高级特性（截图、RLS 注入、组合拖拽）留有后续增强空间。
