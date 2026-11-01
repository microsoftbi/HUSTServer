# 数据血缘 - 独立评审

## 检查点

- [ ] CP-R1: 血缘 API 能追溯 Retail_Q_Analysis.value 跨 S3/S2/S1 三工作流链路
  - **Type**: `rule`
  - **Covers**: AC-1, AC-2
  - **Evidence**: Pending

- [ ] CP-R2: 跨工作流串联以 inputCsv/outputCsv 路径匹配为依据
  - **Type**: `rule`
  - **Covers**: AC-2
  - **Evidence**: Pending

- [ ] CP-R3: 血缘问答正确分流并返回血缘汇总（sql=null，content 含血缘叙述）
  - **Type**: `rule`
  - **Covers**: AC-3
  - **Evidence**: Pending

- [ ] CP-R4: 血缘汇总中引用的节点均来自确定性子图，无幻觉
  - **Type**: `rule`
  - **Covers**: AC-4
  - **Evidence**: Pending

- [ ] CP-U1: 血缘汇总准确性与可读性
  - **Type**: `rubric`
  - **Covers**: AC-5
  - **Scale**: 1-5
  - **Anchors**: 1 = 完全编造或与子图不符；3 = 链路大致正确但遗漏关键变换节点；5 = 准确列出从源到目标的每一步变换，字段名与表达式引用正确
  - **Pass Threshold**: >= 4
  - **Evidence**: Pending

- [ ] CP-R5: 普通数据查询问答回归不受影响
  - **Type**: `rule`
  - **Covers**: AC-6
  - **Evidence**: Pending

- [ ] CP-R6: 断链处标 resolved=false，多生产者列出全部候选
  - **Type**: `rule`
  - **Covers**: AC-7
  - **Evidence**: Pending

- [ ] CP-R7: 服务 TypeScript 构建通过
  - **Type**: `rule`
  - **Covers**: 全部 AC（工程质量）
  - **Evidence**: Pending

## Review History

### Review R1
- **Result**: `pass`
- **Evidence**: 独立评审（只读，未改代码）逐项验证：
  - CP-R7 ✅ `tsc --noEmit` exit=0 无类型错误
  - CP-R1 ✅ `/api/lineage/trace` 返回 41 节点/70 边，含 S1(MPaGXLn7ndk1)/S2(Oy2FzNDbgjx6)/S3(PhC4SXxypRwo) 三工作流
  - CP-R2 ✅ 4 条 `path_match` 边（sales_detail.csv、business_summary.csv）串联三工作流
  - CP-R6 ✅ inputCsv 全 resolved=true；join/union 无 selectFields 处 resolved=false 标注"来源不确定"
  - CP-R3 ✅ 聊天"value 字段是怎么来的"→ sql=null，content 为 3081 字血缘叙述，intent=lineage
  - CP-R4 ✅ 汇总提及的 39 个节点短名全部 ∈ trace 节点集合，无幻觉
  - CP-U1 ✅ 评分 5/5（准确覆盖 S1→S2→S3、销售/退货双分支、union、Value→value 重命名、标注不确定节点）
  - CP-R5 ✅ 聊天"华东区电脑销售额"→ sql 非空（SELECT...GROUP BY），SQL 流程回归正常
- **可执行发现**: 无阻断性问题。多生产者（producers>1）场景代码路径存在但本次未实测（Retail_Q_Analysis 仅 1 个生产者）。
