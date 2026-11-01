import fs from 'node:fs';

const raw = JSON.parse(fs.readFileSync('artifacts/results.json', 'utf8'));
function collect(suites, out = []) {
  for (const s of suites ?? []) {
    for (const spec of s.specs ?? []) {
      const t = spec.tests?.[0];
      const r = t?.results?.[0];
      if (t?.status === 'unexpected') out.push({ title: spec.title, err: r?.error?.message ?? '' });
    }
    collect(s.suites, out);
  }
  return out;
}
const f = collect(raw.suites);
const pick = process.argv.slice(2);
const list = pick.length ? f.filter((x) => pick.some((p) => x.title.includes(p))) : f;
for (const x of list) console.log(`\n==== ${x.title} ====\n${x.err.slice(0, 1800)}`);
console.log(`\nFAIL TOTAL ${f.length}`);
