export interface ChatSubscriptionStore {
  init(): Promise<void>;
  addChatId(chatId: number): Promise<void>;
  removeChatId(chatId: number): Promise<void>;
  listChatIds(): Promise<number[]>;
  hasChatId(chatId: number): Promise<boolean>;
}

