import { createHash } from 'node:crypto';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/** 简单的内存 TTL 缓存（进程内共享，多用户命中） */
export class TtlCache<T> {
  private map = new Map<string, CacheEntry<T>>();
  private readonly ttlMs: number;
  private hits = 0;
  private misses = 0;

  constructor(ttlMs = 60_000) {
    this.ttlMs = ttlMs;
  }

  get(key: string): T | null {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (entry.expiresAt < Date.now()) {
      this.map.delete(key);
      this.misses++;
      return null;
    }
    this.hits++;
    return entry.value;
  }

  set(key: string, value: T): void {
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  /** 生成稳定的缓存 key（对输入做 SHA-256 摘要） */
  static key(...parts: unknown[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
  }

  stats() {
    return { hits: this.hits, misses: this.misses, size: this.map.size };
  }

  clear(): void {
    this.map.clear();
  }
}

/** 全局聚合查询缓存（默认 60s TTL） */
export const aggregateCache = new TtlCache<unknown>(60_000);
