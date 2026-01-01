import axios from "axios";
import { EventEmitter } from "events";
import {
  POLLING_INTERVAL_MS,
  POLLING_REQUEST_TIMEOUT_MS,
  GETDOWN_OPEN_BETS_URL,
  GETDOWN_APP_TOKEN,
  GETDOWN_VALIDATE_TOKEN_URL,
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
  "Accept-Encoding": "gzip, deflate, br",
  "Sec-Ch-Ua": '"Google Chrome";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"macOS"',
  "Sec-Ch-Ua-Full-Version": "143.0.7499.170",
  "Sec-Ch-Ua-Full-Version-List": '"Google Chrome";v="143.0.7499.170", "Chromium";v="143.0.7499.170", "Not A(Brand";v="24.0.0.0"',
  "Sec-Ch-Ua-Arch": '"x86"',
  "Sec-Ch-Ua-Bitness": '"64"',
  "Sec-Ch-Ua-Model": '""',
  "Sec-Ch-Ua-Platform-Version": '"15.3.1"',
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Dest": "empty",
  Referer: "https://getdown247.com/BetSlip/",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  Apptoken: GETDOWN_APP_TOKEN,
  "Locker-Captcha-Validated": "",
  "Locker-Status": "",
  Priority: "u=1, i",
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
  openBetsUrl?: string;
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
  private readonly openBetsUrl: string;
  private readonly cookieRefreshIntervalMs: number;
  private readonly pollingHandles = new Map<string, PollingHandle>();
  // Track ongoing polls per credential to prevent concurrent polling of the SAME credential
  // Different credentials can poll concurrently - each credential has its own lock
  private readonly activePolls = new Map<string, Promise<void>>();
  // Track when polls started to detect stuck polls
  private readonly pollStartTimes = new Map<string, number>();
  private cleanupInterval?: NodeJS.Timeout;
  private initialized = false;

  constructor(options: PollingServiceOptions) {
    super();
    this.scope = options.scope;
    this.credentialManager = options.credentialManager;
    this.betStore = options.betStore;
    this.pollIntervalMs = options.pollIntervalMs ?? POLLING_INTERVAL_MS;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? POLLING_REQUEST_TIMEOUT_MS;
    this.openBetsUrl = options.openBetsUrl ?? GETDOWN_OPEN_BETS_URL;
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

    // Start periodic cleanup to detect and clear stuck polls
    this.startCleanupInterval();

    this.initialized = true;
  }

  private startCleanupInterval(): void {
    // Run cleanup every 30 seconds to detect stuck polls
    this.cleanupInterval = setInterval(() => {
      this.cleanupStuckPolls();
    }, 30000);
  }

  private cleanupStuckPolls(): void {
    const MAX_POLL_DURATION_MS = this.requestTimeoutMs + 10000; // Request timeout + 10 seconds buffer
    const now = Date.now();
    
    for (const [username, startTime] of this.pollStartTimes.entries()) {
      const duration = now - startTime;
      if (duration > MAX_POLL_DURATION_MS) {
        console.warn(
          `[${this.scope}] Detected stuck poll for credential "${username}" (running for ${duration}ms), clearing...`
        );
        // Force remove from activePolls and pollStartTimes
        this.activePolls.delete(username);
        this.pollStartTimes.delete(username);
      }
    }
  }

  stop(): void {
    // Clear cleanup interval
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = undefined;
    }
    
    // Stop all polling handles
    for (const handle of this.pollingHandles.values()) {
      clearInterval(handle.timer);
    }
    this.pollingHandles.clear();
    
    // Clear active polls tracking
    this.activePolls.clear();
    this.pollStartTimes.clear();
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

    // Create a timeout wrapper to ensure the poll always completes
    // This prevents polls from getting stuck indefinitely
    const MAX_POLL_DURATION_MS = this.requestTimeoutMs + 5000; // Request timeout + 5 seconds buffer
    const pollWithTimeout = async (): Promise<void> => {
      const timeoutPromise = new Promise<void>((_, reject) => {
        setTimeout(() => {
          reject(new Error(`Poll timeout after ${MAX_POLL_DURATION_MS}ms for credential "${username}"`));
        }, MAX_POLL_DURATION_MS);
      });

      return Promise.race([
        this.executePoll(credential),
        timeoutPromise,
      ]);
    };

    // Create and track the poll promise
    // Note: Different credentials will have different entries in activePolls,
    // allowing them to poll concurrently
    const pollPromise = pollWithTimeout();
    this.activePolls.set(username, pollPromise);
    this.pollStartTimes.set(username, Date.now());

    try {
      await pollPromise;
    } catch (error) {
      // Log timeout errors specifically
      if (error instanceof Error && error.message.includes('timeout')) {
        console.error(
          `[${this.scope}] Poll timeout for credential "${username}":`,
          error.message
        );
      }
      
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
          // Retry poll with refreshed credential (with timeout wrapper)
          const retryPollWithTimeout = async (): Promise<void> => {
            const timeoutPromise = new Promise<void>((_, reject) => {
              setTimeout(() => {
                reject(new Error(`Retry poll timeout after ${MAX_POLL_DURATION_MS}ms for credential "${username}"`));
              }, MAX_POLL_DURATION_MS);
            });
            return Promise.race([
              this.executePoll(refreshed),
              timeoutPromise,
            ]);
          };
          await retryPollWithTimeout();
        } catch (refreshError) {
          console.error(
            `[${this.scope}] Failed to refresh cookie after auth error for "${username}":`,
            refreshError
          );
          // Don't re-throw - allow polling to continue on next cycle
        }
      } else {
        // Log other errors but don't throw - allow polling to continue
        console.error(
          `[${this.scope}] Poll error for credential "${username}":`,
          error instanceof Error ? error.message : String(error)
        );
      }
    } finally {
      // Always remove from activePolls to prevent stuck polls
      // Only remove if this is still the current poll (not a newer one)
      if (this.activePolls.get(username) === pollPromise) {
        this.activePolls.delete(username);
        this.pollStartTimes.delete(username);
      }
    }
  }

  private async executePoll(
    credential: CredentialEventPayload
  ): Promise<void> {
    console.info(
      `[${this.scope}] Polling credential "${credential.username}"`
    );

    // Build headers with player token if available
    const headers: Record<string, string> = {
      ...DEFAULT_HEADERS,
      Cookie: credential.cookie,
    };
    
    // Add player token header if available
    if (credential.playerToken) {
      headers["Playertoken"] = credential.playerToken;
    }

    let response;
    try {
      response = await axios.get(this.openBetsUrl, {
        headers,
        responseType: "json",
        timeout: this.requestTimeoutMs,
        validateStatus: (status) => status >= 200 && status < 400,
        maxRedirects: 5, // Allow redirects but check the final URL
      });
    } catch (error) {
      // If we get a redirect error (302), it means cookie expired
      if (axios.isAxiosError(error) && error.response?.status === 302) {
        throw new Error('Cookie expired - redirect detected (302)');
      }
      throw error;
    }

    // Check if response was redirected to a different page (indicates expired cookie)
    const finalUrl = (response.request as any)?.res?.responseUrl || 
                     (response.request as any)?.responseURL ||
                     response.config?.url;
    const requestUrl = this.openBetsUrl;
    if (finalUrl && typeof finalUrl === 'string' && !finalUrl.includes('OpenBets')) {
      // Response was redirected to a different page (likely login page)
      throw new Error(`Cookie expired - response redirected from ${requestUrl} to ${finalUrl}`);
    }

    // getdown247 returns a direct array, not wrapped in { result: [...] }
    const data = response.data;
    
    // Log detailed response info for debugging
    if (!data) {
      console.warn(
        `[${this.scope}] Empty API response for credential "${credential.username}"`
      );
    }
    
    // Handle both array format (getdown247) and { result: [...] } format (legacy)
    const bets: OpenBet[] = Array.isArray(data) 
      ? data 
      : (Array.isArray((data as any)?.result) ? (data as any).result : []);
    
    // Log more details when no results are returned
    if (bets.length === 0) {
      console.info(
        `[${this.scope}] Polling credential "${credential.username}" returned 0 bet(s). Response status: ${response.status}`
      );
    } else {
      console.info(
        `[${this.scope}] Polling credential "${credential.username}" returned ${bets.length} bet(s)`
      );
    }

    // Process bets from the same credential sequentially to prevent race conditions
    // Note: getdown247 format already has DESCRIPTION as an array (no merging needed)
    for (const bet of bets) {
      const record = await this.betStore.recordBetIfNew(
        credential.username,
        bet
      );

      if (record) {
        const descriptionPreview = bet.DESCRIPTION.length > 0
          ? `${bet.DESCRIPTION.length} leg(s): ${bet.DESCRIPTION[0].substring(0, 50)}`
          : "No description";
        console.log(
          `[${this.scope}] Stored new bet for ${record.credentialUsername} with ticket number ${record.ticketNumber} (${descriptionPreview}...)`
        );
        this.notifyNewBet(record, credential);
      } else {
        const descriptionPreview = bet.DESCRIPTION.length > 0
          ? `${bet.DESCRIPTION.length} leg(s): ${bet.DESCRIPTION[0].substring(0, 50)}`
          : "No description";
        console.info(
          `[${this.scope}] Duplicate bet ignored for ${credential.username} (ticket ${bet.TICKET_ID}, ${descriptionPreview}...)`
        );
      }
    }

    if (bets.length === 0) {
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
      // 302 Redirect, 401 Unauthorized, 403 Forbidden, or any 4xx that might indicate auth issues
      if (status === 302 || status === 401 || status === 403) {
        return true;
      }
      // Check error message for cookie expiration indicators
      const errorMessage = error.message || String(error);
      if (errorMessage.includes('Cookie expired') || errorMessage.includes('redirect')) {
        return true;
      }
      // Any 4xx status might indicate auth issues
      if (status !== undefined && status >= 400 && status < 500) {
        return true;
      }
    }
    // Check if it's a regular Error with cookie expiration message
    if (error instanceof Error) {
      const errorMessage = error.message || String(error);
      if (errorMessage.includes('Cookie expired') || errorMessage.includes('redirect')) {
        return true;
      }
    }
    return false;
  }

  /**
   * Validates the player token with the getdown247 API
   * Returns true if the token is valid, false otherwise
   */
  private async validateToken(credential: CredentialEventPayload): Promise<boolean> {
    if (!credential.playerToken) {
      console.warn(
        `[${this.scope}] No player token available for credential "${credential.username}"`
      );
      return false;
    }

    try {
      const response = await axios.post(
        GETDOWN_VALIDATE_TOKEN_URL,
        JSON.stringify(credential.playerToken),
        {
          headers: {
            ...DEFAULT_HEADERS,
            Cookie: credential.cookie,
            Playertoken: credential.playerToken,
          },
          timeout: this.requestTimeoutMs,
          validateStatus: (status) => status >= 200 && status < 400,
        }
      );

      console.info(
        `[${this.scope}] Token validation for "${credential.username}": status=${response.status}`
      );

      return response.status === 200;
    } catch (error) {
      console.error(
        `[${this.scope}] Token validation failed for "${credential.username}":`,
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }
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

