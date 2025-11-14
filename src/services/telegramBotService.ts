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
import type { BetRecord } from "../types/bet";
import { parseBetDescription, formatPlacedDate, formatGameDate } from "../utils/betParser";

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
  readonlySources?: Array<{
    id: string;
    manager: CredentialManager;
    label?: string;
  }>;
  managedLabel?: string;
}

const STATIC_ACTIONS = {
  MENU: "menu",
  ADD: "add",
  VIEW_LIST: "view_list",
  EDIT_LIST: "edit_list",
  DELETE_LIST: "delete_list",
} as const;

const CALLBACK_CLEANUP_MS = 5 * 60 * 1000;

export class TelegramCredentialBotService {
  private readonly scope: BotScope;
  private readonly credentialManager: CredentialManager;
  private readonly pollingService: TelegramBotConfig["pollingService"];
  private readonly bot?: Telegraf<BotContext>;
  private readonly sessionState = new Map<number, SessionState>();
  private readonly chatSubscriptions = new Set<number>();
  private readonly dynamicCallbacks = new Map<string, DynamicCallbackMeta>();
  private readonly readonlySources = new Map<
    string,
    { manager: CredentialManager; label: string }
  >();
  private readonly managedLabel: string;
  private launched = false;
  // Track recently notified bets to prevent duplicate notifications
  // Key: `${credentialUsername}:${ticketNumber}`, Value: timestamp
  private readonly notifiedBets = new Map<string, number>();
  private readonly NOTIFICATION_DEDUP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

  constructor(config: TelegramBotConfig) {
    this.scope = config.scope;
    this.credentialManager = config.credentialManager;
    this.pollingService = config.pollingService;
    this.managedLabel =
      config.managedLabel ?? (this.scope === "main" ? "Main" : "Angels");

    if (config.readonlySources) {
      config.readonlySources.forEach(({ id, manager, label }) => {
        if (this.readonlySources.has(id)) {
          console.warn(
            `[${this.scope}] Duplicate readonly source id "${id}" ignored.`
          );
          return;
        }
        this.readonlySources.set(id, {
          manager,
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
  }

  async init(): Promise<void> {
    if (!this.bot || this.launched) {
      return;
    }

    try {
      await this.bot.launch({ dropPendingUpdates: true });
      this.launched = true;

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
    await this.bot.stop();
    this.launched = false;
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
      this.registerChat(chatId);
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
      this.registerChat(chatId);
      this.sessionState.delete(chatId);
      await ctx.reply("Select an option below.", this.buildMenuKeyboard());
    });

    this.bot.on("text", async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      this.registerChat(chatId);
      await this.handleTextMessage(ctx);
    });

    this.bot.on("my_chat_member", async (ctx) => {
      this.handleChatMembershipUpdate(ctx);
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.MENU), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      this.sessionState.delete(chatId);
      await ctx.reply("Select an option below.", this.buildMenuKeyboard());
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.ADD), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      this.registerChat(chatId);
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
      this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      await this.handleListCredentials(ctx, chatId, "view");
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.EDIT_LIST), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      this.registerChat(chatId);
      await this.safeAnswerCallback(ctx);
      await this.handleListCredentials(ctx, chatId, "edit");
    });

    this.bot.action(this.actionKey(STATIC_ACTIONS.DELETE_LIST), async (ctx) => {
      const chatId = await this.requireCallbackChatId(ctx);
      if (chatId === undefined) {
        return;
      }
      this.registerChat(chatId);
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
      this.registerChat(chatId);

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

  private registerChat(chatId: number): void {
    if (!this.chatSubscriptions.has(chatId)) {
      this.chatSubscriptions.add(chatId);
      console.info(`[${this.scope}] Registered chat ${chatId} for notifications.`);
    }
  }

  private unregisterChat(chatId: number): void {
    if (this.chatSubscriptions.delete(chatId)) {
      console.info(
        `[${this.scope}] Removed chat ${chatId} from notification subscribers.`
      );
    }
  }

  private async handleChatMembershipUpdate(ctx: MyChatMemberContext): Promise<void> {
    const status = ctx.update.my_chat_member.new_chat_member.status;
    const chatId = this.getChatId(ctx);
    if (chatId === undefined) {
      return;
    }

    if (status === "kicked" || status === "left") {
      this.unregisterChat(chatId);
    } else if (status === "member" || status === "administrator") {
      this.registerChat(chatId);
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

  private async broadcastNewBet(
    record: BetRecord,
    credential: SanitizedCredential
  ): Promise<void> {
    if (!this.bot || this.chatSubscriptions.size === 0) {
      return;
    }

    // Additional safeguard: Check if we've already notified about this bet recently
    const notificationKey = `${record.credentialUsername}:${record.ticketNumber}`;
    const now = Date.now();
    const lastNotified = this.notifiedBets.get(notificationKey);
    
    if (lastNotified && (now - lastNotified) < this.NOTIFICATION_DEDUP_WINDOW_MS) {
      console.info(
        `[${this.scope}] Skipping duplicate notification for bet ${record.ticketNumber} (credential: ${record.credentialUsername})`
      );
      return;
    }

    // Mark as notified
    this.notifiedBets.set(notificationKey, now);

    // Clean up old entries (older than dedup window)
    const cutoff = now - this.NOTIFICATION_DEDUP_WINDOW_MS;
    for (const [key, timestamp] of this.notifiedBets.entries()) {
      if (timestamp < cutoff) {
        this.notifiedBets.delete(key);
      }
    }

    const bet = record.bet;
    const parsedDescription = parseBetDescription(bet.DetailDescription);
    const placedDate = formatPlacedDate(bet.PlacedDate);
    const gameDate = formatGameDate(bet.GameDateTime);
    
    // Build description components separately
    const headerDesc = bet.HeaderDescription;
    const playerTeam = parsedDescription.playerOrTeamName || bet.DetailDescription;
    const rotationNum = parsedDescription.rotationNumber;
    const odds = parsedDescription.odds;

    // Format the message with emojis and nice formatting
    const message = [
      `🎯 *NEW OPEN BET DETECTED*`,
      `━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `👤 *Account:* \`${credential.username}\``,
      `🎫 *Ticket #${bet.TicketNumber}*`,
      ``,
      `📅 *Placed:* ${placedDate}`,
      `⏰ *Game Date:* ${gameDate}`,
      ``,
      `📋 *Description:*`,
      `\`\`\``,
      `${headerDesc}`,
      parsedDescription.rotationNumber || parsedDescription.odds
        ? `${rotationNum ? `[${rotationNum}] ` : ""}${playerTeam}${odds ? ` ${odds}` : ""}`
        : playerTeam,
      `\`\`\``,
      ``,
      bet.DetailResult ? `📊 *Status:* ${bet.DetailResult}` : undefined,
      bet.GameDescription ? `ℹ️ *Game Info:*\n${bet.GameDescription}` : undefined,
      ``,
      `━━━━━━━━━━━━━━━━━━━━`,
    ]
      .filter(Boolean)
      .join("\n");

    await Promise.allSettled(
      Array.from(this.chatSubscriptions).map((chatId) =>
        this.bot!.telegram
          .sendMessage(chatId, message, { parse_mode: "Markdown" })
          .catch((error) => {
            console.error(
              `[${this.scope}] Failed to send notification to chat ${chatId}:`,
              error
            );
          })
      )
    );
  }
}

