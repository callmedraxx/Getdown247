import { Pool } from "pg";
import { HistoryRecord, HistoryStore, HistoryStoreFilterOptions, HistoryWager } from "../types/history";

export class HistoryPostgresStore implements HistoryStore {
  private readonly pool: Pool;
  private readonly tableName: string;

  constructor(connectionString: string, tableName = "bet_history") {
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
          placed_date TEXT NOT NULL,
          placed_time TEXT NOT NULL,
          game_date TEXT NOT NULL,
          game_time TEXT NOT NULL,
          id_game BIGINT NOT NULL,
          id_sport TEXT NOT NULL,
          result TEXT NOT NULL,
          detail_result TEXT NOT NULL,
          detail_desc TEXT NOT NULL,
          risk_amount DECIMAL(10, 2) NOT NULL,
          win_amount DECIMAL(10, 2) NOT NULL,
          win_loss DECIMAL(10, 2) NOT NULL,
          header_desc TEXT NOT NULL,
          wager_type INTEGER NOT NULL,
          game_score_result JSONB NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT ${this.tableName}_credential_ticket_unique UNIQUE (credential_username, ticket_number)
        )
      `
    );

    // Create index for faster queries
    await this.pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.tableName}_credential_idx ON ${this.tableName}(credential_username)`
    );
    await this.pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.tableName}_result_idx ON ${this.tableName}(result)`
    );
    await this.pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.tableName}_created_at_idx ON ${this.tableName}(created_at DESC)`
    );
  }

  async recordHistoryIfNew(
    credentialUsername: string,
    wager: HistoryWager
  ): Promise<HistoryRecord | null> {
    // Check if history record already exists
    const existingCheck = await this.pool.query(
      `
        SELECT credential_username, ticket_number
        FROM ${this.tableName}
        WHERE credential_username = $1 
          AND ticket_number = $2
      `,
      [credentialUsername, wager.TicketNumber]
    );

    if (existingCheck.rows.length > 0) {
      return null; // Already exists
    }

    // Get the first detail (for single bets) or process all details
    const firstDetail = wager.details && wager.details.length > 0 ? wager.details[0] : null;
    if (!firstDetail) {
      return null;
    }

    const riskAmount = parseFloat(wager.RiskAmount) || 0;
    const winAmount = parseFloat(wager.WinAmount) || 0;
    const winLoss = parseFloat(wager.WinLoss) || 0;

    const result = await this.pool.query(
      `
        INSERT INTO ${this.tableName} (
          credential_username,
          ticket_number,
          id_wager,
          placed_date,
          placed_time,
          game_date,
          game_time,
          id_game,
          id_sport,
          result,
          detail_result,
          detail_desc,
          risk_amount,
          win_amount,
          win_loss,
          header_desc,
          wager_type,
          game_score_result
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        RETURNING *
      `,
      [
        credentialUsername,
        wager.TicketNumber,
        wager.IdWager,
        wager.PlacedDate,
        wager.PlacedTime,
        firstDetail.GameDate,
        firstDetail.GameTime,
        firstDetail.IdGame,
        firstDetail.IdSport,
        wager.Result,
        firstDetail.DetailResult,
        firstDetail.DetailDesc,
        riskAmount,
        winAmount,
        winLoss,
        wager.HeaderDesc,
        wager.WagerType,
        JSON.stringify(wager.GameScoreResult || []),
      ]
    );

    const row = result.rows[0];
    return this.rowToHistoryRecord(row);
  }

  async getHistoryByTicket(
    credentialUsername: string,
    ticketNumber: number
  ): Promise<HistoryRecord | null> {
    const result = await this.pool.query(
      `
        SELECT * FROM ${this.tableName}
        WHERE credential_username = $1 AND ticket_number = $2
        LIMIT 1
      `,
      [credentialUsername, ticketNumber]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return this.rowToHistoryRecord(result.rows[0]);
  }

  async getAllHistory(filter?: HistoryStoreFilterOptions): Promise<HistoryRecord[]> {
    let query = `SELECT * FROM ${this.tableName} WHERE 1=1`;
    const params: any[] = [];
    let paramIndex = 1;

    if (filter?.credentialUsername) {
      query += ` AND credential_username = $${paramIndex++}`;
      params.push(filter.credentialUsername);
    }

    if (filter?.result) {
      query += ` AND result = $${paramIndex++}`;
      params.push(filter.result);
    }

    if (filter?.startDate) {
      query += ` AND created_at >= $${paramIndex++}`;
      params.push(filter.startDate);
    }

    if (filter?.endDate) {
      query += ` AND created_at <= $${paramIndex++}`;
      params.push(filter.endDate);
    }

    query += ` ORDER BY created_at DESC`;

    if (filter?.limit) {
      query += ` LIMIT $${paramIndex++}`;
      params.push(filter.limit);
    }

    const result = await this.pool.query(query, params);
    return result.rows.map((row) => this.rowToHistoryRecord(row));
  }

  async getHistoryByCredential(credentialUsername: string): Promise<HistoryRecord[]> {
    return this.getAllHistory({ credentialUsername });
  }

  async getAnalytics(credentialUsername?: string): Promise<{
    totalWins: number;
    totalLosses: number;
    totalPushes: number;
    winRate: number;
    totalWinLoss: number;
    recentBets: HistoryRecord[];
  }> {
    // Get all-time totals (not limited to 100 records)
    let totalsQuery = `
      SELECT 
        COUNT(*) FILTER (WHERE result = 'WIN') as total_wins,
        COUNT(*) FILTER (WHERE result = 'LOSE') as total_losses,
        COUNT(*) FILTER (WHERE result = 'PUSH') as total_pushes,
        COALESCE(SUM(win_loss), 0) as total_win_loss
      FROM ${this.tableName}
    `;
    const totalsParams: any[] = [];

    if (credentialUsername) {
      totalsQuery += ` WHERE credential_username = $1`;
      totalsParams.push(credentialUsername);
    }

    const totalsResult = await this.pool.query(totalsQuery, totalsParams);
    const totalsRow = totalsResult.rows[0];
    
    const totalWins = parseInt(totalsRow.total_wins, 10) || 0;
    const totalLosses = parseInt(totalsRow.total_losses, 10) || 0;
    const totalPushes = parseInt(totalsRow.total_pushes, 10) || 0;
    const totalWinLoss = parseFloat(totalsRow.total_win_loss) || 0;
    
    const totalBets = totalWins + totalLosses; // Exclude pushes from win rate calculation
    const winRate = totalBets > 0 ? (totalWins / totalBets) * 100 : 0;

    // Get recent bets separately (last 20 for display)
    let recentQuery = `SELECT * FROM ${this.tableName}`;
    const recentParams: any[] = [];

    if (credentialUsername) {
      recentQuery += ` WHERE credential_username = $1`;
      recentParams.push(credentialUsername);
    }

    recentQuery += ` ORDER BY created_at DESC LIMIT 20`;

    const recentResult = await this.pool.query(recentQuery, recentParams);
    const recentBets = recentResult.rows.map((row) => this.rowToHistoryRecord(row));

    return {
      totalWins,
      totalLosses,
      totalPushes,
      winRate: Math.round(winRate * 100) / 100, // Round to 2 decimal places
      totalWinLoss,
      recentBets,
    };
  }

  private rowToHistoryRecord(row: any): HistoryRecord {
    return {
      credentialUsername: row.credential_username,
      ticketNumber: row.ticket_number,
      idWager: row.id_wager,
      placedDate: row.placed_date,
      placedTime: row.placed_time,
      gameDate: row.game_date,
      gameTime: row.game_time,
      idGame: row.id_game,
      idSport: row.id_sport,
      result: row.result,
      detailResult: row.detail_result,
      detailDesc: row.detail_desc,
      riskAmount: parseFloat(row.risk_amount),
      winAmount: parseFloat(row.win_amount),
      winLoss: parseFloat(row.win_loss),
      headerDesc: row.header_desc,
      wagerType: row.wager_type,
      gameScoreResult: Array.isArray(row.game_score_result) 
        ? row.game_score_result 
        : JSON.parse(row.game_score_result || '[]'),
      createdAt: row.created_at,
    };
  }
}

