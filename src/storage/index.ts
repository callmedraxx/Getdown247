import { DATABASE_URL, USE_IN_MEMORY_STORE } from "../config/env";
import { BetStore } from "../types/bet";
import { CredentialStore } from "../types/credential";
import { InMemoryCredentialStore } from "./inMemoryCredentialStore";
import { PostgresCredentialStore } from "./postgresCredentialStore";
import { BetInMemoryStore } from "./betInMemoryStore";
import { BetPostgresStore } from "./betPostgresStore";

type StoreScope = "main" | "angels";

const CREDENTIAL_TABLES: Record<StoreScope, string> = {
  main: "credentials",
  angels: "angel_credentials",
};

const BET_TABLES: Record<StoreScope, string> = {
  main: "bets",
  angels: "angel_bets",
};

type CredentialScope = StoreScope;
type BetScope = StoreScope;

const credentialStoreCache = new Map<CredentialScope, CredentialStore>();
const betStoreCache = new Map<BetScope, BetStore>();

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

