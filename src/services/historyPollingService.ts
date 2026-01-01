import axios from "axios";
import { EventEmitter } from "events";
import {
  POLLING_INTERVAL_MS,
  POLLING_REQUEST_TIMEOUT_MS,
} from "../config/env";
import { getHistoryStore } from "../storage";
import {
  angelCredentialManager,
  credentialManager,
  CredentialEventPayload,
} from "./credentialManager";
import { HistoryRecord, HistoryStore, HistoryWager } from "../types/history";
import { getBetStore } from "../storage";
import { BetStore } from "../types/bet";

interface HistoryPollingHandle {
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
  Referer: "https://backend.wager47.com/wager/HistoryHelper.aspx",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
};

type PollingScope = "main" | "angels";

interface HistoryPollingServiceOptions {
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
  historyStore: HistoryStore;
  betStore: BetStore;
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
  wagerHistoryUrl?: string;
  cookieRefreshIntervalMs?: number;
}

const COOKIE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const WAGER_HISTORY_URL = "https://backend.wager47.com/wager/HistoryHelper.aspx?Week=0";

class ScopedHistoryPollingService extends EventEmitter {
  private readonly scope: PollingScope;
  private readonly credentialManager: HistoryPollingServiceOptions["credentialManager"];
  private readonly historyStore: HistoryStore;
  private readonly betStore: BetStore;
  private readonly pollIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly wagerHistoryUrl: string;
  private readonly cookieRefreshIntervalMs: number;
  private readonly pollingHandles = new Map<string, HistoryPollingHandle>();
  private readonly activePolls = new Map<string, Promise<void>>();
  private readonly pollStartTimes = new Map<string, number>();
  private cleanupInterval?: NodeJS.Timeout;
  private initialized = false;

  constructor(options: HistoryPollingServiceOptions) {
    super();
    this.scope = options.scope;
    this.credentialManager = options.credentialManager;
    this.historyStore = options.historyStore;
    this.betStore = options.betStore;
    this.pollIntervalMs = options.pollIntervalMs ?? POLLING_INTERVAL_MS;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? POLLING_REQUEST_TIMEOUT_MS;
    this.wagerHistoryUrl = options.wagerHistoryUrl ?? WAGER_HISTORY_URL;
    this.cookieRefreshIntervalMs = options.cookieRefreshIntervalMs ?? COOKIE_REFRESH_INTERVAL_MS;
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.historyStore.init();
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
    });

    this.startCleanupInterval();

    this.initialized = true;
  }

  private startCleanupInterval(): void {
    this.cleanupInterval = setInterval(() => {
      this.cleanupStuckPolls();
    }, 30000);
  }

  private cleanupStuckPolls(): void {
    const MAX_POLL_DURATION_MS = this.requestTimeoutMs + 10000;
    const now = Date.now();
    
    for (const [username, startTime] of this.pollStartTimes.entries()) {
      const duration = now - startTime;
      if (duration > MAX_POLL_DURATION_MS) {
        console.warn(
          `[${this.scope}:history] Detected stuck poll for credential "${username}" (running for ${duration}ms), clearing...`
        );
        this.activePolls.delete(username);
        this.pollStartTimes.delete(username);
      }
    }
  }

  stop(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = undefined;
    }
    
    for (const handle of this.pollingHandles.values()) {
      clearInterval(handle.timer);
    }
    this.pollingHandles.clear();
    
    this.activePolls.clear();
    this.pollStartTimes.clear();
  }

  private startPolling(credential: CredentialEventPayload): void {
    this.stopPolling(credential.username);

    const timer = setInterval(() => {
      void this.pollCredential(credential).catch((error) => {
        console.error(
          `[${this.scope}:history] Polling error for credential ${credential.username}:`,
          error
        );
      });
    }, this.pollIntervalMs);

    this.pollingHandles.set(credential.username, { timer, credential });
    void this.pollCredential(credential).catch((error) => {
      console.error(
        `[${this.scope}:history] Polling error for credential ${credential.username}:`,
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
    
    const refreshCheck = this.shouldRefreshCookie(credential);
    if (refreshCheck.needsRefresh) {
      try {
        console.info(
          `[${this.scope}:history] Refreshing cookie for credential "${username}" (${refreshCheck.reason})`
        );
        const refreshed = await this.credentialManager.refreshCredential(username);
        const handle = this.pollingHandles.get(username);
        if (handle) {
          handle.credential = refreshed;
        }
        credential = refreshed;
      } catch (error) {
        console.error(
          `[${this.scope}:history] Failed to refresh cookie for credential "${username}":`,
          error
        );
      }
    }
    
    const existingPoll = this.activePolls.get(username);
    if (existingPoll) {
      console.info(
        `[${this.scope}:history] Poll already in progress for credential "${username}", skipping this poll cycle`
      );
      return;
    }

    const MAX_POLL_DURATION_MS = this.requestTimeoutMs + 5000;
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

    const pollPromise = pollWithTimeout();
    this.activePolls.set(username, pollPromise);
    this.pollStartTimes.set(username, Date.now());

    try {
      await pollPromise;
    } catch (error) {
      if (error instanceof Error && error.message.includes('timeout')) {
        console.error(
          `[${this.scope}:history] Poll timeout for credential "${username}":`,
          error.message
        );
      }
      
      if (this.isAuthError(error)) {
        try {
          console.info(
            `[${this.scope}:history] Authentication error detected for "${username}", refreshing cookie...`
          );
          const refreshed = await this.credentialManager.refreshCredential(username);
          const handle = this.pollingHandles.get(username);
          if (handle) {
            handle.credential = refreshed;
          }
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
            `[${this.scope}:history] Failed to refresh cookie after auth error for "${username}":`,
            refreshError
          );
        }
      } else {
        console.error(
          `[${this.scope}:history] Poll error for credential "${username}":`,
          error instanceof Error ? error.message : String(error)
        );
      }
    } finally {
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
      `[${this.scope}:history] Polling history for credential "${credential.username}"`
    );

    let response;
    try {
      response = await axios.get(this.wagerHistoryUrl, {
        headers: {
          ...DEFAULT_HEADERS,
          Cookie: credential.cookie,
        },
        responseType: "json",
        timeout: this.requestTimeoutMs,
        validateStatus: (status) => status >= 200 && status < 400,
        maxRedirects: 5,
      });
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 302) {
        throw new Error('Cookie expired - redirect detected (302)');
      }
      throw error;
    }

    const finalUrl = (response.request as any)?.res?.responseUrl || 
                     (response.request as any)?.responseURL ||
                     response.config?.url;
    const requestUrl = this.wagerHistoryUrl;
    if (finalUrl && typeof finalUrl === 'string' && !finalUrl.includes('HistoryHelper.aspx')) {
      throw new Error(`Cookie expired - response redirected from ${requestUrl} to ${finalUrl}`);
    }

    const data = response.data as { result?: any };
    
    if (!data || typeof data !== 'object' || !data.result) {
      console.warn(
        `[${this.scope}:history] Unexpected API response format for credential "${credential.username}":`,
        typeof data,
        data
      );
      return;
    }

    const historyData = data.result;
    if (!historyData.details || !Array.isArray(historyData.details)) {
      console.info(
        `[${this.scope}:history] No history details found for credential "${credential.username}"`
      );
      return;
    }

    // Get current EST time
    const nowEST = this.getCurrentESTTime();
    
    // Process all wagers from all days
    let processedCount = 0;
    for (const day of historyData.details) {
      if (!day.wager || !Array.isArray(day.wager)) {
        continue;
      }

      for (const wager of day.wager) {
        // Check if game time is past current EST time
        if (wager.details && wager.details.length > 0) {
          const firstDetail = wager.details[0];
          const gameDateTime = this.parseGameDateTime(firstDetail.GameDate, firstDetail.GameTime);
          
          // Only record history for bets where game time has passed
          if (gameDateTime && gameDateTime <= nowEST) {
            const record = await this.historyStore.recordHistoryIfNew(
              credential.username,
              wager
            );

            if (record) {
              processedCount++;
              console.log(
                `[${this.scope}:history] Stored new history record for ${record.credentialUsername} with ticket ${record.ticketNumber} (${record.result})`
              );
            }
          }
        }
      }
    }

    if (processedCount === 0) {
      console.info(
        `[${this.scope}:history] No new history records found for ${credential.username}`
      );
    } else {
      console.info(
        `[${this.scope}:history] Processed ${processedCount} new history record(s) for ${credential.username}`
      );
    }
  }

  private parseGameDateTime(gameDate: string, gameTime: string): Date | null {
    try {
      // Parse date like "11/17/2025" and time like "07:00 PM"
      // The date/time from the API is in EST/EDT
      const [month, day, year] = gameDate.split('/').map(Number);
      const timeMatch = gameTime.match(/(\d+):(\d+)\s*(AM|PM)/i);
      
      if (!timeMatch) {
        return null;
      }
      
      let hours = parseInt(timeMatch[1], 10);
      const minutes = parseInt(timeMatch[2], 10);
      const period = timeMatch[3].toUpperCase();
      
      if (period === 'PM' && hours !== 12) {
        hours += 12;
      } else if (period === 'AM' && hours === 12) {
        hours = 0;
      }
      
      // Create a Date object representing this time in EST
      // EST is UTC-5, so to represent EST time as UTC, we add 5 hours
      // Example: 7:00 PM EST on 11/17 = 12:00 AM UTC on 11/18
      const estOffsetHours = 5; // EST is UTC-5
      const utcHours = hours + estOffsetHours;
      let utcDay = day;
      let utcMonth = month - 1;
      let utcYear = year;
      
      // Handle day/month overflow
      if (utcHours >= 24) {
        utcDay++;
        if (utcDay > new Date(year, month, 0).getDate()) {
          utcDay = 1;
          utcMonth++;
          if (utcMonth >= 12) {
            utcMonth = 0;
            utcYear++;
          }
        }
      }
      
      const utcDate = new Date(Date.UTC(utcYear, utcMonth, utcDay, utcHours % 24, minutes));
      return utcDate;
    } catch (error) {
      console.error(`[${this.scope}:history] Error parsing game date/time: ${gameDate} ${gameTime}`, error);
      return null;
    }
  }

  private getCurrentESTTime(): Date {
    const now = new Date(); // UTC time
    // Convert current UTC time to EST representation
    // EST is UTC-5, so we add 5 hours to UTC to get EST time represented as UTC
    const estOffsetMs = 5 * 60 * 60 * 1000; // 5 hours in milliseconds
    const estTime = new Date(now.getTime() + estOffsetMs);
    return estTime;
  }

  private shouldRefreshCookie(
    credential: CredentialEventPayload
  ): { needsRefresh: boolean; reason?: string } {
    const now = new Date();
    const lastVerified = new Date(credential.lastVerifiedAt);
    const timeSinceLastRefresh = now.getTime() - lastVerified.getTime();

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
      if (status === 302 || status === 401 || status === 403) {
        return true;
      }
      const errorMessage = error.message || String(error);
      if (errorMessage.includes('Cookie expired') || errorMessage.includes('redirect')) {
        return true;
      }
      if (status !== undefined && status >= 400 && status < 500) {
        return true;
      }
    }
    if (error instanceof Error) {
      const errorMessage = error.message || String(error);
      if (errorMessage.includes('Cookie expired') || errorMessage.includes('redirect')) {
        return true;
      }
    }
    return false;
  }
}

export const mainHistoryPollingService = new ScopedHistoryPollingService({
  scope: "main",
  credentialManager,
  historyStore: getHistoryStore("main"),
  betStore: getBetStore("main"),
});

export const angelHistoryPollingService = new ScopedHistoryPollingService({
  scope: "angels",
  credentialManager: angelCredentialManager,
  historyStore: getHistoryStore("angels"),
  betStore: getBetStore("angels"),
});

