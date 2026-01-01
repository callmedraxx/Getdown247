import {
  ANGELS_TELEGRAM_BOT_TOKEN,
  MAIN_TELEGRAM_BOT_TOKEN,
} from "../config/env";
import {
  angelCredentialManager,
  credentialManager,
} from "./credentialManager";
import {
  angelPollingService,
  mainPollingService,
} from "./pollingService";
import { TelegramCredentialBotService } from "./telegramBotService";
import { getChatSubscriptionStore, getBetStore } from "../storage";

export const mainTelegramBotService = new TelegramCredentialBotService({
  token: MAIN_TELEGRAM_BOT_TOKEN,
  scope: "main",
  credentialManager,
  pollingService: mainPollingService,
  chatSubscriptionStore: getChatSubscriptionStore("main"),
  betStore: getBetStore("main"),
  managedLabel: "Main",
  allowedChatIds: [-1003499337023, 1153732836, 6634159983],
});

export const angelTelegramBotService = new TelegramCredentialBotService({
  token: ANGELS_TELEGRAM_BOT_TOKEN,
  scope: "angels",
  credentialManager: angelCredentialManager,
  pollingService: angelPollingService,
  chatSubscriptionStore: getChatSubscriptionStore("angels"),
  betStore: getBetStore("angels"),
  managedLabel: "Angels",
  allowedChatIds: [-1003332111281, 6026037710, 6105937681, 6634159983],
  readonlySources: [
    {
      id: "main",
      manager: credentialManager,
      pollingService: mainPollingService,
      label: "Main",
    },
  ],
});

export const initTelegramBots = async (): Promise<void> => {
  await Promise.all([
    mainTelegramBotService.init(),
    angelTelegramBotService.init(),
  ]);
};

