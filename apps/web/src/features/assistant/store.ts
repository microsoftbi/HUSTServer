const ACTIVE_KEY = 'hustserver.assistant.activeId';

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 忽略隐私模式等场景下的写入失败 */
  }
}

/** 刷新或切换页面后保留当前问数会话。 */
export function readAssistantConversationId(): string | null {
  return readStorage(ACTIVE_KEY);
}

export function saveAssistantConversationId(id: string | null): void {
  writeStorage(ACTIVE_KEY, id);
}
