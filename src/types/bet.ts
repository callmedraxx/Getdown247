export interface OpenBet {
  TicketNumber: number;
  IdWager: number;
  PlacedDate: string;
  HeaderDescription: string;
  HeaderDescriptionLang: string;
  RiskAmount: number;
  WinAmount: number;
  LoginName: string;
  GameDateTime: string | string[]; // Single string for single bets, array for parlay bets (multiple legs with different game times)
  IdSport: string;
  Result: string;
  DetailResult: string;
  DetailDescription: string | string[]; // Single string for single bets, array for parlay bets (multiple legs)
  DetailDescriptionLang: string | string[]; // Single string for single bets, array for parlay bets
  PitcherChange: boolean;
  ShortGame: boolean;
  IdGame: number;
  RotationNumbers: number[];
  TimeSpanBeforeGame: number[];
  GameDescription: string;
}

export interface ParsedBetDescription {
  rotationNumber?: string;
  playerOrTeamName: string;
  odds?: string;
  cleanDescription: string;
}

export interface BetStoreFilterOptions {
  endDateBefore?: Date;
  endDateAfter?: Date;
  createdAtBefore?: Date;
  createdAtAfter?: Date;
}

export interface BetStore {
  init(): Promise<void>;
  recordBetIfNew(
    credentialUsername: string,
    bet: OpenBet
  ): Promise<BetRecord | null>;
  deleteByCredential(credentialUsername: string): Promise<void>;
  deleteBet(credentialUsername: string, ticketNumber: number): Promise<boolean>;
  getAllBets(filter?: BetStoreFilterOptions): Promise<BetRecord[]>;
  markNotificationSent(credentialUsername: string, ticketNumber: number): Promise<void>;
  getUnsentBets(credentialUsername?: string): Promise<BetRecord[]>;
  isNotificationSent(credentialUsername: string, ticketNumber: number): Promise<boolean>;
}

export interface BetRecord {
  credentialUsername: string;
  ticketNumber: number;
  bet: OpenBet;
  createdAt: Date;
  notificationSent: boolean;
}

