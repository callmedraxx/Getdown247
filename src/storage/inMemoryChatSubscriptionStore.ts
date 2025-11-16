import { ChatSubscriptionStore } from "../types/chatSubscription";

export class InMemoryChatSubscriptionStore implements ChatSubscriptionStore {
  private readonly store: Set<number> = new Set();

  async init(): Promise<void> {
    // nothing to initialize
  }

  async addChatId(chatId: number): Promise<void> {
    this.store.add(chatId);
  }

  async removeChatId(chatId: number): Promise<void> {
    this.store.delete(chatId);
  }

  async listChatIds(): Promise<number[]> {
    return Array.from(this.store);
  }

  async hasChatId(chatId: number): Promise<boolean> {
    return this.store.has(chatId);
  }
}

