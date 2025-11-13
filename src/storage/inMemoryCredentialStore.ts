import { CredentialRecord, CredentialStore } from "../types/credential";

type CredentialState = Map<string, CredentialRecord>;

export class InMemoryCredentialStore implements CredentialStore {
  private readonly store: CredentialState = new Map();

  async init(): Promise<void> {
    // nothing to initialize
  }

  async upsertCredential(record: CredentialRecord): Promise<CredentialRecord> {
    this.store.set(record.username, record);
    return record;
  }

  async getCredential(
    username: string
  ): Promise<CredentialRecord | undefined> {
    return this.store.get(username);
  }

  async deleteCredential(username: string): Promise<void> {
    this.store.delete(username);
  }

  async listCredentials(): Promise<CredentialRecord[]> {
    return Array.from(this.store.values());
  }
}

