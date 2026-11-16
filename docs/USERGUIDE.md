# 个人数据工作台 · 用户操作手册

本手册已按功能模块拆分为多个子文档，每篇独立成篇、配有界面截图与操作步骤。若想先了解系统定位与技术架构，请阅读 [README.md](../README.md)。

---

## 手册目录

| 模块 | 文档 | 适合读者 |
|---|---|---|
| 总览与快速上手 | [USERGUIDE_INDEX.md](USERGUIDE_INDEX.md) | 所有用户 |
| 工作流 | [USERGUIDE_WORKFLOW.md](USERGUIDE_WORKFLOW.md) | 工作流作者 |
| Job 编排 | [USERGUIDE_JOB.md](USERGUIDE_JOB.md) | 工作流作者 |
| 数据模型 | [USERGUIDE_DATAMODEL.md](USERGUIDE_DATAMODEL.md) | 工作流作者、仪表板作者 |
| 资源库 | [USERGUIDE_RESOURCES.md](USERGUIDE_RESOURCES.md) | 工作流作者 |
| 数据连接 | [USERGUIDE_CONNECTIONS.md](USERGUIDE_CONNECTIONS.md) | 管理员、工作流作者 |
| 仪表板（含 AI 图表解读） | [USERGUIDE_DASHBOARD.md](USERGUIDE_DASHBOARD.md) | 仪表板作者、查看者 |
| 数据探索 | [USERGUIDE_EXPLORE.md](USERGUIDE_EXPLORE.md) | 数据分析者 |
| AI 智能体 | [USERGUIDE_AI.md](USERGUIDE_AI.md) | 数据分析者 |
| 系统审计 / 用户 / 设置 | [USERGUIDE_ADMIN.md](USERGUIDE_ADMIN.md) | 管理员 |
| 附录（权限矩阵 / 提示速查） | [USERGUIDE_APPENDIX.md](USERGUIDE_APPENDIX.md) | 所有用户 |

---

## 快速上手：一条最小流水线

如果你是第一次使用，按以下步骤走通一条「数据 → 模型 → 图表」的最小链路，能快速建立对系统的整体认识：

1. **准备数据**：把一份 CSV / Excel 上传到「资源库」（见 [USERGUIDE_RESOURCES.md](USERGUIDE_RESOURCES.md)）。
2. **加载成模型**：进入「数据模型」→ 右上角 `新建模型` → 选择刚才上传的文件，载入为一个模型（见 [USERGUIDE_DATAMODEL.md](USERGUIDE_DATAMODEL.md)）。
3. **做图表**：进入「仪表板」→ `新建仪表板` → 在 `数据` 视图添加数据集（选刚才的模型）→ `插入` → `新建视觉对象` → 拖字段成图（见 [USERGUIDE_DASHBOARD.md](USERGUIDE_DASHBOARD.md)）。
4. **AI 解读**：在图表上右键 → `AI 解读`，让大模型用自然语言总结这张图（见 [USERGUIDE_DASHBOARD.md](USERGUIDE_DASHBOARD.md) 的 7.8 节）。

完成以上四步后，你就掌握了系统最核心的数据流。后续可按需学习「工作流」与「Job 编排」实现自动化，或用「AI 智能体」做自然语言问答。
