#!/usr/bin/env node
/** 从 UAT 结果 JSON 生成报告用例明细 HTML 片段（每模块一个 <details> 折叠块）。 */
import fs from 'node:fs';
import path from 'node:path';

const SRC = '/Users/wadesong/Desktop/TEST/HUSTServer/scripts/uat/results/uat-results-1794763949751.json';
const OUT = '/Users/wadesong/Desktop/TEST/HUSTServer/uat-report-2026-11-16/assets/case-details.html';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const data = JSON.parse(fs.readFileSync(SRC, 'utf-8'));
const byModule = new Map();
for (const r of data.results) {
  if (!byModule.has(r.module)) byModule.set(r.module, []);
  byModule.get(r.module).push(r);
}

let html = '';
for (const [mod, cases] of byModule) {
  const pass = cases.filter((c) => c.status === 'pass').length;
  const allPass = pass === cases.length;
  html += `<details class="case-block"${allPass ? '' : ' open'}>\n`;
  html += `  <summary><span class="mod-name">${esc(mod)}</span><span class="badge ${allPass ? 'b-pass' : 'b-fail'}">${pass}/${cases.length} 通过</span></summary>\n`;
  html += `  <div class="table-wrap"><table class="case-table">\n    <thead><tr><th>用例</th><th>名称</th><th>结果</th><th>证据 / 说明</th><th>耗时</th></tr></thead>\n    <tbody>\n`;
  for (const c of cases) {
    html += `      <tr><td class="mono">${esc(c.id)}</td><td>${esc(c.name)}</td><td><span class="pill ${c.status === 'pass' ? 'p-pass' : 'p-fail'}">${c.status === 'pass' ? '通过' : '失败'}</span></td><td class="evidence">${esc(c.detail || '—')}</td><td class="mono dim">${c.ms}ms</td></tr>\n`;
  }
  html += `    </tbody>\n  </table></div>\n</details>\n`;
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html, 'utf-8');
console.log(`生成 ${byModule.size} 个模块块 / ${data.results.length} 条用例 → ${OUT}`);
