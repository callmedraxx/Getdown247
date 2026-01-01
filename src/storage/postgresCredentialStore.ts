import { Pool } from "pg";
import { CredentialRecord, CredentialStore } from "../types/credential";

const ensureCredential = (row: any): CredentialRecord => ({
  username: row.username,
  password: row.password,
  cookie: row.cookie,
  playerToken: row.player_token || undefined,
  lastVerifiedAt: new Date(row.last_verified_at),
  createdAt: new Date(row.created_at),
});

export class PostgresCredentialStore implements CredentialStore {
  private readonly pool: Pool;
  private readonly tableName: string;

  constructor(connectionString: string, tableName = "credentials") {
    this.pool = new Pool({ connectionString });
    this.tableName = tableName;
  }

  async init(): Promise<void> {
    await this.pool.query(
      `
        CREATE TABLE IF NOT EXISTS ${this.tableName} (
          username TEXT PRIMARY KEY,
          password TEXT NOT NULL,
          cookie TEXT NOT NULL,
          player_token TEXT,
          last_verified_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `
    );
    // Add player_token column if it doesn't exist (for existing tables)
    await this.pool.query(
      `
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns 
            WHERE table_name = '${this.tableName}' AND column_name = 'player_token'
          ) THEN
            ALTER TABLE ${this.tableName} ADD COLUMN player_token TEXT;
          END IF;
        END $$;
      `
    );
  }

  async upsertCredential(record: CredentialRecord): Promise<CredentialRecord> {
    const result = await this.pool.query(
      `
        INSERT INTO ${this.tableName} (username, password, cookie, player_token, last_verified_at)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (username) DO UPDATE
          SET password = EXCLUDED.password,
              cookie = EXCLUDED.cookie,
              player_token = EXCLUDED.player_token,
              last_verified_at = EXCLUDED.last_verified_at
        RETURNING username, password, cookie, player_token, last_verified_at, created_at
      `,
      [
        record.username,
        record.password,
        record.cookie,
        record.playerToken || null,
        record.lastVerifiedAt.toISOString(),
      ]
    );

    return ensureCredential(result.rows[0]);
  }

  async getCredential(
    username: string
  ): Promise<CredentialRecord | undefined> {
    const result = await this.pool.query(
      `
        SELECT username, password, cookie, player_token, last_verified_at, created_at
        FROM ${this.tableName}
        WHERE username = $1
      `,
      [username]
    );

    if (result.rowCount === 0) {
      return undefined;
    }

    return ensureCredential(result.rows[0]);
  }

  async deleteCredential(username: string): Promise<void> {
    await this.pool.query(`DELETE FROM ${this.tableName} WHERE username = $1`, [
      username,
    ]);
  }

  async listCredentials(): Promise<CredentialRecord[]> {
    const result = await this.pool.query(
      `
        SELECT username, password, cookie, player_token, last_verified_at, created_at
        FROM ${this.tableName}
        ORDER BY username
      `
    );

    return result.rows.map(ensureCredential);
  }
}

