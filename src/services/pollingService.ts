import axios from "axios";
import { EventEmitter } from "events";
import {
  POLLING_INTERVAL_MS,
  POLLING_REQUEST_TIMEOUT_MS,
  WAGER_OPEN_BETS_URL,
} from "../config/env";
import { getBetStore } from "../storage";
import {
  angelCredentialManager,
  credentialManager,
  CredentialEventPayload,
} from "./credentialManager";
import { BetRecord, BetStore, OpenBet } from "../types/bet";

interface PollingHandle {
  timer: NodeJS.Timeout;
  credential: CredentialEventPayload;
}

const DEFAULT_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Ch-Ua": '"Not_A Brand";v="99", "Chromium";v="142"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"macOS"',
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Dest": "empty",
  Referer: "https://backend.wager47.com/wager/OpenBets.aspx",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
};

type PollingScope = "main" | "angels";

interface PollingServiceOptions {
  scope: PollingScope;
  credentialManager: {
    init(): Promise<void>;
    listCredentials(): Promise<CredentialEventPayload[]>;
    refreshCredential(username: string): Promise<CredentialEventPayload>;
    on(
      event: "credential:added" | "credential:updated" | "credential:refreshed",
      listener: (payload: CredentialEventPayload) => void
    ): any;
    on(event: "credential:deleted", listener: (payload: CredentialEventPayload) => void): any;
  };
  betStore: BetStore;
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
  wagerOpenBetsUrl?: string;
  cookieRefreshIntervalMs?: number;
}

type PollingEvents = {
  "bet:new": { record: BetRecord; credential: CredentialEventPayload };
};

const COOKIE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

class ScopedPollingService extends EventEmitter {
  private readonly scope: PollingScope;
  private readonly credentialManager: PollingServiceOptions["credentialManager"];
  private readonly betStore: BetStore;
  private readonly pollIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly wagerOpenBetsUrl: string;
  private readonly cookieRefreshIntervalMs: number;
  private readonly pollingHandles = new Map<string, PollingHandle>();
  // Track ongoing polls per credential to prevent concurrent polling of the SAME credential
  // Different credentials can poll concurrently - each credential has its own lock
  private readonly activePolls = new Map<string, Promise<void>>();
  private initialized = false;

  constructor(options: PollingServiceOptions) {
    super();
    this.scope = options.scope;
    this.credentialManager = options.credentialManager;
    this.betStore = options.betStore;
    this.pollIntervalMs = options.pollIntervalMs ?? POLLING_INTERVAL_MS;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? POLLING_REQUEST_TIMEOUT_MS;
    this.wagerOpenBetsUrl = options.wagerOpenBetsUrl ?? WAGER_OPEN_BETS_URL;
    this.cookieRefreshIntervalMs = options.cookieRefreshIntervalMs ?? COOKIE_REFRESH_INTERVAL_MS;
  }

  override on<TEvent extends keyof PollingEvents>(
    event: TEvent,
    listener: (payload: PollingEvents[TEvent]) => void
  ): this {
    return super.on(event, listener);
  }

  override once<TEvent extends keyof PollingEvents>(
    event: TEvent,
    listener: (payload: PollingEvents[TEvent]) => void
  ): this {
    return super.once(event, listener);
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.betStore.init();
    await this.credentialManager.init();

    const credentials = await this.credentialManager.listCredentials();
    credentials.forEach((credential) => {
      this.startPolling(credential);
    });

    this.credentialManager.on("credential:added", (payload) => {
      this.startPolling(payload);
    });

    this.credentialManager.on("credential:updated", (payload) => {
      this.restartPolling(payload);
    });

    this.credentialManager.on("credential:refreshed", (payload) => {
      this.restartPolling(payload);
    });

    this.credentialManager.on("credential:deleted", (payload) => {
      this.stopPolling(payload.username);
      void this.betStore.deleteByCredential(payload.username);
    });

    this.initialized = true;
  }

  notifyNewBet(record: BetRecord, credential: CredentialEventPayload): void {
    this.emit("bet:new", { record, credential });
  }

  private startPolling(credential: CredentialEventPayload): void {
    this.stopPolling(credential.username);

    const timer = setInterval(() => {
      void this.pollCredential(credential).catch((error) => {
        console.error(
          `[${this.scope}] Polling error for credential ${credential.username}:`,
          error
        );
      });
    }, this.pollIntervalMs);

    this.pollingHandles.set(credential.username, { timer, credential });
    void this.pollCredential(credential).catch((error) => {
      console.error(
        `[${this.scope}] Polling error for credential ${credential.username}:`,
        error
      );
    });
  }

  private restartPolling(credential: CredentialEventPayload): void {
    this.startPolling(credential);
  }

  private stopPolling(username: string): void {
    const handle = this.pollingHandles.get(username);
    if (handle) {
      clearInterval(handle.timer);
      this.pollingHandles.delete(username);
    }
  }

  private async pollCredential(
    credential: CredentialEventPayload
  ): Promise<void> {
    const username = credential.username;
    
    // Check if cookie needs refresh (24 hours or error-based)
    const refreshCheck = this.shouldRefreshCookie(credential);
    if (refreshCheck.needsRefresh) {
      try {
        console.info(
          `[${this.scope}] Refreshing cookie for credential "${username}" (${refreshCheck.reason})`
        );
        const refreshed = await this.credentialManager.refreshCredential(username);
        // Update the credential in the polling handle
        const handle = this.pollingHandles.get(username);
        if (handle) {
          handle.credential = refreshed;
        }
        credential = refreshed; // Use refreshed credential for this poll
      } catch (error) {
        console.error(
          `[${this.scope}] Failed to refresh cookie for credential "${username}":`,
          error
        );
        // Continue with old credential - will retry on next error
      }
    }
    
    // Prevent concurrent polls for the SAME credential
    // This ensures: if credential A polls and gets ticket 123, and before it's saved
    // credential A polls again (500ms later) and also gets ticket 123, we skip the second poll
    // Different credentials can poll concurrently - each has its own lock
    const existingPoll = this.activePolls.get(username);
    if (existingPoll) {
      console.info(
        `[${this.scope}] Poll already in progress for credential "${username}", skipping this poll cycle`
      );
      return;
    }

    // Create and track the poll promise
    // Note: Different credentials will have different entries in activePolls,
    // allowing them to poll concurrently
    const pollPromise = this.executePoll(credential);
    this.activePolls.set(username, pollPromise);

    try {
      await pollPromise;
    } catch (error) {
      // If poll failed with auth error, refresh cookie and retry once
      if (this.isAuthError(error)) {
        try {
          console.info(
            `[${this.scope}] Authentication error detected for "${username}", refreshing cookie...`
          );
          const refreshed = await this.credentialManager.refreshCredential(username);
          // Update the credential in the polling handle
          const handle = this.pollingHandles.get(username);
          if (handle) {
            handle.credential = refreshed;
          }
          // Retry poll with refreshed credential
          await this.executePoll(refreshed);
        } catch (refreshError) {
          console.error(
            `[${this.scope}] Failed to refresh cookie after auth error for "${username}":`,
            refreshError
          );
          throw error; // Re-throw original error
        }
      } else {
        throw error; // Re-throw non-auth errors
      }
    } finally {
      // Only remove if this is still the current poll (not a newer one)
      if (this.activePolls.get(username) === pollPromise) {
        this.activePolls.delete(username);
      }
    }
  }

  private async executePoll(
    credential: CredentialEventPayload
  ): Promise<void> {
    console.info(
      `[${this.scope}] Polling credential "${credential.username}"`
    );

    const response = await axios.get(this.wagerOpenBetsUrl, {
      headers: {
        ...DEFAULT_HEADERS,
        Cookie: credential.cookie,
      },
      responseType: "json",
      timeout: this.requestTimeoutMs,
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const data = response.data as { result?: OpenBet[] };
    const results = Array.isArray(data.result) ? data.result : [];
    console.info(
      `[${this.scope}] Polling credential "${credential.username}" returned ${results.length} result(s)`
    );

    // Process bets from the same credential sequentially to prevent race conditions
    // Example: If the same ticket appears twice in the response, we process one at a time
    // Different credentials process their bets in parallel (each has its own lock in storage)
    for (const item of results) {
      const record = await this.betStore.recordBetIfNew(
        credential.username,
        item
      );

      if (record) {
        console.log(
          `[${this.scope}] Stored new bet for ${record.credentialUsername} with ticket number ${record.ticketNumber}`
        );
        this.notifyNewBet(record, credential);
      } else {
        console.info(
          `[${this.scope}] Duplicate bet ignored for ${credential.username} (ticket number ${item.TicketNumber})`
        );
      }
    }

    if (results.length === 0) {
      console.info(
        `[${this.scope}] No new bets found for ${credential.username}`
      );
    }
  }

  private shouldRefreshCookie(
    credential: CredentialEventPayload
  ): { needsRefresh: boolean; reason?: string } {
    const now = new Date();
    const lastVerified = new Date(credential.lastVerifiedAt);
    const timeSinceLastRefresh = now.getTime() - lastVerified.getTime();

    // Refresh if cookie is older than 24 hours
    if (timeSinceLastRefresh >= this.cookieRefreshIntervalMs) {
      return {
        needsRefresh: true,
        reason: `cookie is ${Math.round(timeSinceLastRefresh / (60 * 60 * 1000))} hours old`,
      };
    }

    return { needsRefresh: false };
  }

  private isAuthError(error: unknown): boolean {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      // 401 Unauthorized, 403 Forbidden, or any 4xx that might indicate auth issues
      return status === 401 || status === 403 || (status !== undefined && status >= 400 && status < 500);
    }
    return false;
  }
}

export const mainPollingService = new ScopedPollingService({
  scope: "main",
  credentialManager,
  betStore: getBetStore("main"),
});

export const angelPollingService = new ScopedPollingService({
  scope: "angels",
  credentialManager: angelCredentialManager,
  betStore: getBetStore("angels"),
});

