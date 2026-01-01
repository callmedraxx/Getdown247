import dotenv from "dotenv";

dotenv.config();

export const NODE_ENV = process.env.NODE_ENV ?? "development";
export const PORT = Number(process.env.PORT) || 3000;
export const SERVER_URL = process.env.SERVER_URL; // e.g., http://your-server-ip:4500 or https://api.example.com
export const DATABASE_URL = process.env.DATABASE_URL;
export const WAGER_LOGIN_URL =
  process.env.WAGER_LOGIN_URL ?? "http://backend.wager47.com/";
export const WAGER_OPEN_BETS_URL =
  process.env.WAGER_OPEN_BETS_URL ??
  "https://backend.wager47.com/wager/OpenBetsHelper.aspx?";

// Getdown247 configuration
export const GETDOWN_LOGIN_URL =
  process.env.GETDOWN_LOGIN_URL ?? "https://getdown247.com";
export const GETDOWN_OPEN_BETS_URL =
  process.env.GETDOWN_OPEN_BETS_URL ??
  "https://getdown247.com/Actions/api/OpenBets/OpenBets";
export const GETDOWN_VALIDATE_TOKEN_URL =
  process.env.GETDOWN_VALIDATE_TOKEN_URL ??
  "https://getdown247.com/Actions/api/Login/ValidateToken";
// Static app token for getdown247 API
export const GETDOWN_APP_TOKEN =
  process.env.GETDOWN_APP_TOKEN ?? "E35EA58E-245D-44F3-B51D-C3BACCB1CFD3";
export const POLLING_INTERVAL_MS = Number(
  process.env.POLLING_INTERVAL_MS ?? 1500
);
export const POLLING_REQUEST_TIMEOUT_MS = Number(
  process.env.POLLING_REQUEST_TIMEOUT_MS ?? 10000
);

export const MAIN_TELEGRAM_BOT_TOKEN = process.env.MAIN_TELEGRAM_BOT_TOKEN;
export const ANGELS_TELEGRAM_BOT_TOKEN = process.env.ANGELS_TELEGRAM_BOT_TOKEN;

export const USE_IN_MEMORY_STORE =
  NODE_ENV !== "production" || !DATABASE_URL;

// CORS allowed origins - comma-separated list or "*" for all origins
export const CORS_ALLOWED_ORIGINS = process.env.CORS_ALLOWED_ORIGINS
  ? process.env.CORS_ALLOWED_ORIGINS.split(",").map((origin) => origin.trim())
  : [
      "https://*.lovable.app",
      "https://*.lovableproject.com",
      "https://locknationsignals.xyz",
      "https://*.locknationsignals.xyz",
    ]; // Default: allow lovable domains and locknationsignals.xyz domains

if (NODE_ENV === "production" && !DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be provided in production to use the Postgres credential store."
  );
}

