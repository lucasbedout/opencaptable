// The help chat keeps its conversation in this browser only (localStorage). Articles live in content/help.
import type { ChatHistory, ChatMessage } from "./help-types";

const CHAT_STORAGE_KEY = "mfc-help-chat-history";


// Chat History
export function loadChatHistory(): ChatHistory {
  if (typeof window === "undefined") {
    return { messages: [], lastUpdated: Date.now() };
  }

  const stored = localStorage.getItem(CHAT_STORAGE_KEY);
  if (!stored) {
    return { messages: [], lastUpdated: Date.now() };
  }

  try {
    return JSON.parse(stored);
  } catch {
    return { messages: [], lastUpdated: Date.now() };
  }
}

export function saveChatHistory(history: ChatHistory): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(history));
}

export function addChatMessage(message: Omit<ChatMessage, "id" | "timestamp">): ChatMessage {
  const history = loadChatHistory();
  const newMessage: ChatMessage = {
    ...message,
    id: `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    timestamp: Date.now(),
  };

  history.messages.push(newMessage);
  history.lastUpdated = Date.now();
  saveChatHistory(history);

  return newMessage;
}

export function clearChatHistory(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(CHAT_STORAGE_KEY);
}

