import { HistoryRecord, HistoryStore, HistoryStoreFilterOptions, HistoryWager } from "../types/history";

export class HistoryInMemoryStore implements HistoryStore {
  private readonly records = new Map<string, HistoryRecord>();

  async init(): Promise<void> {
    // No-op for in-memory store
  }

  private getKey(credentialUsername: string, ticketNumber: number): string {
    return `${credentialUsername}:${ticketNumber}`;
  }

  async recordHistoryIfNew(
    credentialUsername: string,
    wager: HistoryWager
  ): Promise<HistoryRecord | null> {
    const key = this.getKey(credentialUsername, wager.TicketNumber);
    
    if (this.records.has(key)) {
      return null; // Already exists
    }

    const firstDetail = wager.details && wager.details.length > 0 ? wager.details[0] : null;
    if (!firstDetail) {
      return null;
    }

    const record: HistoryRecord = {
      credentialUsername,
      ticketNumber: wager.TicketNumber,
      idWager: wager.IdWager,
      placedDate: wager.PlacedDate,
      placedTime: wager.PlacedTime,
      gameDate: firstDetail.GameDate,
      gameTime: firstDetail.GameTime,
      idGame: firstDetail.IdGame,
      idSport: firstDetail.IdSport,
      result: wager.Result,
      detailResult: firstDetail.DetailResult,
      detailDesc: firstDetail.DetailDesc,
      riskAmount: parseFloat(wager.RiskAmount) || 0,
      winAmount: parseFloat(wager.WinAmount) || 0,
      winLoss: parseFloat(wager.WinLoss) || 0,
      headerDesc: wager.HeaderDesc,
      wagerType: wager.WagerType,
      gameScoreResult: wager.GameScoreResult || [],
      createdAt: new Date(),
    };

    this.records.set(key, record);
    return record;
  }

  async getHistoryByTicket(
    credentialUsername: string,
    ticketNumber: number
  ): Promise<HistoryRecord | null> {
    const key = this.getKey(credentialUsername, ticketNumber);
    return this.records.get(key) || null;
  }

  async getAllHistory(filter?: HistoryStoreFilterOptions): Promise<HistoryRecord[]> {
    let records = Array.from(this.records.values());

    if (filter?.credentialUsername) {
      records = records.filter((r) => r.credentialUsername === filter.credentialUsername);
    }

    if (filter?.result) {
      records = records.filter((r) => r.result === filter.result);
    }

    if (filter?.startDate) {
      records = records.filter((r) => r.createdAt >= filter.startDate!);
    }

    if (filter?.endDate) {
      records = records.filter((r) => r.createdAt <= filter.endDate!);
    }

    records.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    if (filter?.limit) {
      records = records.slice(0, filter.limit);
    }

    return records;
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
    let records = Array.from(this.records.values());

    if (credentialUsername) {
      records = records.filter((r) => r.credentialUsername === credentialUsername);
    }

    // Calculate all-time totals (not limited to 100 records)
    const totalWins = records.filter((r) => r.result === "WIN").length;
    const totalLosses = records.filter((r) => r.result === "LOSE").length;
    const totalPushes = records.filter((r) => r.result === "PUSH").length;
    const totalWinLoss = records.reduce((sum, r) => sum + r.winLoss, 0);
    
    const totalBets = totalWins + totalLosses;
    const winRate = totalBets > 0 ? (totalWins / totalBets) * 100 : 0;

    // Get recent bets separately (last 20 for display)
    records.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const recentBets = records.slice(0, 20);

    return {
      totalWins,
      totalLosses,
      totalPushes,
      winRate: Math.round(winRate * 100) / 100,
      totalWinLoss,
      recentBets,
    };
  }
}

