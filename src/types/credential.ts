export interface CredentialRecord {
  username: string;
  password: string;
  cookie: string;
  playerToken?: string;  // Token used for API authentication on getdown247
  lastVerifiedAt: Date;
  createdAt: Date;
}

export interface CredentialPayload {
  username?: string;
  password?: string;
}

export interface CredentialStore {
  init(): Promise<void>;
  upsertCredential(record: CredentialRecord): Promise<CredentialRecord>;
  getCredential(username: string): Promise<CredentialRecord | undefined>;
  deleteCredential(username: string): Promise<void>;
  listCredentials(): Promise<CredentialRecord[]>;
}

