import { DATABASE_URL, USE_IN_MEMORY_STORE } from "../config/env";
import { BetStore } from "../types/bet";
import { CredentialStore } from "../types/credential";
import { ChatSubscriptionStore } from "../types/chatSubscription";
import { HistoryStore } from "../types/history";
import { InMemoryCredentialStore } from "./inMemoryCredentialStore";
import { PostgresCredentialStore } from "./postgresCredentialStore";
import { BetInMemoryStore } from "./betInMemoryStore";
import { BetPostgresStore } from "./betPostgresStore";
import { InMemoryChatSubscriptionStore } from "./inMemoryChatSubscriptionStore";
import { PostgresChatSubscriptionStore } from "./postgresChatSubscriptionStore";
import { HistoryInMemoryStore } from "./historyInMemoryStore";
import { HistoryPostgresStore } from "./historyPostgresStore";

type StoreScope = "main" | "angels";

const CREDENTIAL_TABLES: Record<StoreScope, string> = {
  main: "credentials",
  angels: "angel_credentials",
};

const BET_TABLES: Record<StoreScope, string> = {
  main: "bets",
  angels: "angel_bets",
};

const CHAT_SUBSCRIPTION_TABLES: Record<StoreScope, string> = {
  main: "chat_subscriptions",
  angels: "angel_chat_subscriptions",
};

const HISTORY_TABLES: Record<StoreScope, string> = {
  main: "bet_history",
  angels: "angel_bet_history",
};

type CredentialScope = StoreScope;
type BetScope = StoreScope;
type ChatSubscriptionScope = StoreScope;
type HistoryScope = StoreScope;

const credentialStoreCache = new Map<CredentialScope, CredentialStore>();
const betStoreCache = new Map<BetScope, BetStore>();
const chatSubscriptionStoreCache = new Map<ChatSubscriptionScope, ChatSubscriptionStore>();
const historyStoreCache = new Map<HistoryScope, HistoryStore>();

export const getCredentialStore = (
  scope: CredentialScope = "main"
): CredentialStore => {
  const cached = credentialStoreCache.get(scope);
  if (cached) {
    return cached;
  }

  let store: CredentialStore;

  if (USE_IN_MEMORY_STORE) {
    store = new InMemoryCredentialStore();
  } else if (DATABASE_URL) {
    const tableName = CREDENTIAL_TABLES[scope];
    store = new PostgresCredentialStore(DATABASE_URL, tableName);
  } else {
    throw new Error(
      "Unable to resolve credential store. Provide DATABASE_URL or enable in-memory store."
    );
  }

  credentialStoreCache.set(scope, store);
  return store;
};

export const getBetStore = (scope: BetScope = "main"): BetStore => {
  const cached = betStoreCache.get(scope);
  if (cached) {
    return cached;
  }

  let store: BetStore;

  if (USE_IN_MEMORY_STORE) {
    store = new BetInMemoryStore();
  } else if (DATABASE_URL) {
    const tableName = BET_TABLES[scope];
    store = new BetPostgresStore(DATABASE_URL, tableName);
  } else {
    throw new Error(
      "Unable to resolve bet store. Provide DATABASE_URL or enable in-memory store."
    );
  }

  betStoreCache.set(scope, store);
  return store;
};

export const getChatSubscriptionStore = (
  scope: ChatSubscriptionScope = "main"
): ChatSubscriptionStore => {
  const cached = chatSubscriptionStoreCache.get(scope);
  if (cached) {
    return cached;
  }

  let store: ChatSubscriptionStore;

  if (USE_IN_MEMORY_STORE) {
    store = new InMemoryChatSubscriptionStore();
  } else if (DATABASE_URL) {
    const tableName = CHAT_SUBSCRIPTION_TABLES[scope];
    store = new PostgresChatSubscriptionStore(DATABASE_URL, tableName);
  } else {
    throw new Error(
      "Unable to resolve chat subscription store. Provide DATABASE_URL or enable in-memory store."
    );
  }

  chatSubscriptionStoreCache.set(scope, store);
  return store;
};

export const getHistoryStore = (
  scope: HistoryScope = "main"
): HistoryStore => {
  const cached = historyStoreCache.get(scope);
  if (cached) {
    return cached;
  }

  let store: HistoryStore;

  if (USE_IN_MEMORY_STORE) {
    store = new HistoryInMemoryStore();
  } else if (DATABASE_URL) {
    const tableName = HISTORY_TABLES[scope];
    store = new HistoryPostgresStore(DATABASE_URL, tableName);
  } else {
    throw new Error(
      "Unable to resolve history store. Provide DATABASE_URL or enable in-memory store."
    );
  }

  historyStoreCache.set(scope, store);
  return store;
};

