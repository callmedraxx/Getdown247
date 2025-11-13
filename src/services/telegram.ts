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

export const mainTelegramBotService = new TelegramCredentialBotService({
  token: MAIN_TELEGRAM_BOT_TOKEN,
  scope: "main",
  credentialManager,
  pollingService: mainPollingService,
  managedLabel: "Main",
});

export const angelTelegramBotService = new TelegramCredentialBotService({
  token: ANGELS_TELEGRAM_BOT_TOKEN,
  scope: "angels",
  credentialManager: angelCredentialManager,
  pollingService: angelPollingService,
  managedLabel: "Angels",
  readonlySources: [
    {
      id: "main",
      manager: credentialManager,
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

