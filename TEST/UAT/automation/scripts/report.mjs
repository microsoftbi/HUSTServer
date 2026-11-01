import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('.');
const resultsFile = path.join(root, 'artifacts/results.json');
const reportDir = path.resolve('../report');
const reportFile = path.join(reportDir, '测试报告.md');

if (!fs.existsSync(resultsFile)) {
  console.error('缺少 artifacts/results.json，请先执行 npm test');
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));

/** 递归收集所有用例（含所属 describe 链）。 */
function collect(suites, parents = [], out = []) {
  for (const suite of suites ?? []) {
    const chain = suite.title ? [...parents, suite.title] : parents;
    for (const spec of suite.specs ?? []) {
      const test = spec.tests?.[0];
      const result = test?.results?.[0];
      const file = spec.file ?? suite.file ?? '';
      const skipAnn = test?.annotations?.find((a) => a.type === 'skip');
      out.push({
        file,
        describe: chain.join(' › '),
        title: spec.title,
        status: test?.status ?? 'skipped',
        runStatus: result?.status ?? 'skipped',
        error: result?.error?.message ?? '',
        skipReason: skipAnn?.description ?? '',
        attachments: (result?.attachments ?? []).filter(
          (a) => a.contentType === 'image/png' && fs.existsSync(a.path ?? ''),
        ),
      });
    }
    collect(suite.suites, chain, out);
  }
  return out;
}

const cases = collect(raw.suites);

/** 文件 → 模块名（去掉序号与扩展名）。 */
function moduleOf(file) {
  const base = path.basename(file).replace('.spec.ts', '');
  const m = base.match(/^(\d+)-(.+)$/);
  return m ? { no: m[1], name: m[2].replace(/-/g, ' ') } : { no: '', name: base };
}

const modules = new Map();
for (const c of cases) {
  const { no, name } = moduleOf(c.file);
  if (!modules.has(no)) modules.set(no, { no, name, cases: [] });
  modules.get(no).cases.push(c);
}

const counts = (list) => ({
  total: list.length,
  pass: list.filter((c) => c.status === 'expected').length,
  fail: list.filter((c) => c.status === 'unexpected').length,
  skip: list.filter((c) => c.status === 'skipped').length,
});
const all = counts(cases);
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : '-');

const sorted = [...modules.values()].sort((a, b) => a.no.localeCompare(b.no));

/** 关键步骤截图：每个模块最多 3 张，优先已通过用例。 */
function pickShots(list) {
  const passed = list.filter((c) => c.status === 'expected' && c.attachments.length > 0);
  const others = list.filter((c) => c.status !== 'expected' && c.attachments.length > 0);
  return [...passed, ...others].slice(0, 3);
}

const rel = (p) => path.relative(reportDir, p).split(path.sep).join('/');

const lines = [];
lines.push('# HUSTServer UAT 自动化测试报告', '');
lines.push('| 项目 | 内容 |');
lines.push('| --- | --- |');
lines.push(`| 执行时间 | ${new Date().toLocaleString('zh-CN', { hour12: false })} |`);
lines.push(`| 被测版本 | ${process.env.UAT_GIT_COMMIT || '本地工作区（未记录 commit）'} |`);
lines.push('| 测试框架 | Playwright 1.64（系统 Chrome，1512×900） |');
lines.push(`| 服务地址 | ${raw.config?.metadata ? 'http://127.0.0.1:8790' : 'http://127.0.0.1:8790'} |`);
lines.push('| 用例来源 | [UAT测试用例.md](../UAT测试用例.md) |');
lines.push(`| 执行结果 | 共 ${all.total} 条：PASS ${all.pass} / FAIL ${all.fail} / SKIP ${all.skip}，通过率 ${pct(all.pass, all.total - all.skip)} |`);
lines.push('');

lines.push('## 1. 模块汇总', '');
lines.push('| 模块 | 用例数 | PASS | FAIL | SKIP | 通过率 | 报告 |');
lines.push('| --- | --- | --- | --- | --- | --- | --- |');
for (const m of sorted) {
  const c = counts(m.cases);
  lines.push(
    `| ${m.no} ${m.name} | ${c.total} | ${c.pass} | ${c.fail} | ${c.skip} | ${pct(c.pass, c.total - c.skip)} | [查看](#${m.no}-${m.name.replace(/\s+/g, '-')}) |`,
  );
}
lines.push(
  `| **合计** | **${all.total}** | **${all.pass}** | **${all.fail}** | **${all.skip}** | **${pct(all.pass, all.total - all.skip)}** |  |`,
);
lines.push('');

lines.push('## 2. 关键步骤截图', '');
lines.push('> 截图由用例执行过程中实时采集，完整清单见 `automation/artifacts/screenshots/`。', '');
for (const m of sorted) {
  const picks = pickShots(m.cases);
  if (picks.length === 0) continue;
  lines.push(`### ${m.no} ${m.name}`, '');
  for (const c of picks) {
    for (const a of c.attachments.slice(0, 2)) {
      const title = `${c.title.replace(/\|/g, '\\|')}（${a.name}）`;
      lines.push(`**${title}**`, '');
      lines.push(`![${a.name}](${rel(a.path)})`, '');
    }
  }
}
if (sorted.every((m) => pickShots(m.cases).length === 0)) {
  lines.push('本轮未采集到截图。', '');
}

lines.push('## 3. 失败用例明细', '');
const failures = cases.filter((c) => c.status === 'unexpected');
if (failures.length === 0) {
  lines.push('无失败用例。', '');
} else {
  lines.push('| 用例 | 模块 | 失败原因（截断） |');
  lines.push('| --- | --- | --- |');
  for (const c of failures) {
    const msg = (c.error || '未知错误')
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split('\n')[0]
      .slice(0, 160)
      .replace(/\|/g, '\\|');
    lines.push(`| ${c.title.replace(/\|/g, '\\|')} | ${moduleOf(c.file).no} | ${msg} |`);
  }
  lines.push('');
}

lines.push('## 4. 跳过（SKIP）用例', '');
const skips = cases.filter((c) => c.status === 'skipped');
if (skips.length === 0) {
  lines.push('无跳过用例。', '');
} else {
  lines.push('| 用例 | 模块 | 原因 |');
  lines.push('| --- | --- | --- |');
  for (const c of skips) {
    const reason = (c.skipReason || '未执行（环境依赖）').replace(/\|/g, '\\|');
    lines.push(`| ${c.title.replace(/\|/g, '\\|')} | ${moduleOf(c.file).no} | ${reason} |`);
  }
  lines.push('');
}

lines.push('## 5. 全部用例执行结果', '');
for (const m of sorted) {
  lines.push(`### ${m.no} ${m.name}`, '');
  lines.push('| 用例 | 状态 | 耗时/信息 |');
  lines.push('| --- | --- | --- |');
  for (const c of m.cases) {
    const status =
      c.status === 'expected' ? 'PASS' : c.status === 'unexpected' ? 'FAIL' : 'SKIP';
    const extra =
      status === 'PASS'
        ? `截图 ${c.attachments.length} 张`
        : status === 'SKIP'
          ? c.skipReason || '环境依赖'
          : (c.error || '').split('\n')[0].slice(0, 120).replace(/\|/g, '\\|');
    lines.push(`| ${c.title.replace(/\|/g, '\\|')} | ${status} | ${extra || '-'} |`);
  }
  lines.push('');
}

lines.push('## 6. 产物与复现', '');
lines.push('| 产物 | 路径 |');
lines.push('| --- | --- |');
lines.push('| 自动化脚本 | `automation/specs/`（17 个 spec，按模块编号） |');
lines.push('| HTML 报告 | `automation/artifacts/html/index.html` |');
lines.push('| 截图 | `automation/artifacts/screenshots/` |');
lines.push('| 原始结果 | `automation/artifacts/results.json`、`run.log` |');
lines.push('');
lines.push('复现步骤：');
lines.push('');
lines.push('```bash');
lines.push('cd TEST/UAT/automation');
lines.push('npm test          # 自动清空 .runtime/data、启动服务、执行全部用例');
lines.push('npm run report    # 重新生成本报告');
lines.push('```');
lines.push('');

fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(reportFile, lines.join('\n'));
console.log(`已生成 ${path.relative(root, reportFile)}：${all.total} 条，通过 ${all.pass}，失败 ${all.fail}，跳过 ${all.skip}`);
