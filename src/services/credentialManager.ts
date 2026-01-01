import { EventEmitter } from "events";
import { getCredentialStore } from "../storage";
import {
  CredentialPayload,
  CredentialRecord,
  CredentialStore,
} from "../types/credential";
import { GetdownLoginService } from "./getdownLoginService";

export interface SanitizedCredential {
  username: string;
  cookie: string;
  playerToken?: string;
  lastVerifiedAt: Date;
  createdAt: Date;
}

const sanitize = (record: CredentialRecord): SanitizedCredential => ({
  username: record.username,
  cookie: record.cookie,
  playerToken: record.playerToken,
  lastVerifiedAt: record.lastVerifiedAt,
  createdAt: record.createdAt,
});

export class CredentialError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type CredentialEvent =
  | "credential:added"
  | "credential:updated"
  | "credential:refreshed"
  | "credential:deleted";

export type CredentialEventPayload = SanitizedCredential;

export class CredentialManager extends EventEmitter {
  private readonly store: CredentialStore;
  private readonly loginService: GetdownLoginService;
  private readonly mainManager?: CredentialManager;
  private initialized = false;

  constructor(
    store: CredentialStore,
    loginService: GetdownLoginService = new GetdownLoginService(),
    mainManager?: CredentialManager
  ) {
    super();
    this.store = store;
    this.loginService = loginService;
    this.mainManager = mainManager;
  }

  override on(
    event: CredentialEvent,
    listener: (payload: CredentialEventPayload) => void
  ): this {
    return super.on(event, listener);
  }

  override once(
    event: CredentialEvent,
    listener: (payload: CredentialEventPayload) => void
  ): this {
    return super.once(event, listener);
  }

  override off(
    event: CredentialEvent,
    listener: (payload: CredentialEventPayload) => void
  ): this {
    return super.off(event, listener);
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.store.init();
    this.initialized = true;
  }

  async listCredentials(): Promise<SanitizedCredential[]> {
    await this.ensureInitialized();
    const records = await this.store.listCredentials();
    return records.map(sanitize);
  }

  async getCredential(username: string): Promise<SanitizedCredential | null> {
    await this.ensureInitialized();
    const record = await this.store.getCredential(username);
    return record ? sanitize(record) : null;
  }

  async addCredential(payload: CredentialPayload): Promise<SanitizedCredential> {
    await this.ensureInitialized();
    const { username } = payload;
    if (!username) {
      throw new CredentialError("Username is required.");
    }

    console.info(
      `[CredentialManager] addCredential called for username "${username}"`
    );

    // Check if credential already exists in current scope
    const existing = await this.store.getCredential(username);
    if (existing) {
      throw new CredentialError(
        `Credential for username "${username}" already exists in this scope. Use update instead.`,
        409
      );
    }

    // If this is angels manager, check if it exists in main scope
    if (this.mainManager) {
      await this.mainManager.ensureInitialized();
      const existsInMain = await this.mainManager.getCredential(username);
      if (existsInMain) {
        throw new CredentialError(
          `Credential for username "${username}" already exists in Main bot. Angels bot cannot add credentials that exist in Main bot.`,
          409
        );
      }
    }

    const record = await this.verifyAndCreateRecord(payload);
    const saved = await this.store.upsertCredential(record);
    const sanitized = sanitize(saved);
    this.emit("credential:added", sanitized);
    return sanitized;
  }

  async updateCredential(
    username: string,
    payload: CredentialPayload
  ): Promise<SanitizedCredential> {
    await this.ensureInitialized();
    if (!payload.username) {
      throw new CredentialError("Payload must include username.");
    }
    console.info(
      `[CredentialManager] updateCredential called for username "${username}"`
    );
    if (username !== payload.username) {
      throw new CredentialError(
        "Username path parameter must match payload username."
      );
    }
    const record = await this.verifyAndCreateRecord(payload);
    const saved = await this.store.upsertCredential(record);
    const sanitized = sanitize(saved);
    this.emit("credential:updated", sanitized);
    return sanitized;
  }

  async refreshCredential(username: string): Promise<SanitizedCredential> {
    await this.ensureInitialized();
    const existing = await this.store.getCredential(username);
    if (!existing) {
      throw new CredentialError("Credential not found.", 404);
    }

    const refreshed = await this.verifyAndCreateRecord({
      username: existing.username,
      password: existing.password,
    });

    const saved = await this.store.upsertCredential(refreshed);
    const sanitized = sanitize(saved);
    this.emit("credential:refreshed", sanitized);
    return sanitized;
  }

  async deleteCredential(username: string): Promise<void> {
    await this.ensureInitialized();
    const existing = await this.store.getCredential(username);
    await this.store.deleteCredential(username);
    if (existing) {
      this.emit("credential:deleted", sanitize(existing));
    }
  }

  private async verifyAndCreateRecord(
    payload: CredentialPayload
  ): Promise<CredentialRecord> {
    const { username, password } = payload;
    if (!username || !password) {
      throw new CredentialError("Both username and password are required.");
    }

    console.info(
      `[CredentialManager] Verifying credentials for username "${username}"`
    );

    let cookie: string;
    let playerToken: string | undefined;
    try {
      const result = await this.loginService.login(username, password);
      cookie = result.cookie;
      playerToken = result.playerToken;
    } catch (error) {
      console.error(
        `[CredentialManager] Login verification failed for "${username}"`,
        error
      );
      throw new CredentialError(
        `Login verification failed: ${(error as Error).message}`
      );
    }
    const now = new Date();

    return {
      username,
      password,
      cookie,
      playerToken,
      createdAt: now,
      lastVerifiedAt: now,
    };
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
  }
}

const mainStore = getCredentialStore("main");
export const credentialManager = new CredentialManager(mainStore);

const angelStore = getCredentialStore("angels");
export const angelCredentialManager = new CredentialManager(
  angelStore,
  new GetdownLoginService(),
  credentialManager
);

