import { Telegraf, Markup } from "telegraf";
import type {
  Context,
  NarrowedContext,
} from "telegraf";
import type {
  Update,
  CallbackQuery,
  Message,
} from "telegraf/typings/core/types/typegram";
import { CredentialManager, CredentialError } from "./credentialManager";
import type { CredentialEventPayload, SanitizedCredential } from "./credentialManager";
import type { BetRecord, BetStore } from "../types/bet";
import type { ChatSubscriptionStore } from "../types/chatSubscription";
import { parseBetDescription, formatPlacedDate, formatGameDate, isGameTimePast } from "../utils/betParser";

type BotScope = "main" | "angels";

type BotContext = Context<Update>;
type CallbackContext = NarrowedContext<
  BotContext,
  Update.CallbackQueryUpdate<CallbackQuery>
>;
type TextContext = NarrowedContext<
  BotContext,
  Update.MessageUpdate<Message.TextMessage>
>;
type MyChatMemberContext = NarrowedContext<
  BotContext,
  Update.MyChatMemberUpdate
>;

type SessionMode =
  | "awaitingAddCredential"
  | "awaitingEditPassword"
  | null;

interface SessionState {
  mode: SessionMode;
  targetUsername?: string;
}

type DynamicCallbackAction =
  | "viewCredential"
  | "viewCookie"
  | "editSelect"
  | "deleteSelect";

interface DynamicCallbackMeta {
  action: DynamicCallbackAction;
  chatId: number;
  username: string;
  createdAt: number;
  source: string;
}

interface TelegramBotConfig {
  token?: string | null;
  scope: BotScope;
  credentialManager: CredentialManager;
  pollingService: {
    on(
      event: "bet:new",
      listener: (payload: { record: BetRecord; credential: CredentialEventPayload }) => void
    ): unknown;
  };
  chatSubscriptionStore: ChatSubscriptionStore;
  betStore: BetStore;
  readonlySources?: Array<{
    id: string;
    manager: CredentialManager;
    pollingService?: {
      on(
        event: "bet:new",
        listener: (payload: { record: BetRecord; credential: CredentialEventPayload }) => void
      ): unknown;
    };
    label?: string;
  }>;
  managedLabel?: string;
  allowedChatIds?: number[];
}

const STATIC_ACTIONS = {
  MENU: "menu",
  ADD: "add",
  VIEW_LIST: "view_list",
  EDIT_LIST: "edit_list",
  DELETE_LIST: "delete_list",
} as const;

const CALLBACK_CLEANUP_MS = 5 * 60 * 1000;

// Retry configuration
const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 1000; // 1 second
const MAX_RETRY_DELAY_MS = 60 * 1000; // 60 seconds
const RETRY_MULTIPLIER = 2;

interface FailedNotification {
  chatId: number;
  message: string;
  record: BetRecord;
  credential: SanitizedCredential;
  retryCount: number;
  nextRetryAt: number;
  notificationKey: string; // For deduplication: `${credentialUsername}:${ticketNumber}`
}

// Helper function to check if error is retryable
function isRetryableError(error: unknown): { retryable: boolean; retryAfter?: number } {
  if (!error || typeof error !== "object") {
    return { retryable: false };
  }

  const err = error as {
    response?: {
      statusCode?: number;
      error_code?: number;
      parameters?: { retry_after?: number };
    };
    code?: string;
    error_code?: number;
    parameters?: { retry_after?: number };
  };

  // Check for Telegram API rate limit error (429)
  // Telegraf may expose this as error_code or response.statusCode
  const statusCode = err.response?.statusCode ?? err.response?.error_code ?? err.error_code;
  
  if (statusCode === 429) {
    // Rate limited - extract retry_after from parameters
    const retryAfter = err.response?.parameters?.retry_after ?? err.parameters?.retry_after;
    return { retryable: true, retryAfter: retryAfter ? retryAfter * 1000 : undefined };
  }

  // Check for network errors or other transient errors
  if (err.code === "ECONNRESET" || err.code === "ETIMEDOUT" || err.code === "ENOTFOUND") {
    return { retryable: true };
  }

  // Check for 5xx server errors (transient)
  if (statusCode && statusCode >= 500 && statusCode < 600) {
    return { retryable: true };
  }

  return { retryable: false };
}

export class TelegramCredentialBotService {
  private readonly scope: BotScope;
  private readonly credentialManager: CredentialManager;
  private readonly pollingService: TelegramBotConfig["pollingService"];
  private readonly chatSubscriptionStore: ChatSubscriptionStore;
  private readonly betStore: BetStore;
  private readonly bot?: Telegraf<BotContext>;
  private readonly sessionState = new Map<number, SessionState>();
  private readonly chatSubscriptions = new Set<number>();
  private readonly dynamicCallbacks = new Map<string, DynamicCallbackMeta>();
  private readonly readonlySources = new Map<
    string,
    { manager: CredentialManager; pollingService?: TelegramBotConfig["pollingService"]; label: string }
  >();
  private readonly managedLabel: string;
  private readonly allowedChatIds?: Set<number>;
  private launched = false;
  // Track recently notified bets to prevent duplicate notifications
  // Key: `${credentialUsername}:${ticketNumber}`, Value: timestamp
  // Parlay bets are merged before storage, so ticketNumber is unique
  private readonly notifiedBets = new Map<string, number>();
  private readonly NOTIFICATION_DEDUP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
  
  // Track which chats have successfully received each notification
  // Key: `${chatId}:${credentialUsername}:${ticketNumber}`, Value: timestamp
  private readonly successfulChatNotifications = new Map<string, number>();
  
  // Queue for failed notifications that need retry
  // Key: `${chatId}:${credentialUsername}:${ticketNumber}` to prevent duplicates
  private readonly failedNotifications = new Map<string, FailedNotification>();
  private retryInterval?: NodeJS.Timeout;

  constructor(config: TelegramBotConfig) {
    this.scope = config.scope;
    this.credentialManager = config.credentialManager;
    this.pollingService = config.pollingService;
    this.chatSubscriptionStore = config.chatSubscriptionStore;
    this.betStore = config.betStore;
    this.managedLabel =
      config.managedLabel ?? (this.scope === "main" ? "Main" : "Angels");
    this.allowedChatIds = config.allowedChatIds ? new Set(config.allowedChatIds) : undefined;

    if (config.readonlySources) {
      config.readonlySources.forEach(({ id, manager, pollingService, label }) => {
        if (this.readonlySources.has(id)) {
          console.warn(
            `[${this.scope}] Duplicate readonly source id "${id}" ignored.`
          );
          return;
        }
        this.readonlySources.set(id, {
          manager,
          pollingService,
          label: label ?? id,
        });
      });
    }

    if (!config.token) {
      console.warn(
        `[${this.scope}] Telegram bot token missing. Skipping bot startup.`
      );
      this.bot = undefined;
      return;
    }

    this.bot = new Telegraf<BotContext>(config.token);
    this.registerHandlers();
    this.pollingService.on("bet:new", (payload) => {
      void this.broadcastNewBet(payload.record, payload.credential);
    });
    
    // Listen to bet events from readonly sources (e.g., main bot bets for angels bot)
    for (const [sourceId, source] of this.readonlySources.entries()) {
      if (source.pollingService) {
        source.pollingService.on("bet:new", (payload) => {
          // Only broadcast if the credential exists in this readonly source
          void this.broadcastNewBetFromReadonlySource(payload.record, payload.credential, sourceId);
        });
      }
    }
  }

  async init(): Promise<void> {
    if (!this.bot || this.launched) {
      return;
    }

    try {
      // Initialize the chat subscription store
      await this.chatSubscriptionStore.init();

      // Load persisted chat IDs from storage
      const persistedChatIds = await this.chatSubscriptionStore.listChatIds();
      for (const chatId of persistedChatIds) {
        this.chatSubscriptions.add(chatId);
      }
      if (persistedChatIds.length > 0) {
        console.info(
          `[${this.scope}] Loaded ${persistedChatIds.length} persisted chat subscription(s) from storage.`
        );
      }

      await this.bot.launch({ dropPendingUpdates: true });
      this.launched = true;

      // Start retry mechanism for failed notifications
      this.startRetryMechanism();

      process.once("SIGINT", () => void this.stop("SIGINT"));
      process.once("SIGTERM", () => void this.stop("SIGTERM"));
    } catch (error) {
      console.error(
        `[${this.scope}] Failed to launch Telegram bot.`,
        error
      );
    }
  }

  private async stop(signal: string): Promise<void> {
    if (!this.bot || !this.launched) {
      return;
    }

    console.info(`[${this.scope}] Stopping Telegram bot due to ${signal}`);
    
    // Stop retry mechanism
    if (this.retryInterval) {
      clearInterval(this.retryInterval);
      this.retryInterval = undefined;
    }
    
    await this.bot.stop();
    this.launched = false;
  }

  private startRetryMechanism(): void {
    // Check for failed notifications every 30 seconds
    this.retryInterval = setInterval(() => {
      void this.processFailedNotifications();
    }, 30 * 1000).unref();
  }

  private async processFailedNotifications(): Promise<void> {
    if (this.failedNotifications.size === 0 || !this.bot) {
      return;
    }

    const now = Date.now();
    const toRetry: FailedNotification[] = [];

    for (const notification of this.failedNotifications.values()) {
      if (notification.nextRetryAt <= now) {
        toRetry.push(notification);
      }
    }

    if (toRetry.length === 0) {
      return;
    }

    console.info(
      `[${this.scope}] Retrying ${toRetry.length} failed notification(s)`
    );

    for (const notification of toRetry) {
      await this.retrySendNotification(notification);
    }
  }

  private async retrySendNotification(
    notification: FailedNotification
  ): Promise<void> {
    if (!this.bot) {
      return;
    }

    const queueKey = `${notification.chatId}:${notification.notificationKey}`;

    // Check if this notification was already successfully sent (deduplication)
    const lastNotified = this.notifiedBets.get(notification.notificationKey);
    const now = Date.now();
    if (lastNotified && (now - lastNotified) < this.NOTIFICATION_DEDUP_WINDOW_MS) {
      // Already notified - remove from queue and skip
      this.failedNotifications.delete(queueKey);
      console.info(
        `[${this.scope}] Skipping duplicate notification retry for chat ${notification.chatId}, bet ${notification.record.ticketNumber} (already sent)`
      );
      return;
    }

    // Check if THIS specific chat already received this notification
    const chatNotificationKey = `${notification.chatId}:${notification.notificationKey}`;
    const lastChatNotified = this.successfulChatNotifications.get(chatNotificationKey);
    if (lastChatNotified && (now - lastChatNotified) < this.NOTIFICATION_DEDUP_WINDOW_MS) {
      // This chat already received this notification - skip and remove from queue
      this.failedNotifications.delete(queueKey);
      console.info(
        `[${this.scope}] Chat ${notification.chatId} already received notification for bet ${notification.record.ticketNumber}, skipping duplicate retry`
      );
      return;
    }

    try {
      await this.bot.telegram.sendMessage(notification.chatId, notification.message, {
        parse_mode: "Markdown",
      });

      // Success - mark THIS chat as notified and remove from failed queue
      this.successfulChatNotifications.set(chatNotificationKey, now);
      this.failedNotifications.delete(queueKey);
      
      // Also mark the bet as notified (for broadcast-level deduplication)
      this.notifiedBets.set(notification.notificationKey, now);
      
      console.info(
        `[${this.scope}] Successfully retried notification to chat ${notification.chatId} for bet ${notification.record.ticketNumber}`
      );
    } catch (error) {
      const retryInfo = isRetryableError(error);
      
      if (retryInfo.retryable && notification.retryCount < MAX_RETRIES) {
        // Calculate next retry delay
        const retryAfter = retryInfo.retryAfter;
        const delay = retryAfter
          ? retryAfter
          : Math.min(
              INITIAL_RETRY_DELAY_MS * Math.pow(RETRY_MULTIPLIER, notification.retryCount),
              MAX_RETRY_DELAY_MS
            );

        notification.retryCount++;
        notification.nextRetryAt = Date.now() + delay;

        // Update the queue entry
        this.failedNotifications.set(queueKey, notification);

        console.warn(
          `[${this.scope}] Retry ${notification.retryCount}/${MAX_RETRIES} failed for chat ${notification.chatId}, bet ${notification.record.ticketNumber}, will retry in ${Math.round(delay / 1000)}s:`,
          error instanceof Error ? error.message : String(error)
        );
      } else {
        // Max retries exceeded or non-retryable error - remove from queue
        this.failedNotifications.delete(queueKey);
        console.error(
          `[${this.scope}] Failed to send notification to chat ${notification.chatId}, bet ${notification.record.ticketNumber} after ${notification.retryCount} retries:`,
          error
        );
      }
    }
  }

  private registerHandlers(): void {
    if (!this.bot) {
      return;
    }

    this.bot.start(async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      const scopeName = this.scope === "main" ? "Main" : "Angels";
      await ctx.reply(
        `👋 Welcome to the Wager47 Bot!\n\n` +
        `Get started by adding your account credentials to begin tracking your open bets. ` +
        `Use the menu below to manage your credentials and view your bets.`,
        this.buildMenuKeyboard()
      );
    });

    this.bot.command("menu", async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      this.sessionState.delete(chatId);
      await ctx.reply("Select an option below.", this.buildMenuKeyboard());
    });

    this.bot.command("sync", async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await ctx.reply(
        `✅ This chat has been synced and will receive notifications.\n\n` +
        `Chat ID: \`${chatId}\``,
        { parse_mode: "Markdown" }
      );
    });

    this.bot.on("text", async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await this.handleTextMessage(ctx);
    });

    this.bot.on("my_chat_member", async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.handleChatMembershipUpdate(ctx);
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.MENU), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      this.sessionState.delete(chatId);
      await ctx.reply("Select an option below.", this.buildMenuKeyboard());
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.ADD), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      this.sessionState.set(chatId, { mode: "awaitingAddCredential" });
      await ctx.reply(
        "Send the credential in the format <code>username,password</code> (you can use a newline instead of a comma).",
        { parse_mode: "HTML" }
      );
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.VIEW_LIST), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      await this.handleListCredentials(ctx, chatId, "view");
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.EDIT_LIST), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      await this.handleListCredentials(ctx, chatId, "edit");
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.DELETE_LIST), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      await this.handleListCredentials(ctx, chatId, "delete");
    });

    this.bot.on(
      "callback_query",
      async (ctx: CallbackContext, next: () => Promise<void>) => {
        const callback = ctx.callbackQuery;
        if (
          !("data" in callback) ||
          typeof callback.data !== "string" ||
          callback.data.length === 0
        ) {
        return next();
      }
        const data = callback.data;

      const meta = this.dynamicCallbacks.get(data);
      if (!meta) {
        return next();
      }

      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      if (!this.isChatIdAllowed(chatId)) {
        return;
      }
      await this.registerChat(chatId);

      if (meta.chatId !== chatId) {
        await this.safeAnswerCallback(ctx, "This action is no longer valid.", {
          show_alert: true,
        });
        this.dynamicCallbacks.delete(data);
        return;
      }

      switch (meta.action) {
        case "viewCredential":
          await this.handleViewCredential(ctx, meta.username, meta.source);
          break;
        case "viewCookie":
          await this.handleViewCookie(ctx, meta.username, meta.source);
          break;
        case "editSelect":
          await this.handleEditSelection(ctx, meta.username, meta.source);
          break;
        case "deleteSelect":
          await this.handleDeleteSelection(ctx, meta.username, meta.source);
          break;
        default:
          await this.safeAnswerCallback(ctx, "Unsupported action.");
      }

      this.dynamicCallbacks.delete(data);
      }
    );

    setInterval(() => {
      const now = Date.now();
      for (const [key, value] of this.dynamicCallbacks.entries()) {
        if (now - value.createdAt > CALLBACK_CLEANUP_MS) {
          this.dynamicCallbacks.delete(key);
        }
      }
    }, CALLBACK_CLEANUP_MS).unref();
  }

  private actionKey(action: string): string {
    return `${this.scope}:${action}`;
  }

  private createDynamicCallback(
    action: DynamicCallbackAction,
    chatId: number,
    username: string,
    source: string
  ): string {
    const randomId = Math.random().toString(36).slice(2, 10);
    const callbackData = `${this.scope}:${action}:${randomId}`;
    this.dynamicCallbacks.set(callbackData, {
      action,
      chatId,
      username,
      createdAt: Date.now(),
      source,
    });
    return callbackData;
  }

  private async safeAnswerCallback(
    ctx: CallbackContext,
    ...args: Parameters<CallbackContext["answerCbQuery"]>
  ): Promise<void> {
    try {
      await ctx.answerCbQuery(...args);
    } catch (error) {
      console.warn(
        `[${this.scope}] Failed to answer callback query.`,
        error
      );
    }
  }

  private async safeEditMessage(
    ctx: TextContext,
    message: Message.TextMessage,
    text: string,
    extra?: Parameters<typeof ctx.telegram.editMessageText>[4]
  ): Promise<void> {
    try {
      await ctx.telegram.editMessageText(
        message.chat.id,
        message.message_id,
        undefined,
        text,
        extra
      );
    } catch (error) {
      console.warn(
        `[${this.scope}] Failed to edit message ${message.message_id}.`,
        error
      );
    }
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof CredentialError) {
      return error.message;
    }
    if (error instanceof Error) {
      return error.message;
    }
    return "Unknown error occurred.";
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  private getCredentialManagerForSource(
    source: string
  ): CredentialManager | undefined {
    if (source === "managed") {
      return this.credentialManager;
    }
    return this.readonlySources.get(source)?.manager;
  }

  private canModifySource(source: string): boolean {
    return source === "managed";
  }

  private getChatId(context: { chat?: { id: number } }): number | undefined {
    return context.chat?.id;
  }

  private isChatIdAllowed(chatId: number): boolean {
    // If no allowedChatIds is set, allow all (backward compatibility)
    if (!this.allowedChatIds) {
      return true;
    }
    return this.allowedChatIds.has(chatId);
  }

  private async requireCallbackChatId(
    ctx: CallbackContext
  ): Promise<number | undefined> {
    const chatId = this.getChatId(ctx);
    if (chatId === undefined) {
      await this.safeAnswerCallback(ctx, "Chat context unavailable.", {
        show_alert: true,
      });
      return undefined;
    }
    return chatId;
  }

  private buildMenuKeyboard() {
    return Markup.inlineKeyboard(
      [
        Markup.button.callback("➕ Add Credential", this.actionKey(STATIC_ACTIONS.ADD)),
        Markup.button.callback("📄 View Credentials", this.actionKey(STATIC_ACTIONS.VIEW_LIST)),
        Markup.button.callback("✏️ Edit Credential", this.actionKey(STATIC_ACTIONS.EDIT_LIST)),
        Markup.button.callback("🗑️ Delete Credential", this.actionKey(STATIC_ACTIONS.DELETE_LIST)),
      ],
      { columns: 1 }
    );
  }

  private async registerChat(chatId: number): Promise<void> {
    if (!this.chatSubscriptions.has(chatId)) {
      this.chatSubscriptions.add(chatId);
      try {
        await this.chatSubscriptionStore.addChatId(chatId);
        console.info(`[${this.scope}] Registered chat ${chatId} for notifications.`);
      } catch (error) {
        console.error(
          `[${this.scope}] Failed to persist chat ${chatId} subscription:`,
          error
        );
        // Continue anyway - the chat is in memory
      }
    }
  }

  private async unregisterChat(chatId: number): Promise<void> {
    if (this.chatSubscriptions.delete(chatId)) {
      try {
        await this.chatSubscriptionStore.removeChatId(chatId);
        console.info(
          `[${this.scope}] Removed chat ${chatId} from notification subscribers.`
        );
      } catch (error) {
        console.error(
          `[${this.scope}] Failed to remove chat ${chatId} subscription:`,
          error
        );
        // Continue anyway - the chat is removed from memory
      }
    }
  }

  private async handleChatMembershipUpdate(ctx: MyChatMemberContext): Promise<void> {
    const status = ctx.update.my_chat_member.new_chat_member.status;
    const chatId = this.getChatId(ctx);
    if (chatId === undefined) {
      return;
    }

    if (status === "kicked" || status === "left") {
      await this.unregisterChat(chatId);
    } else if (status === "member" || status === "administrator") {
      await this.registerChat(chatId);
    }
  }

  private async handleTextMessage(ctx: TextContext): Promise<void> {
    const chatId = this.getChatId(ctx);
    if (chatId === undefined) {
      return;
    }
    const session = this.sessionState.get(chatId);

    if (!session || !session.mode) {
      return;
    }

    if (ctx.message.text.startsWith("/")) {
      // Ignore commands handled elsewhere while in a session.
      return;
    }

    switch (session.mode) {
      case "awaitingAddCredential":
        await this.handleAddCredentialInput(ctx);
        break;
      case "awaitingEditPassword":
        await this.handleEditPasswordInput(ctx, session.targetUsername);
        break;
      default:
        break;
    }
  }

  private async handleAddCredentialInput(ctx: TextContext): Promise<void> {
    const chatId = this.getChatId(ctx);
    if (chatId === undefined) {
      return;
    }

    const parsed = this.parseCredentialInput(ctx.message.text);
    if (!parsed) {
      await ctx.reply(
        "Invalid format. Please send the credential as <code>username,password</code>.",
        { parse_mode: "HTML" }
      );
      return;
    }

    let verifyingMessage: Message.TextMessage | undefined;
    try {
      verifyingMessage = await ctx.reply(
        "⏳ Verifying credentials...",
        { parse_mode: "HTML" }
      );
    } catch (error) {
      console.warn(
        `[${this.scope}] Failed to send verifying message.`,
        error
      );
    }

    try {
      const credential = await this.credentialManager.addCredential(parsed);
      const username = this.escapeHtml(credential.username);
      const successText = `✅ Credential verified for <b>${username}</b>.`;

      if (verifyingMessage) {
        await this.safeEditMessage(ctx, verifyingMessage, successText, {
          parse_mode: "HTML",
        });
        await ctx.reply(
          "Account added successfully. Monitoring for open bets.",
          this.buildMenuKeyboard()
        );
      } else {
        await ctx.reply(
          "Account added successfully. Monitoring for open bets.",
          this.buildMenuKeyboard()
        );
      }

      this.sessionState.delete(chatId);
    } catch (error) {
      const message = this.getErrorMessage(error);
      const failureText = `❌ Credential verification failed: <code>${this.escapeHtml(
        message
      )}</code>`;

      if (verifyingMessage) {
        await this.safeEditMessage(ctx, verifyingMessage, failureText, {
          parse_mode: "HTML",
        });
        await ctx.reply(
          "Send another credential or tap /menu to cancel.",
          this.buildMenuKeyboard()
        );
      } else {
        await ctx.reply(
          `Credential verification failed: ${message}`
        );
      }
    }
  }

  private async handleEditPasswordInput(
    ctx: TextContext,
    username?: string
  ): Promise<void> {
    const chatId = this.getChatId(ctx);
    if (chatId === undefined) {
      return;
    }

    if (!username) {
      await ctx.reply("No credential selected for editing.");
      this.sessionState.delete(chatId);
      return;
    }

    const newPassword = ctx.message.text.trim();
    if (!newPassword) {
      await ctx.reply("Password cannot be empty. Try again.");
      return;
    }

    try {
      const updated = await this.credentialManager.updateCredential(username, {
        username,
        password: newPassword,
      });
      await ctx.reply(
        `Credential updated for ${updated.username}.`,
        this.buildMenuKeyboard()
      );
      this.sessionState.delete(chatId);
    } catch (error) {
      await this.replyWithError(ctx, error);
    }
  }

  private async handleListCredentials(
    ctx: CallbackContext,
    chatId: number,
    mode: "view" | "edit" | "delete"
  ): Promise<void> {
    const managedCredentials = await this.credentialManager.listCredentials();

    type CredentialListItem = {
      credential: SanitizedCredential;
      source: string;
      label: string;
    };

    const managedItems: CredentialListItem[] = managedCredentials.map(
      (credential) => ({
        credential,
        source: "managed",
        label: this.managedLabel,
      })
    );

    let items: CredentialListItem[] = managedItems;

    if (mode === "view") {
      const readonlyItems: CredentialListItem[] = [];
      for (const [id, source] of this.readonlySources.entries()) {
        try {
          const credentials = await source.manager.listCredentials();
          credentials.forEach((credential) => {
            readonlyItems.push({
              credential,
              source: id,
              label: source.label,
            });
          });
        } catch (error) {
          console.warn(
            `[${this.scope}] Failed to list credentials for readonly source "${id}".`,
            error
          );
        }
      }

      items = [...managedItems, ...readonlyItems];
    }

    if (items.length === 0) {
      await ctx.reply("No credentials found.");
      return;
    }

    items.sort((a, b) => {
      const labelCompare = a.label.localeCompare(b.label, undefined, {
        sensitivity: "base",
      });
      if (labelCompare !== 0) {
        return labelCompare;
      }
      return a.credential.username.localeCompare(
        b.credential.username,
        undefined,
        { sensitivity: "base" }
      );
    });

    const buttons = items.map((item) => {
      const displayLabel = item.label ? ` (${item.label})` : "";
      switch (mode) {
        case "view":
          return [
            Markup.button.callback(
              `📄 ${item.credential.username}${displayLabel}`,
              this.createDynamicCallback(
                "viewCredential",
                chatId,
                item.credential.username,
                item.source
              )
            ),
            Markup.button.callback(
              "🍪 Cookie",
              this.createDynamicCallback(
                "viewCookie",
                chatId,
                item.credential.username,
                item.source
              )
            ),
          ];
        case "edit":
          return [
            Markup.button.callback(
              `✏️ ${item.credential.username}`,
              this.createDynamicCallback(
                "editSelect",
                chatId,
                item.credential.username,
                item.source
              )
            ),
          ];
        case "delete":
          return [
            Markup.button.callback(
              `🗑️ ${item.credential.username}`,
              this.createDynamicCallback(
                "deleteSelect",
                chatId,
                item.credential.username,
                item.source
              )
            ),
          ];
        default:
          return [];
      }
    });

    const flattened = buttons.flat().filter(Boolean);

    await ctx.reply(
      `Found ${items.length} credential(s). Choose an entry${
        mode === "view"
          ? " to view details or cookie."
          : mode === "edit"
          ? " to edit."
          : " to delete."
      }`,
      Markup.inlineKeyboard(
        [...flattened, Markup.button.callback("⬅️ Back", this.actionKey(STATIC_ACTIONS.MENU))],
        { columns: mode === "view" ? 2 : 1 }
      )
    );
  }

  private async handleViewCredential(
    ctx: CallbackContext,
    username: string,
    source: string
  ): Promise<void> {
    await this.safeAnswerCallback(ctx);
    if (!ctx.chat) {
      return;
    }
    const manager = this.getCredentialManagerForSource(source);
    if (!manager) {
      await ctx.reply("Credential source unavailable.");
      return;
    }
    const credential = await manager.getCredential(username);
    if (!credential) {
      await ctx.reply(`Credential ${username} not found.`);
      return;
    }

    await ctx.reply(
      [
        `Credential: ${credential.username}`,
        `Created: ${credential.createdAt.toISOString()}`,
        `Last verified: ${credential.lastVerifiedAt.toISOString()}`,
      ].join("\n")
    );
  }

  private async handleViewCookie(
    ctx: CallbackContext,
    username: string,
    source: string
  ): Promise<void> {
    await this.safeAnswerCallback(ctx);
    if (!ctx.chat) {
      return;
    }
    const manager = this.getCredentialManagerForSource(source);
    if (!manager) {
      await ctx.reply("Credential source unavailable.");
      return;
    }
    const credential = await manager.getCredential(username);
    if (!credential) {
      await ctx.reply(`Credential ${username} not found.`);
      return;
    }

    await ctx.reply(
      `Cookie for ${credential.username}:\n${credential.cookie}`
    );
  }

  private async handleEditSelection(
    ctx: CallbackContext,
    username: string,
    source: string
  ): Promise<void> {
    await this.safeAnswerCallback(ctx);
    if (!ctx.chat) {
      return;
    }
    if (!this.canModifySource(source)) {
      await ctx.reply("This account is read-only and cannot be edited here.");
      return;
    }
    const chatId = ctx.chat.id;
    this.sessionState.set(chatId, {
      mode: "awaitingEditPassword",
      targetUsername: username,
    });
    await ctx.reply(
      `Send the new password for ${username}. The username will remain the same.`
    );
  }

  private async handleDeleteSelection(
    ctx: CallbackContext,
    username: string,
    source: string
  ): Promise<void> {
    await this.safeAnswerCallback(ctx);
    if (!ctx.chat) {
      return;
    }
    if (!this.canModifySource(source)) {
      await ctx.reply("This account is read-only and cannot be removed here.");
      return;
    }
    const chatId = ctx.chat.id;
    try {
      await this.credentialManager.deleteCredential(username);
      await ctx.reply(
        `Deleted credential ${username}.`,
        this.buildMenuKeyboard()
      );
      this.sessionState.delete(chatId);
    } catch (error) {
      await this.replyWithError(ctx, error);
    }
  }

  private parseCredentialInput(text: string): {
    username: string;
    password: string;
  } | null {
    const trimmed = text.trim();
    const parts = trimmed
      .split(/[\n,]/)
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length !== 2) {
      return null;
    }

    const [username, password] = parts;
    if (!username || !password) {
      return null;
    }

    return { username, password };
  }

  private async replyWithError(
    ctx: TextContext | CallbackContext,
    error: unknown
  ): Promise<void> {
    if (error instanceof CredentialError) {
      await ctx.reply(`Error: ${error.message}`);
      return;
    }

    const message =
      error instanceof Error ? error.message : "Unknown error occurred.";
    await ctx.reply(`Unexpected error: ${message}`);
  }

  private async sendNotificationWithRetry(
    chatId: number,
    message: string,
    record: BetRecord,
    credential: SanitizedCredential
  ): Promise<void> {
    if (!this.bot) {
      return;
    }

    // Create unique key for this notification (chat + bet)
    // Parlay bets are merged before storage, so ticketNumber is unique
    const notificationKey = `${record.credentialUsername}:${record.ticketNumber}`;
    const queueKey = `${chatId}:${notificationKey}`;
    const now = Date.now();

    // Note: We don't check notifiedBets here because:
    // 1. A bet can be marked as notified if SOME chats succeeded
    // 2. But THIS specific chat might have failed and needs retry
    // 3. The retry mechanism will check if THIS chat already received it

    // Check if THIS specific chat already received this notification
    const chatNotificationKey = `${chatId}:${notificationKey}`;
    const lastChatNotified = this.successfulChatNotifications.get(chatNotificationKey);
    if (lastChatNotified && (now - lastChatNotified) < this.NOTIFICATION_DEDUP_WINDOW_MS) {
      // This chat already received this notification - skip and remove from queue
      this.failedNotifications.delete(queueKey);
      console.info(
        `[${this.scope}] Chat ${chatId} already received notification for bet ${record.ticketNumber}, skipping duplicate`
      );
      return;
    }

    try {
      await this.bot.telegram.sendMessage(chatId, message, {
        parse_mode: "Markdown",
      });
      
      // Success - mark THIS chat as notified and remove from failed queue
      this.successfulChatNotifications.set(chatNotificationKey, now);
      this.failedNotifications.delete(queueKey);
      
      // Also mark the bet as notified (for broadcast-level deduplication)
      this.notifiedBets.set(notificationKey, now);
    } catch (error) {
      const retryInfo = isRetryableError(error);

      if (retryInfo.retryable) {
        // Check if this notification is already in the retry queue
        const existing = this.failedNotifications.get(queueKey);
        if (existing) {
          // Already queued for retry - don't add duplicate
          console.info(
            `[${this.scope}] Notification for chat ${chatId}, bet ${record.ticketNumber} already queued for retry`
          );
          return;
        }

        // Calculate retry delay
        const retryAfter = retryInfo.retryAfter;
        const delay = retryAfter
          ? retryAfter
          : INITIAL_RETRY_DELAY_MS;

        // Add to failed notifications queue with composite key
        this.failedNotifications.set(queueKey, {
          chatId,
          message,
          record,
          credential,
          retryCount: 0,
          nextRetryAt: Date.now() + delay,
          notificationKey,
        });

        console.warn(
          `[${this.scope}] Failed to send notification to chat ${chatId} (retryable), will retry:`,
          error instanceof Error ? error.message : String(error)
        );
      } else {
        // Non-retryable error - log and give up
        console.error(
          `[${this.scope}] Failed to send notification to chat ${chatId} (non-retryable):`,
          error
        );
      }
    }
  }

  private async broadcastNewBet(
    record: BetRecord,
    credential: SanitizedCredential
  ): Promise<void> {
    if (!this.bot || this.chatSubscriptions.size === 0) {
      return;
    }

    // Check if notification was already sent
    const alreadySent = await this.betStore.isNotificationSent(
      record.credentialUsername,
      record.ticketNumber
    );
    if (alreadySent) {
      console.info(
        `[${this.scope}] Skipping notification for bet ${record.ticketNumber} - already sent`
      );
      return;
    }

    // Filter: Skip notification if game time has already passed (EST timezone)
    if (isGameTimePast(record.bet.GameDateTime)) {
      console.info(
        `[${this.scope}] Skipping notification for bet ${record.ticketNumber} - game time has passed (${record.bet.GameDateTime})`
      );
      return;
    }

    // Additional safeguard: Check if we've already notified about this bet recently
    // Parlay bets are merged before storage, so ticketNumber is unique
    const notificationKey = `${record.credentialUsername}:${record.ticketNumber}`;
    const now = Date.now();
    const lastNotified = this.notifiedBets.get(notificationKey);
    
    if (lastNotified && (now - lastNotified) < this.NOTIFICATION_DEDUP_WINDOW_MS) {
      // Check if there are any pending retries for this bet
      const hasPendingRetries = Array.from(this.failedNotifications.values()).some(
        (n) => n.notificationKey === notificationKey
      );
      
      if (!hasPendingRetries) {
        // No pending retries - fully processed, skip duplicate
        console.info(
          `[${this.scope}] Skipping duplicate notification for bet ${record.ticketNumber} (credential: ${record.credentialUsername})`
        );
        return;
      } else {
        // Has pending retries - allow retries to complete, but don't send new notifications
        console.info(
          `[${this.scope}] Bet ${record.ticketNumber} already notified, but has pending retries - skipping new broadcast`
        );
        return;
      }
    }

    // Mark as notified BEFORE sending (prevents duplicates if same bet comes in again while sending)
    // Individual chat sends will also mark as notified on success to handle partial failures
    this.notifiedBets.set(notificationKey, now);

    // Clean up old entries (older than dedup window)
    const cutoff = now - this.NOTIFICATION_DEDUP_WINDOW_MS;
    for (const [key, timestamp] of this.notifiedBets.entries()) {
      if (timestamp < cutoff) {
        this.notifiedBets.delete(key);
      }
    }
    
    // Clean up old successful chat notifications
    for (const [key, timestamp] of this.successfulChatNotifications.entries()) {
      if (timestamp < cutoff) {
        this.successfulChatNotifications.delete(key);
      }
    }

    const bet = record.bet;
    const placedDate = formatPlacedDate(bet.PlacedDate);
    
    // Handle parlay bets (array of DetailDescription) vs single bets
    const detailDescriptions = Array.isArray(bet.DetailDescription)
      ? bet.DetailDescription
      : [bet.DetailDescription];
    
    // Handle game times (array for parlay bets, single string for straight bets)
    const gameDateTimes = Array.isArray(bet.GameDateTime)
      ? bet.GameDateTime
      : [bet.GameDateTime];
    
    const isParlay = detailDescriptions.length > 1;
    const headerDesc = bet.HeaderDescription;
    
    // Parse all descriptions for parlay bets
    const parsedDescriptions = detailDescriptions.map(desc => parseBetDescription(desc));
    
    // Format game dates
    const formattedGameDates = gameDateTimes.map(gameTime => formatGameDate(gameTime));
    
    // Build description section
    const descriptionLines: string[] = [headerDesc];
    
    if (isParlay) {
      // For parlay bets, show all legs numbered with their game times
      parsedDescriptions.forEach((parsed, index) => {
        const legNum = index + 1;
        const legDesc = parsed.rotationNumber || parsed.odds
          ? `${parsed.rotationNumber ? `[${parsed.rotationNumber}] ` : ""}${parsed.playerOrTeamName}${parsed.odds ? ` ${parsed.odds}` : ""}`
          : parsed.playerOrTeamName || detailDescriptions[index];
        const legGameTime = formattedGameDates[index] || formattedGameDates[0] || 'N/A';
        descriptionLines.push(`Leg ${legNum}: ${legDesc} (${legGameTime})`);
      });
    } else {
      // Single bet
      const parsed = parsedDescriptions[0];
      const singleDesc = parsed.rotationNumber || parsed.odds
        ? `${parsed.rotationNumber ? `[${parsed.rotationNumber}] ` : ""}${parsed.playerOrTeamName}${parsed.odds ? ` ${parsed.odds}` : ""}`
        : parsed.playerOrTeamName || detailDescriptions[0];
      descriptionLines.push(singleDesc);
    }

    // Format the message with emojis and nice formatting
    const gameDateSection = isParlay 
      ? formattedGameDates.map((date, idx) => `⏰ *Game ${idx + 1}:* ${date}`).join('\n')
      : `⏰ *Game Date:* ${formattedGameDates[0]}`;

    const message = [
      `🎯 *NEW OPEN BET DETECTED*`,
      `━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `👤 *Account:* \`${credential.username}\``,
      `🎫 *Ticket #${bet.TicketNumber}*${isParlay ? ` (${detailDescriptions.length}-Leg Parlay)` : ''}`,
      ``,
      `📅 *Placed:* ${placedDate}`,
      gameDateSection,
      ``,
      `📋 *Description:*`,
      `\`\`\``,
      ...descriptionLines,
      `\`\`\``,
      ``,
      bet.DetailResult ? `📊 *Status:* ${bet.DetailResult}` : undefined,
      bet.GameDescription ? `ℹ️ *Game Info:*\n${bet.GameDescription}` : undefined,
      ``,
      `━━━━━━━━━━━━━━━━━━━━`,
    ]
      .filter(Boolean)
      .join("\n");

    // Filter chat subscriptions to only allowed chat IDs
    const allowedChatSubscriptions = Array.from(this.chatSubscriptions).filter((chatId) =>
      this.isChatIdAllowed(chatId)
    );

    if (allowedChatSubscriptions.length === 0) {
      console.info(
        `[${this.scope}] No allowed chat subscriptions for bet ${record.ticketNumber}, skipping broadcast`
      );
      return;
    }

    const sendResults = await Promise.allSettled(
      allowedChatSubscriptions.map((chatId) =>
        this.sendNotificationWithRetry(chatId, message, record, credential)
      )
    );

    // Check if all notifications succeeded
    const allSucceeded = sendResults.every(result => result.status === 'fulfilled');
    if (allSucceeded && allowedChatSubscriptions.length > 0) {
      // All chats received the notification - mark as sent in database
      try {
        await this.betStore.markNotificationSent(record.credentialUsername, record.ticketNumber);
      } catch (error) {
        console.error(
          `[${this.scope}] Failed to mark notification as sent for bet ${record.ticketNumber}:`,
          error
        );
      }
    }
  }

  private async broadcastNewBetFromReadonlySource(
    record: BetRecord,
    credential: SanitizedCredential,
    sourceId: string
  ): Promise<void> {
    // Check if this credential exists in the readonly source
    const source = this.readonlySources.get(sourceId);
    if (!source) {
      return;
    }

    try {
      const sourceCredential = await source.manager.getCredential(credential.username);
      if (!sourceCredential) {
        // Credential doesn't exist in readonly source, skip notification
        return;
      }
    } catch (error) {
      console.error(
        `[${this.scope}] Error checking credential in readonly source "${sourceId}":`,
        error
      );
      return;
    }

    // Credential exists in readonly source, broadcast the bet
    // Include source label in the notification
    await this.broadcastNewBet(record, credential);
  }
}

