import express, { Request, Response, NextFunction } from "express";
import swaggerUi from "swagger-ui-express";
import { PORT } from "./config/env";
import credentialsRouter from "./routes/credentials";
import betsRouter from "./routes/bets";
import chatSubscriptionsRouter from "./routes/chatSubscriptions";
import { swaggerSpec } from "./docs/swagger";
import {
  angelCredentialManager,
  credentialManager,
} from "./services/credentialManager";
import {
  angelPollingService,
  mainPollingService,
} from "./services/pollingService";
import { initTelegramBots } from "./services/telegram";

const app = express();

void (async () => {
  try {
    await credentialManager.init();
    await angelCredentialManager.init();
    await Promise.all([
      mainPollingService.init(),
      angelPollingService.init(),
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

