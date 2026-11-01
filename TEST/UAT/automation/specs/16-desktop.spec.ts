import { test } from '@playwright/test';

/**
 * 模块 16：桌面端（Electron）（UAT-DTOP-001 ~ 010）
 *
 * Playwright 浏览器无法驱动 Electron 桌面应用（启动窗、系统托盘、单实例锁、
 * 系统默认浏览器跳转等均依赖桌面进程），因此本文件仅保留用例编号与标题，
 * 统一标记为 skip，按用例文档第 16 章在 macOS 桌面端手工执行。
 */

const SKIP_REASON = '需要 Electron 桌面端环境，见用例文档 16 章手工执行';

test.describe('16 桌面端（Electron）', () => {
  test('UAT-DTOP-001 启动页展示', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-002 本地服务自动拉起', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-003 端口随机且仅本机可访问', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-004 启动失败提示', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-005 服务意外退出', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-006 数据目录与 Web 端共用', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-007 密钥持久化', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-008 单实例锁', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-009 退出时正常落盘', () => {
    test.skip(true, SKIP_REASON);
  });

  test('UAT-DTOP-010 外链与菜单', () => {
    test.skip(true, SKIP_REASON);
  });
});
