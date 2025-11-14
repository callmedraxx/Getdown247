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
    await this.pool.query(
      `
        CREATE TABLE IF NOT EXISTS ${this.tableName} (
          id SERIAL PRIMARY KEY,
          credential_username TEXT NOT NULL,
          ticket_number BIGINT NOT NULL,
          id_wager BIGINT NOT NULL,
          placed_date TIMESTAMPTZ NOT NULL,
          header_description TEXT NOT NULL,
          header_description_lang TEXT NOT NULL,
          risk_amount DECIMAL(10, 2) NOT NULL,
          win_amount DECIMAL(10, 2) NOT NULL,
          login_name TEXT NOT NULL,
          game_date_time TIMESTAMPTZ NOT NULL,
          id_sport TEXT NOT NULL,
          result TEXT NOT NULL,
          detail_result TEXT NOT NULL,
          detail_description TEXT NOT NULL,
          detail_description_lang TEXT NOT NULL,
          pitcher_change BOOLEAN NOT NULL,
          short_game BOOLEAN NOT NULL,
          id_game BIGINT NOT NULL,
          rotation_numbers JSONB NOT NULL,
          time_span_before_game JSONB NOT NULL,
          game_description TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (credential_username, ticket_number)
        )
      `
    );
  }

  async recordBetIfNew(
    credentialUsername: string,
    bet: OpenBet
  ): Promise<BetRecord | null> {
    const result = await this.pool.query(
      `
        INSERT INTO ${this.tableName} (
          credential_username,
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
        ON CONFLICT (credential_username, ticket_number)
        DO NOTHING
        RETURNING credential_username, ticket_number, created_at
      `,
      [
        credentialUsername,
        bet.TicketNumber,
        bet.IdWager,
        bet.PlacedDate,
        bet.HeaderDescription,
        bet.HeaderDescriptionLang,
        bet.RiskAmount,
        bet.WinAmount,
        bet.LoginName,
        bet.GameDateTime,
        bet.IdSport,
        bet.Result,
        bet.DetailResult,
        bet.DetailDescription,
        bet.DetailDescriptionLang,
        bet.PitcherChange,
        bet.ShortGame,
        bet.IdGame,
        JSON.stringify(bet.RotationNumbers),
        JSON.stringify(bet.TimeSpanBeforeGame),
        bet.GameDescription,
      ]
    );

    if ((result.rowCount ?? 0) === 0) {
      return null;
    }

    const row = result.rows[0];
    
    // Fetch the full bet data to return
    const fullResult = await this.pool.query(
      `
        SELECT 
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description
        FROM ${this.tableName}
        WHERE credential_username = $1 AND ticket_number = $2
      `,
      [credentialUsername, bet.TicketNumber]
    );

    const betRow = fullResult.rows[0];
    const fullBet: OpenBet = {
      TicketNumber: Number(betRow.ticket_number),
      IdWager: Number(betRow.id_wager),
      PlacedDate: betRow.placed_date,
      HeaderDescription: betRow.header_description,
      HeaderDescriptionLang: betRow.header_description_lang,
      RiskAmount: Number(betRow.risk_amount),
      WinAmount: Number(betRow.win_amount),
      LoginName: betRow.login_name,
      GameDateTime: betRow.game_date_time,
      IdSport: betRow.id_sport,
      Result: betRow.result,
      DetailResult: betRow.detail_result,
      DetailDescription: betRow.detail_description,
      DetailDescriptionLang: betRow.detail_description_lang,
      PitcherChange: betRow.pitcher_change,
      ShortGame: betRow.short_game,
      IdGame: Number(betRow.id_game),
      RotationNumbers: betRow.rotation_numbers,
      TimeSpanBeforeGame: betRow.time_span_before_game,
      GameDescription: betRow.game_description,
    };

    return {
      credentialUsername: row.credential_username,
      ticketNumber: Number(row.ticket_number),
      bet: fullBet,
      createdAt: new Date(row.created_at),
    };
  }

  async deleteByCredential(credentialUsername: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM ${this.tableName} WHERE credential_username = $1`,
      [credentialUsername]
    );
  }

  async getAllBets(filter?: BetStoreFilterOptions): Promise<BetRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (filter?.endDateBefore) {
      conditions.push(`game_date_time < $${paramIndex}`);
      params.push(filter.endDateBefore);
      paramIndex++;
    }
    if (filter?.endDateAfter) {
      conditions.push(`game_date_time > $${paramIndex}`);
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
        SELECT 
          credential_username,
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description,
          created_at
        FROM ${this.tableName}
        ${whereClause}
        ORDER BY created_at DESC
      `,
      params
    );

    return result.rows.map((row) => {
      const bet: OpenBet = {
        TicketNumber: Number(row.ticket_number),
        IdWager: Number(row.id_wager),
        PlacedDate: row.placed_date,
        HeaderDescription: row.header_description,
        HeaderDescriptionLang: row.header_description_lang,
        RiskAmount: Number(row.risk_amount),
        WinAmount: Number(row.win_amount),
        LoginName: row.login_name,
        GameDateTime: row.game_date_time,
        IdSport: row.id_sport,
        Result: row.result,
        DetailResult: row.detail_result,
        DetailDescription: row.detail_description,
        DetailDescriptionLang: row.detail_description_lang,
        PitcherChange: row.pitcher_change,
        ShortGame: row.short_game,
        IdGame: Number(row.id_game),
        RotationNumbers: row.rotation_numbers,
        TimeSpanBeforeGame: row.time_span_before_game,
        GameDescription: row.game_description,
      };

      return {
        credentialUsername: row.credential_username,
        ticketNumber: Number(row.ticket_number),
        bet,
        createdAt: new Date(row.created_at),
      };
    });
  }
}

