import { Pool } from "pg";
import { CredentialRecord, CredentialStore } from "../types/credential";

const ensureCredential = (row: any): CredentialRecord => ({
  username: row.username,
  password: row.password,
  cookie: row.cookie,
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
          last_verified_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `
    );
  }

  async upsertCredential(record: CredentialRecord): Promise<CredentialRecord> {
    const result = await this.pool.query(
      `
        INSERT INTO ${this.tableName} (username, password, cookie, last_verified_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (username) DO UPDATE
          SET password = EXCLUDED.password,
              cookie = EXCLUDED.cookie,
              last_verified_at = EXCLUDED.last_verified_at
        RETURNING username, password, cookie, last_verified_at, created_at
      `,
      [
        record.username,
        record.password,
        record.cookie,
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
        SELECT username, password, cookie, last_verified_at, created_at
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
        SELECT username, password, cookie, last_verified_at, created_at
        FROM ${this.tableName}
        ORDER BY username
      `
    );

    return result.rows.map(ensureCredential);
  }
}

