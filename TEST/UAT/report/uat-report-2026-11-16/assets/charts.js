(function () {
  var style = getComputedStyle(document.documentElement);
  var accent = style.getPropertyValue('--accent').trim();
  var accent2 = style.getPropertyValue('--accent2').trim();
  var ink = style.getPropertyValue('--ink').trim();
  var muted = style.getPropertyValue('--muted').trim();
  var rule = style.getPropertyValue('--rule').trim();
  var bg2 = style.getPropertyValue('--bg2').trim();

  /* ---- Chart 1: 各功能域用例数与通过情况（横向条形） ---- */
  var modules = [
    ['M03 用户管理与 RBAC', 13],
    ['M06 工作流与运行', 14],
    ['M05 数据模型', 11],
    ['M04 资源库', 10],
    ['M09 仪表板', 10],
    ['M12 数据查询安全', 8],
    ['M07 Job', 8],
    ['M02 认证与会话', 7],
    ['M10 数据探索', 5],
    ['M08 调度', 5],
    ['M11 连接管理', 4],
    ['M01 基础服务', 3],
    ['M15 系统审计', 3],
    ['M17 系统设置', 3],
    ['M19 通知与偏好', 2],
    ['M13 输出路径安全', 1],
    ['M14 AI 助手', 1],
    ['M16 主页概览', 1],
    ['M18 桌面端', 1],
    ['M20 清理', 1],
  ];
  var names = modules.map(function (m) { return m[0]; });
  var totals = modules.map(function (m) { return m[1]; });
  var chartModules = echarts.init(document.getElementById('chart-modules'), null, { renderer: 'svg' });
  chartModules.setOption({
    animation: false,
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, appendToBody: true,
      formatter: function (p) { return p[0].name + '：' + p[0].value + ' 个用例，全部通过'; } },
    grid: { left: 8, right: 40, top: 10, bottom: 10, containLabel: true },
    xAxis: { type: 'value', minInterval: 1, axisLabel: { color: muted }, splitLine: { lineStyle: { color: rule } } },
    yAxis: { type: 'category', data: names, axisLabel: { color: ink, fontSize: 12 }, axisLine: { lineStyle: { color: rule } }, axisTick: { show: false } },
    series: [{
      type: 'bar', data: totals, barWidth: '62%',
      itemStyle: { color: accent, borderRadius: [0, 4, 4, 0] },
      label: { show: true, position: 'right', color: muted, fontSize: 11 }
    }]
  });
  window.addEventListener('resize', function () { chartModules.resize(); });

  /* ---- Chart 2: 耗时 Top 10 用例 ---- */
  var slowest = [
    ['UAT-13-01 恶意工作流运行（拦截）', 520],
    ['UAT-07-03 Job 运行至成功终态', 509],
    ['UAT-06-06 运行至成功终态', 507],
    ['UAT-06-11 SSE 事件流推送', 209],
    ['UAT-03-08 重置用户密码（bcrypt）', 99],
    ['UAT-05-01 从 CSV 创建模型', 80],
    ['UAT-03-12 wfauthor 越权建仪表板（403）', 65],
    ['UAT-02-07 退出登录', 53],
    ['UAT-03-11 viewer 越权访问（403）', 52],
    ['UAT-02-01 admin 登录（bcrypt）', 49],
  ].sort(function (a, b) { return a[1] - b[1]; });
  var chartDuration = echarts.init(document.getElementById('chart-duration'), null, { renderer: 'svg' });
  chartDuration.setOption({
    animation: false,
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, appendToBody: true,
      formatter: function (p) { return p[0].name + '：' + p[0].value + ' ms'; } },
    grid: { left: 8, right: 50, top: 10, bottom: 10, containLabel: true },
    xAxis: { type: 'value', axisLabel: { color: muted, formatter: '{value} ms' }, splitLine: { lineStyle: { color: rule } } },
    yAxis: { type: 'category', data: slowest.map(function (d) { return d[0]; }), axisLabel: { color: ink, fontSize: 12 }, axisLine: { lineStyle: { color: rule } }, axisTick: { show: false } },
    series: [{
      type: 'bar',
      data: slowest.map(function (d) { return { value: d[1], itemStyle: { color: d[1] > 200 ? accent : accent2, borderRadius: [0, 4, 4, 0] } }; }),
      barWidth: '62%',
      label: { show: true, position: 'right', color: muted, fontSize: 11, formatter: '{c} ms' }
    }]
  });
  window.addEventListener('resize', function () { chartDuration.resize(); });
})();
