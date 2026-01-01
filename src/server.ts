import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import swaggerUi from "swagger-ui-express";
import { PORT, CORS_ALLOWED_ORIGINS } from "./config/env";
import credentialsRouter from "./routes/credentials";
import betsRouter from "./routes/bets";
import chatSubscriptionsRouter from "./routes/chatSubscriptions";
import analyticsRouter from "./routes/analytics";
import { swaggerSpec } from "./docs/swagger";
import {
  angelCredentialManager,
  credentialManager,
} from "./services/credentialManager";
import {
  angelPollingService,
  mainPollingService,
} from "./services/pollingService";
import {
  angelHistoryPollingService,
  mainHistoryPollingService,
} from "./services/historyPollingService";
import { initTelegramBots } from "./services/telegram";

const app = express();

// CORS configuration
const corsOptions = {
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) {
      return callback(null, true);
    }

    // Check if origin matches any allowed pattern
    const isAllowed = CORS_ALLOWED_ORIGINS.some((allowedOrigin) => {
      if (allowedOrigin === "*") {
        return true;
      }
      // Support wildcard subdomains like "https://*.lovable.app"
      if (allowedOrigin.includes("*")) {
        // Escape dots in the domain part, but keep the wildcard as .*
        // Use a temporary placeholder to avoid escaping dots in the wildcard
        const pattern = allowedOrigin
          .replace(/\*/g, "__WILDCARD__")
          .replace(/\./g, "\\.")
          .replace(/__WILDCARD__/g, ".*");
        const regex = new RegExp(`^${pattern}$`);
        return regex.test(origin);
      }
      return allowedOrigin === origin;
    });

    if (isAllowed) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
};

app.use(cors(corsOptions));

void (async () => {
  try {
    await credentialManager.init();
    await angelCredentialManager.init();
    await Promise.all([
      mainPollingService.init(),
      angelPollingService.init(),
      mainHistoryPollingService.init(),
      angelHistoryPollingService.init(),
    ]);
    await initTelegramBots();
  } catch (error) {
    console.error("Failed to initialize services", error);
    process.exitCode = 1;
  }
})();

app.use(express.json());

app.get("/", (_req: Request, res: Response) => {
  res.json({ status: "ok" });
});

app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.use("/api/credentials", credentialsRouter);
app.use("/api/bets", betsRouter);
app.use("/api/chat-subscriptions", chatSubscriptionsRouter);
app.use("/api/analytics", analyticsRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Not Found" });
});

app.use(
  (
    err: Error,
    _req: Request,
    res: Response,
    _next: NextFunction
  ): Response => {
    console.error(err);
    const status = (err as { status?: number }).status ?? 500;
    return res.status(status).json({ error: err.message });
  }
);

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});

export default app;

