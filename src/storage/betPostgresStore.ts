import { Pool } from "pg";
import { BetRecord, BetStore, BetStoreFilterOptions, OpenBet } from "../types/bet";

export class BetPostgresStore implements BetStore {
  private readonly pool: Pool;
  private readonly tableName: string;

  constructor(connectionString: string, tableName = "bets") {
    this.pool = new Pool({ connectionString });
    this.tableName = tableName;
  }

  async init(): Promise<void> {
    // Create table with getdown247 structure if it doesn't exist
    await this.pool.query(
      `
        CREATE TABLE IF NOT EXISTS ${this.tableName} (
          id SERIAL PRIMARY KEY,
          credential_username TEXT NOT NULL,
          
          -- Core identification
          ticket_id BIGINT NOT NULL,
          transaction_id BIGINT NOT NULL,
          wager_type_id BIGINT NOT NULL,
          
          -- Description (array of bet descriptions)
          description JSONB NOT NULL,
          
          -- Dates
          figure_date TIMESTAMPTZ NOT NULL,
          transaction_date TIMESTAMPTZ NOT NULL,
          
          -- Transaction details
          business_unit_type INTEGER NOT NULL,
          transaction_source_type INTEGER NOT NULL,
          transaction_source TEXT NOT NULL,
          transaction_type INTEGER NOT NULL,
          transaction_type_description TEXT NOT NULL,
          transaction_status INTEGER NOT NULL,
          transaction_status_description TEXT NOT NULL,
          
          -- Money-related fields (stored but not shown in telegram)
          original_amount_to_risk DECIMAL(15, 2) NOT NULL,
          original_amount_to_win DECIMAL(15, 2) NOT NULL,
          amount_to_risk DECIMAL(15, 2) NOT NULL,
          amount_to_win DECIMAL(15, 2) NOT NULL,
          amount_won_lost DECIMAL(15, 2) NOT NULL,
          if_bet_global_risk DECIMAL(15, 2) NOT NULL,
          if_bet_global_win DECIMAL(15, 2) NOT NULL,
          old_new_amount_to_risk DECIMAL(15, 2) NOT NULL,
          cashout_amount DECIMAL(15, 2) NOT NULL,
          
          -- Bet structure flags
          if_parent INTEGER NOT NULL,
          if_child INTEGER NOT NULL,
          has_open_spot INTEGER NOT NULL,
          if_bet_wager_type INTEGER NOT NULL,
          is_rib BOOLEAN NOT NULL,
          is_parlay INTEGER NOT NULL,
          has_win INTEGER NOT NULL,
          has_lose INTEGER NOT NULL,
          was_regraded BOOLEAN NOT NULL,
          
          -- Other
          login_name TEXT NOT NULL,
          rr_tickets_related TEXT NOT NULL,
          
          -- Meta
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          notification_sent BOOLEAN NOT NULL DEFAULT FALSE,
          
          CONSTRAINT ${this.tableName}_credential_ticket_unique UNIQUE (credential_username, ticket_id)
        )
      `
    );

    // Migration: Add notification_sent column if it doesn't exist
    try {
      const notificationSentCheck = await this.pool.query(
        `
          SELECT column_name 
          FROM information_schema.columns 
          WHERE table_name = $1 
            AND column_name = 'notification_sent'
        `,
        [this.tableName]
      );

      if (notificationSentCheck.rows.length === 0) {
        await this.pool.query(
          `
            ALTER TABLE ${this.tableName}
            ADD COLUMN notification_sent BOOLEAN NOT NULL DEFAULT FALSE
          `
        );
        console.info(
          `[BetPostgresStore] Added notification_sent column to ${this.tableName}`
        );
      }
    } catch (error) {
      console.warn(
        `[BetPostgresStore] Migration check failed (this is OK if table is new):`,
        error
      );
    }
  }

  async recordBetIfNew(
    credentialUsername: string,
    bet: OpenBet
  ): Promise<BetRecord | null> {
    // Check if bet already exists
    const existingCheck = await this.pool.query(
      `
        SELECT credential_username, ticket_id, description, created_at
        FROM ${this.tableName}
        WHERE credential_username = $1 
          AND ticket_id = $2
      `,
      [credentialUsername, bet.TICKET_ID]
    );

    if (existingCheck.rows.length > 0) {
      // Bet with same ticket ID exists - check if descriptions match
      const existingBet = existingCheck.rows[0];
      const existingDescriptions = Array.isArray(existingBet.description) 
        ? existingBet.description 
        : [existingBet.description];
      const newDescriptions = bet.DESCRIPTION;
      
      const existingSorted = JSON.stringify(existingDescriptions.sort());
      const newSorted = JSON.stringify(newDescriptions.sort());
      
      if (existingSorted === newSorted) {
        // Same ticket and descriptions = duplicate
        return null;
      }
      console.warn(
        `[BetPostgresStore] Found bet with same ticket ID but different descriptions for ${credentialUsername} ticket ${bet.TICKET_ID}.`
      );
    }

    const result = await this.pool.query(
      `
        INSERT INTO ${this.tableName} (
          credential_username,
          ticket_id,
          transaction_id,
          wager_type_id,
          description,
          figure_date,
          transaction_date,
          business_unit_type,
          transaction_source_type,
          transaction_source,
          transaction_type,
          transaction_type_description,
          transaction_status,
          transaction_status_description,
          original_amount_to_risk,
          original_amount_to_win,
          amount_to_risk,
          amount_to_win,
          amount_won_lost,
          if_bet_global_risk,
          if_bet_global_win,
          old_new_amount_to_risk,
          cashout_amount,
          if_parent,
          if_child,
          has_open_spot,
          if_bet_wager_type,
          is_rib,
          is_parlay,
          has_win,
          has_lose,
          was_regraded,
          login_name,
          rr_tickets_related,
          notification_sent
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35)
        ON CONFLICT ON CONSTRAINT ${this.tableName}_credential_ticket_unique
        DO UPDATE SET
          description = EXCLUDED.description,
          transaction_status = EXCLUDED.transaction_status,
          transaction_status_description = EXCLUDED.transaction_status_description
        WHERE ${this.tableName}.description::text IS DISTINCT FROM EXCLUDED.description::text
        RETURNING credential_username, ticket_id, created_at
      `,
      [
        credentialUsername,
        bet.TICKET_ID,
        bet.TRANSACTION_ID,
        bet.WAGER_TYPE_ID,
        JSON.stringify(bet.DESCRIPTION),
        bet.FIGURE_DATE,
        bet.TRANSACTION_DATE,
        bet.BUSINESS_UNIT_TYPE,
        bet.TRANSACTION_SOURCE_TYPE,
        bet.TRANSACTION_SOURCE,
        bet.TRANSACTION_TYPE,
        bet.TRANSACTION_TYPE_DESCRIPTION,
        bet.TRANSACTION_STATUS,
        bet.TRANSACTION_STATUS_DESCRIPTION,
        bet.ORIGINAL_AMOUNT_TO_RISK,
        bet.ORIGINAL_AMOUNT_TO_WIN,
        bet.AMOUNT_TO_RISK,
        bet.AMOUNT_TO_WIN,
        bet.AMOUNT_WON_LOST,
        bet.IF_BET_GLOBAL_RISK,
        bet.IF_BET_GLOBAL_WIN,
        bet.OLD_NEW_AMONT_TO_RISK,
        bet.CASHOUT_AMOUNT,
        bet.IF_PARENT,
        bet.IF_CHILD,
        bet.HAS_OPEN_SPOT,
        bet.IF_BET_WAGER_TYPE,
        bet.IS_RIB,
        bet.IS_PARLAY,
        bet.HAS_WIN,
        bet.HAS_LOSE,
        bet.WAS_REGRADED,
        bet.LOGIN_NAME,
        bet.RR_TICKETS_RELATED,
        false, // notification_sent
      ]
    );

    if ((result.rowCount ?? 0) === 0) {
      return null;
    }

    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return {
      credentialUsername: row.credential_username,
      ticketNumber: Number(row.ticket_id),
      bet,
      createdAt: new Date(row.created_at),
      notificationSent: false,
    };
  }

  async deleteByCredential(credentialUsername: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM ${this.tableName} WHERE credential_username = $1`,
      [credentialUsername]
    );
  }

  async deleteBet(credentialUsername: string, ticketNumber: number): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM ${this.tableName} WHERE credential_username = $1 AND ticket_id = $2`,
      [credentialUsername, ticketNumber]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getAllBets(filter?: BetStoreFilterOptions): Promise<BetRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (filter?.endDateBefore) {
      conditions.push(`transaction_date < $${paramIndex}`);
      params.push(filter.endDateBefore);
      paramIndex++;
    }
    if (filter?.endDateAfter) {
      conditions.push(`transaction_date > $${paramIndex}`);
      params.push(filter.endDateAfter);
      paramIndex++;
    }
    if (filter?.createdAtBefore) {
      conditions.push(`created_at < $${paramIndex}`);
      params.push(filter.createdAtBefore);
      paramIndex++;
    }
    if (filter?.createdAtAfter) {
      conditions.push(`created_at > $${paramIndex}`);
      params.push(filter.createdAtAfter);
      paramIndex++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const result = await this.pool.query(
      `
        SELECT *
        FROM ${this.tableName}
        ${whereClause}
        ORDER BY created_at DESC
      `,
      params
    );

    return result.rows.map((row) => this.rowToBetRecord(row));
  }

  async markNotificationSent(
    credentialUsername: string,
    ticketNumber: number
  ): Promise<void> {
    await this.pool.query(
      `
        UPDATE ${this.tableName}
        SET notification_sent = TRUE
        WHERE credential_username = $1 AND ticket_id = $2
      `,
      [credentialUsername, ticketNumber]
    );
  }

  async getUnsentBets(credentialUsername?: string): Promise<BetRecord[]> {
    let whereClause = "WHERE notification_sent = FALSE";
    const params: any[] = [];

    if (credentialUsername) {
      whereClause += " AND credential_username = $1";
      params.push(credentialUsername);
    }

    const result = await this.pool.query(
      `
        SELECT *
        FROM ${this.tableName}
        ${whereClause}
        ORDER BY created_at ASC
      `,
      params
    );

    return result.rows.map((row) => this.rowToBetRecord(row));
  }

  async isNotificationSent(
    credentialUsername: string,
    ticketNumber: number
  ): Promise<boolean> {
    const result = await this.pool.query(
      `
        SELECT notification_sent
        FROM ${this.tableName}
        WHERE credential_username = $1 AND ticket_id = $2
      `,
      [credentialUsername, ticketNumber]
    );

    if (result.rows.length === 0) {
      return false;
    }

    return result.rows[0].notification_sent === true;
  }

  private rowToBetRecord(row: any): BetRecord {
    const bet: OpenBet = {
      TICKET_ID: Number(row.ticket_id),
      TRANSACTION_ID: Number(row.transaction_id),
      WAGER_TYPE_ID: Number(row.wager_type_id),
      DESCRIPTION: Array.isArray(row.description) ? row.description : [row.description],
      FIGURE_DATE: row.figure_date,
      TRANSACTION_DATE: row.transaction_date,
      BUSINESS_UNIT_TYPE: row.business_unit_type,
      TRANSACTION_SOURCE_TYPE: row.transaction_source_type,
      TRANSACTION_SOURCE: row.transaction_source,
      TRANSACTION_TYPE: row.transaction_type,
      TRANSACTION_TYPE_DESCRIPTION: row.transaction_type_description,
      TRANSACTION_STATUS: row.transaction_status,
      TRANSACTION_STATUS_DESCRIPTION: row.transaction_status_description,
      ORIGINAL_AMOUNT_TO_RISK: Number(row.original_amount_to_risk),
      ORIGINAL_AMOUNT_TO_WIN: Number(row.original_amount_to_win),
      AMOUNT_TO_RISK: Number(row.amount_to_risk),
      AMOUNT_TO_WIN: Number(row.amount_to_win),
      AMOUNT_WON_LOST: Number(row.amount_won_lost),
      IF_BET_GLOBAL_RISK: Number(row.if_bet_global_risk),
      IF_BET_GLOBAL_WIN: Number(row.if_bet_global_win),
      OLD_NEW_AMONT_TO_RISK: Number(row.old_new_amount_to_risk),
      CASHOUT_AMOUNT: Number(row.cashout_amount),
      IF_PARENT: row.if_parent,
      IF_CHILD: row.if_child,
      HAS_OPEN_SPOT: row.has_open_spot,
      IF_BET_WAGER_TYPE: row.if_bet_wager_type,
      IS_RIB: row.is_rib,
      IS_PARLAY: row.is_parlay,
      HAS_WIN: row.has_win,
      HAS_LOSE: row.has_lose,
      WAS_REGRADED: row.was_regraded,
      LOGIN_NAME: row.login_name,
      RR_TICKETS_RELATED: row.rr_tickets_related,
    };

    return {
      credentialUsername: row.credential_username,
      ticketNumber: Number(row.ticket_id),
      bet,
      createdAt: new Date(row.created_at),
      notificationSent: row.notification_sent === true,
    };
  }
}
