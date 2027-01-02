import { AssistantChat } from '../features/assistant/AssistantChat.js';

/** AI 智能体整页视图：与右下角悬窗共用同一套对话组件。 */
export function AssistantPage() {
  return <AssistantChat />;
}
