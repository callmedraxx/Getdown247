export interface HistoryWagerDetail {
  DetailResult: string; // "WIN", "LOSE", "PUSH"
  DetailDesc: string;
  GameDate: string;
  GameTime: string;
  IdGame: number;
  PointsPurchased: number;
  Play: number;
  IdSport: string;
  PitcherChange: boolean;
  ShortGame: boolean;
}

export interface HistoryWager {
  GameScoreResult: string[];
  details: HistoryWagerDetail[];
  Balance: string;
  IfBetWagerType: number;
  Result: string; // "WIN", "LOSE", "PUSH"
  TransType: string;
  WagerOrTrans: string;
  WinLoss: string; // Amount won/lost (can be negative)
  HeaderDesc: string;
  IdWager: number;
  IdWagerType: number;
  PhoneLine: number;
  PlacedDate: string;
  PlacedTime: string;
  RiskAmount: string;
  TicketNumber: number;
  UserName: string;
  WagerType: number;
  WinAmount: string;
}

export interface HistoryDay {
  wager: HistoryWager[];
  Balance: string;
  CashInOut: string;
  Date: string;
  WinLossAmount: string;
}

export interface HistoryResponse {
  result: {
    Bal0?: string;
    Bal1?: string;
    Bal2?: string;
    Bal3?: string;
    Bal4?: string;
    Bal5?: string;
    Bal6?: string;
    Bal7?: string;
    Bal8?: string;
    Cash0?: string | null;
    Cash1?: string;
    Cash2?: string;
    Cash3?: string;
    Cash4?: string;
    Cash5?: string;
    Cash6?: string;
    Cash7?: string;
    Cash8?: string;
    details: HistoryDay[];
    EndDate: string;
    StartDate: string;
    Week1?: string;
    Week2?: string;
    Week3?: string;
    Week4?: string;
    Week5?: string;
    Week6?: string;
    Week7?: string;
    WonLost1?: string;
    WonLost2?: string;
    WonLost3?: string;
    WonLost4?: string;
    WonLost5?: string;
    WonLost6?: string;
    WonLost7?: string;
    WonLost8?: string;
    Player: string;
    ErrorCode?: any;
    ErrorMsg?: string;
    ErrorMsgKey?: string;
    ErrorMsgParams?: string;
  };
}

export interface HistoryRecord {
  credentialUsername: string;
  ticketNumber: number;
  idWager: number;
  placedDate: string;
  placedTime: string;
  gameDate: string;
  gameTime: string;
  idGame: number;
  idSport: string;
  result: string; // "WIN", "LOSE", "PUSH"
  detailResult: string;
  detailDesc: string;
  riskAmount: number;
  winAmount: number;
  winLoss: number; // Amount won/lost (can be negative)
  headerDesc: string;
  wagerType: number;
  gameScoreResult: string[];
  createdAt: Date;
}

export interface HistoryStore {
  init(): Promise<void>;
  recordHistoryIfNew(credentialUsername: string, wager: HistoryWager): Promise<HistoryRecord | null>;
  getHistoryByTicket(credentialUsername: string, ticketNumber: number): Promise<HistoryRecord | null>;
  getAllHistory(filter?: HistoryStoreFilterOptions): Promise<HistoryRecord[]>;
  getHistoryByCredential(credentialUsername: string): Promise<HistoryRecord[]>;
  getAnalytics(credentialUsername?: string): Promise<{
    totalWins: number;
    totalLosses: number;
    totalPushes: number;
    winRate: number;
    totalWinLoss: number;
    recentBets: HistoryRecord[];
  }>;
}

export interface HistoryStoreFilterOptions {
  credentialUsername?: string;
  result?: string; // "WIN", "LOSE", "PUSH"
  startDate?: Date;
  endDate?: Date;
  limit?: number;
}

