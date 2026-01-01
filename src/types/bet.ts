// Legacy wager47 OpenBet interface (kept for backwards compatibility)
export interface LegacyOpenBet {
  TicketNumber: number;
  IdWager: number;
  PlacedDate: string;
  HeaderDescription: string;
  HeaderDescriptionLang: string;
  RiskAmount: number;
  WinAmount: number;
  LoginName: string;
  GameDateTime: string | string[];
  IdSport: string;
  Result: string;
  DetailResult: string;
  DetailDescription: string | string[];
  DetailDescriptionLang: string | string[];
  PitcherChange: boolean;
  ShortGame: boolean;
  IdGame: number;
  RotationNumbers: number[];
  TimeSpanBeforeGame: number[];
  GameDescription: string;
}

// Getdown247 OpenBet interface - matches the API response structure
export interface OpenBet {
  // Core identification
  TICKET_ID: number;
  TRANSACTION_ID: number;
  WAGER_TYPE_ID: number;
  
  // Description (array of bet descriptions)
  DESCRIPTION: string[];
  
  // Dates
  FIGURE_DATE: string;
  TRANSACTION_DATE: string;
  
  // Transaction details
  BUSINESS_UNIT_TYPE: number;
  TRANSACTION_SOURCE_TYPE: number;
  TRANSACTION_SOURCE: string;
  TRANSACTION_TYPE: number;
  TRANSACTION_TYPE_DESCRIPTION: string;
  TRANSACTION_STATUS: number;
  TRANSACTION_STATUS_DESCRIPTION: string;
  
  // Money-related fields (stored but not shown in telegram)
  ORIGINAL_AMOUNT_TO_RISK: number;
  ORIGINAL_AMOUNT_TO_WIN: number;
  AMOUNT_TO_RISK: number;
  AMOUNT_TO_WIN: number;
  AMOUNT_WON_LOST: number;
  IF_BET_GLOBAL_RISK: number;
  IF_BET_GLOBAL_WIN: number;
  OLD_NEW_AMONT_TO_RISK: number;
  CASHOUT_AMOUNT: number;
  
  // Bet structure flags
  IF_PARENT: number;
  IF_CHILD: number;
  HAS_OPEN_SPOT: number;
  IF_BET_WAGER_TYPE: number;
  IS_RIB: boolean;
  IS_PARLAY: number;
  HAS_WIN: number;
  HAS_LOSE: number;
  WAS_REGRADED: boolean;
  
  // Other
  LOGIN_NAME: string;
  RR_TICKETS_RELATED: string;
}

export interface ParsedBetDescription {
  rotationNumber?: string;
  playerOrTeamName: string;
  odds?: string;
  cleanDescription: string;
  // Parsed from getdown247 DESCRIPTION format: "[RBL] - DST Straight|ID:375912620 Boston Celtics vs Sacramento Kings Neemias Queta (BOS) Over 7.5 Total Rebounds"
  betType?: string;       // e.g., "DST Straight"
  betId?: string;         // e.g., "375912620"
  matchup?: string;       // e.g., "Boston Celtics vs Sacramento Kings"
  proposition?: string;   // e.g., "Neemias Queta (BOS) Over 7.5 Total Rebounds"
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

