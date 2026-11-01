# 多环境数据目录切换 实施计划

## 需求

1. 默认数据目录从隐藏的 `~/.hustserver` 改为可见的 `~/hustserver`
2. 其下创建 `DEV/`、`UAT/`、`PRD/` 三个子目录，分别对应开发、测试、生产环境
3. 将当前 `~/.hustserver/` 的数据复制到 `DEV/` 和 `PRD/`
4. 将当前 UAT 数据（`TEST/UAT/automation/.runtime/data/`）复制到 `UAT/`
5. 登录页增加环境下拉选择（DEV/UAT/PRD）
6. 系统根据登录时选择的环境，切换对应的数据目录（metadata.sqlite + models.duckdb + uploads/outputs 等）

## 架构调研结论

**当前设计（单数据目录）：**
- `config.ts` 的 `loadConfig()` 在启动时根据 `HUSTSERVER_DATA_DIR` 确定 `dataDir`，拼出 `dbFile`、`modelDbFile`、`uploadDir` 等
- `index.ts` 启动时打开一个 `better-sqlite3` 连接（`metadata.sqlite`），创建一个 `ModelStore`（DuckDB `models.duckdb`）
- `server.ts` 的 `buildServer({ db, config })` 将单一 `db` 和 `config` 注入所有路由模块
- 各路由模块在 setup 阶段用 `deps.db` 创建 repo（如 `workflowsRepo(deps.db)`），handler 中直接使用
- 会话（sessions 表）存储在同一个 `metadata.sqlite` 中

**核心挑战：**
- 要实现按会话切换数据目录，必须让 `db`、`config`、`modelStore` 变成**按请求**解析（而非启动时固定）
- 会话必须跨环境共享，否则切换环境后会话失效 → 需要独立的共享会话库
- 涉及 15 个路由模块、82 处 `deps.db`/`deps.config`/`deps.modelStore` 引用

**方案：请求级环境上下文（Env Context）**
- 共享会话库 `~/hustserver/sessions.sqlite`，session 行记录 `environment` 字段
- `EnvManager` 按环境缓存 `db`、`config`、`modelStore`、`runService`、`jobService`，惰性初始化（首次访问时 open DB + migrate）
- `requireAuth` 守卫从 session 读取环境，解析出该环境的完整上下文，挂到 `req.env`
- 所有路由 handler 改用 `req.env.db` / `req.env.config` / `req.env.modelStore` 等

## 目录结构

```
~/hustserver/
├── sessions.sqlite          # 共享会话库（跨环境）
├── DEV/                     # 开发环境（来自 ~/.hustserver）
│   ├── metadata.sqlite
│   ├── models.duckdb
│   ├── uploads/
│   ├── outputs/
│   ├── resources/
│   └── spill/
├── UAT/                     # 测试环境（来自 .runtime/data）
│   └── ...
└── PRD/                     # 生产环境（来自 ~/.hustserver）
    └── ...
```

## 文件与模块改动

### 1. 配置层
- `apps/server/src/config.ts`：
  - 默认 `dataDir` 从 `~/.hustserver` 改为 `~/hustserver`
  - 新增 `ENVIRONMENTS = ['DEV', 'UAT', 'PRD']` 常量
  - 新增 `envDataDir(env)` 函数：`~/hustserver/{env}`
  - 新增 `sessionsDbFile`：`~/hustserver/sessions.sqlite`
  - 新增 `envConfig(env)`：基于 `~/hustserver/{env}` 生成完整 `AppConfig`

- `packages/engine/src/config.ts`：
  - 默认 `APP_DATA_DIR` 从 `~/.hustserver` 改为 `~/hustserver`（保持引擎与服务端一致）

### 2. 环境管理器（新增）
- `apps/server/src/envManager.ts`（新文件）：
  - 管理共享会话库 `sessionsDb`
  - 按 env 缓存：`db`（metadata.sqlite）、`config`、`modelStore`、`runService`、`jobService`
  - `getEnvContext(env)` → `{ environment, db, config, modelStore, runService, jobService }`
  - 惰性初始化：首次访问某 env 时 `openDatabase` + `migrate` + `createModelStore`
  - `closeAll()`：优雅退出时关闭所有连接

### 3. 会话层
- `apps/server/src/modules/auth/sessions.ts`：
  - `SessionRow` 增加 `environment: string` 字段
  - `sessionsRepo` 改为接收共享会话库 `sessionsDb`
  - `create(userId, ttlMs, environment)` 写入 environment
  - `findValid` 返回包含 environment 的行
  - 迁移：sessions 表增加 `environment` 列（在共享库建表时包含）

### 4. 认证层
- `apps/server/src/modules/auth/routes.ts`：
  - `POST /api/auth/login` 接收 `environment` 参数，校验为 DEV/UAT/PRD
  - 用该 env 的 `usersRepo` 校验用户名密码（而非固定 db）
  - 创建 session 时写入 environment
  - 返回值增加 `environment` 字段
- `apps/server/src/plugins/guards.ts`：
  - `requireAuth` 从 session 读取 environment
  - 调用 `envManager.getEnvContext(environment)` 获取该环境的 db/config/modelStore
  - 用该 env 的 `usersRepo` 查找用户、计算角色权限
  - 将 `{ environment, db, config, modelStore, runService, jobService }` 挂到 `req.env`
  - FastifyRequest 类型增加 `env?: EnvContext` 声明

### 5. 路由层（15 个模块）
所有路由 handler 从 `deps.db`/`deps.config`/`deps.modelStore` 改为 `req.env.db`/`req.env.config`/`req.env.modelStore`：

- `modules/auth/routes.ts`：登录用 env 上下文
- `modules/users/routes.ts`
- `modules/workflows/routes.ts`
- `modules/connections/routes.ts`
- `modules/dashboards/routes.ts`
- `modules/data/routes.ts`
- `modules/models/routes.ts`
- `modules/runs/routes.ts`：用 `req.env.runService`、`req.env.db`
- `modules/jobs/routes.ts`：用 `req.env.jobService`、`req.env.db`
- `modules/schedules/routes.ts`
- `modules/resources/routes.ts`：用 `req.env.config` 的 uploadDir/resourceDir
- `modules/settings/routes.ts`
- `modules/schema/routes.ts`
- `modules/assistant/routes.ts`
- `modules/dashboardAgent/routes.ts`
- `modules/overview/routes.ts`
- `modules/audit/routes.ts`
- `modules/explore/routes.ts`

**改动模式**：setup 阶段不再用 `deps.db` 创建 repo，改为在每个 handler 内用 `req.env.db` 创建。例如：
```ts
// 之前
const workflows = workflowsRepo(deps.db);
app.get('/', async (req) => workflows.list());

// 之后
app.get('/', { preHandler: guard }, async (req) => {
  const workflows = workflowsRepo(req.env.db);
  return workflows.list();
});
```

### 6. 服务端入口
- `apps/server/src/server.ts`：
  - `buildServer` 接收 `envManager` 而非 `db`/`config`
  - 路由 deps 改为传 `envManager` + `sessions`（共享会话 repo）
  - 调度器：遍历所有环境同步 schedules/jobs，触发时用对应 env 的 runService/jobService
- `apps/server/src/index.ts`：
  - 启动时创建 `EnvManager`（初始化共享会话库）
  - 确保 `~/hustserver` 及 DEV/UAT/PRD 子目录存在
  - `buildServer({ envManager, logger: true })`
  - 优雅退出时调用 `envManager.closeAll()`

### 7. 前端
- `apps/web/src/pages/LoginPage.tsx`：
  - 增加环境下拉选择（DEV/UAT/PRD），默认选中上次选择（localStorage）
  - 提交时将 `environment` 传给 `login`
- `apps/web/src/auth.tsx`：
  - `login(username, password, environment)` 调用 `/api/auth/login` 时带上 environment
  - `SessionUser` 类型增加 `environment`
- `apps/web/src/api.ts`（如需要）：更新类型

## 实施步骤（依赖顺序）

1. **数据目录改造**：创建 `~/hustserver/`、`DEV/`、`UAT/`、`PRD/`；复制 `~/.hustserver/*` → `DEV/` 和 `PRD/`；复制 `.runtime/data/*` → `UAT/`
2. **引擎默认目录**：`packages/engine/src/config.ts` 改默认 `APP_DATA_DIR` 为 `~/hustserver`
3. **服务端配置**：`config.ts` 增加 env 常量、`envDataDir`、`sessionsDbFile`、`envConfig`；默认 dataDir 改 `~/hustserver`
4. **EnvManager**：新增 `envManager.ts`，实现 per-env 资源缓存与惰性初始化
5. **共享会话**：`sessions.ts` 改造为共享库 + environment 字段
6. **认证 & 守卫**：`auth/routes.ts` 登录接收 environment；`guards.ts` 解析 env 上下文挂到 `req.env`
7. **路由改造**：逐个修改 15 个路由模块，handler 内改用 `req.env.*`
8. **服务端入口**：`server.ts` + `index.ts` 接入 EnvManager
9. **前端**：登录页环境下拉 + auth 传参
10. **构建验证**：`pnpm build` 编译通过；启动服务器验证三环境切换

## 依赖与注意事项

- **会话与用户分离**：会话存在共享库，用户存在各环境自己的 metadata.sqlite。登录时先用选定环境的 users 校验，再创建共享 session
- **调度器**：schedules/jobs 存在各环境 DB 中，调度器需遍历所有环境同步；触发时用对应 env 的 runService。简化处理：调度器遍历 `ENVIRONMENTS`，每个 env 独立 sync
- **引擎数据目录**：引擎 `config.ts` 也读 `HUSTSERVER_DATA_DIR`。由于 per-env 的 dataDir 不同，需要确保引擎执行工作流时使用正确 env 的目录。`envConfig(env)` 返回的 config 中 dataDir 是 env 子目录，runService 创建引擎时传入该 config
- **资源目录**：`resourceDir` 默认在 dataDir 内，各环境独立
- **better-sqlite3 连接缓存**：每个 env 保持一个长连接，不随请求开闭；WAL 模式
- **DuckDB 单写者**：每个 env 的 modelStore 有独立的 semaphore(1)
- **UAT 自动化脚本**：`start-server.mjs` 仍设置 `HUSTSERVER_DATA_DIR`，需确认它指向 `~/hustserver/UAT` 或保持兼容

## 验证

1. `pnpm --filter @hustserver/server build` 编译无 TS 错误
2. 启动服务器，登录页出现 DEV/UAT/PRD 下拉
3. 用 DEV 登录，可见 DEV 的工作流（HR + Sales 两个）
4. 退出后用 UAT 登录，可见 UAT 的种子工作流
5. 用 PRD 登录，可见与 DEV 相同的数据（因为都复制自 ~/.hustserver）
6. 在某环境创建工作流，切换到另一环境不可见（数据隔离）
7. 运行工作流，输出文件落到对应环境的 `outputs/` 目录

## 风险

- **路由改动量大**：15 个模块 82 处引用，需逐一仔细修改，避免遗漏。处理：逐个文件改，改完编译验证
- **调度器跨环境**：定时任务触发时需正确路由到对应 env。处理：调度记录 env 信息，触发时查 env 上下文
- **引擎运行时数据目录**：工作流运行时引擎需要知道用哪个 env 的 outputs/uploads。处理：runService 从 env config 传入正确路径
- **向后兼容**：旧的 `~/.hustserver` 不再使用，但保留不删除。新环境自动从 `~/hustserver/{env}` 读取
