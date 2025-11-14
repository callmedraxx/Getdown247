export interface OpenBet {
  TicketNumber: number;
  IdWager: number;
  PlacedDate: string;
  HeaderDescription: string;
  HeaderDescriptionLang: string;
  RiskAmount: number;
  WinAmount: number;
  LoginName: string;
  GameDateTime: string;
  IdSport: string;
  Result: string;
  DetailResult: string;
  DetailDescription: string;
  DetailDescriptionLang: string;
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
  getAllBets(filter?: BetStoreFilterOptions): Promise<BetRecord[]>;
}

export interface BetRecord {
  credentialUsername: string;
  ticketNumber: number;
  bet: OpenBet;
  createdAt: Date;
}

