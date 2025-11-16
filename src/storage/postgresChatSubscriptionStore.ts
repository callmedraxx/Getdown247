import { Pool } from "pg";
import { ChatSubscriptionStore } from "../types/chatSubscription";

export class PostgresChatSubscriptionStore implements ChatSubscriptionStore {
  private readonly pool: Pool;
  private readonly tableName: string;

  constructor(connectionString: string, tableName = "chat_subscriptions") {
    this.pool = new Pool({ connectionString });
    this.tableName = tableName;
  }

  async init(): Promise<void> {
    await this.pool.query(
      `
        CREATE TABLE IF NOT EXISTS ${this.tableName} (
          chat_id BIGINT PRIMARY KEY,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `
    );
  }

  async addChatId(chatId: number): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO ${this.tableName} (chat_id)
        VALUES ($1)
        ON CONFLICT (chat_id) DO NOTHING
      `,
      [chatId]
    );
  }

  async removeChatId(chatId: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM ${this.tableName} WHERE chat_id = $1`,
      [chatId]
    );
  }

  async listChatIds(): Promise<number[]> {
    const result = await this.pool.query(
      `SELECT chat_id FROM ${this.tableName} ORDER BY chat_id`
    );

    return result.rows.map((row) => Number(row.chat_id));
  }

  async hasChatId(chatId: number): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM ${this.tableName} WHERE chat_id = $1 LIMIT 1`,
      [chatId]
    );

    return (result.rowCount ?? 0) > 0;
  }
}

