import fs from 'node:fs';
import path from 'node:path';

export interface SeedManifest {
  resourcePath: string;
  resourceAbsPath: string;
  modelName: string;
  workflowId: string;
  workflowName: string;
  dashboardId: string;
  dashboardName: string;
  emptyDashboardId: string;
}

const MANIFEST = path.resolve('artifacts/seed.json');

/** 读取 setup 阶段写入的固定数据清单。 */
export function seed(): SeedManifest {
  if (!fs.existsSync(MANIFEST)) {
    throw new Error('缺少 artifacts/seed.json，请先运行 setup 项目（playwright test）');
  }
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as SeedManifest;
}
