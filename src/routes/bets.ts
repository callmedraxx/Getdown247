import { Router, Request, Response, NextFunction } from "express";
import { getBetStore } from "../storage";
import { BetRecord, BetStoreFilterOptions } from "../types/bet";
import {
  angelPollingService,
  mainPollingService,
} from "../services/pollingService";
import type { CredentialEventPayload } from "../services/credentialManager";

const router = Router();

const asyncHandler =
  (
    handler: (
      req: Request,
      res: Response,
      next: NextFunction
    ) => Promise<void>
  ) =>
  (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };

/**
 * @openapi
 * /api/bets:
 *   get:
 *     summary: Get all stored open bets
 *     tags:
 *       - Bets
 *     parameters:
 *       - in: query
 *         name: endDateBefore
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Filter bets with game date/time before this date
 *       - in: query
 *         name: endDateAfter
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Filter bets with game date/time after this date
 *       - in: query
 *         name: createdAtBefore
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Filter bets created before this date
 *       - in: query
 *         name: createdAtAfter
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Filter bets created after this date
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [main, angels]
 *           default: main
 *         description: Which scope to fetch bets from
 *     responses:
 *       200:
 *         description: A list of bets matching the filters
 */
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { endDateBefore, endDateAfter, createdAtBefore, createdAtAfter, scope = "main" } = req.query;

    const filter: BetStoreFilterOptions = {};
    
    if (endDateBefore) {
      filter.endDateBefore = new Date(endDateBefore as string);
    }
    if (endDateAfter) {
      filter.endDateAfter = new Date(endDateAfter as string);
    }
    if (createdAtBefore) {
      filter.createdAtBefore = new Date(createdAtBefore as string);
    }
    if (createdAtAfter) {
      filter.createdAtAfter = new Date(createdAtAfter as string);
    }

    const betStore = getBetStore(scope as "main" | "angels");
    const bets = await betStore.getAllBets(filter);
    
    res.json({ data: bets });
  })
);

/**
 * @openapi
 * /api/bets/stream:
 *   get:
 *     summary: Stream new bets via Server-Sent Events (SSE)
 *     tags:
 *       - Bets
 *     parameters:
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [main, angels, all]
 *           default: all
 *         description: Which scope(s) to stream bets from
 *     responses:
 *       200:
 *         description: SSE stream of new bets
 *         content:
 *           text/event-stream:
 *             schema:
 *               type: string
 */
router.get(
  "/stream",
  asyncHandler(async (req, res) => {
    const { scope = "all" } = req.query;
    const scopes = scope === "all" ? ["main", "angels"] : [scope as string];

    // Set headers for SSE
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no"); // Disable buffering for nginx

    // Send initial connection message
    res.write(": connected\n\n");

    // Handler for new bet events
    const handleNewBet = (payload: { record: BetRecord; credential: CredentialEventPayload }) => {
      try {
        const data = JSON.stringify({
          record: {
            ...payload.record,
            createdAt: payload.record.createdAt.toISOString(),
            bet: {
              ...payload.record.bet,
              GameDateTime: payload.record.bet.GameDateTime,
            },
          },
          credential: payload.credential,
        });
        res.write(`data: ${data}\n\n`);
      } catch (error) {
        console.error("Error sending SSE message:", error);
      }
    };

    // Subscribe to polling services based on scope
    if (scopes.includes("main")) {
      mainPollingService.on("bet:new", handleNewBet);
    }
    if (scopes.includes("angels")) {
      angelPollingService.on("bet:new", handleNewBet);
    }

    // Keep connection alive with periodic ping
    const pingInterval = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch (error) {
        clearInterval(pingInterval);
        if (scopes.includes("main")) {
          mainPollingService.removeListener("bet:new", handleNewBet);
        }
        if (scopes.includes("angels")) {
          angelPollingService.removeListener("bet:new", handleNewBet);
        }
      }
    }, 30000); // Send ping every 30 seconds

    // Clean up on client disconnect
    req.on("close", () => {
      clearInterval(pingInterval);
      if (scopes.includes("main")) {
        mainPollingService.removeListener("bet:new", handleNewBet);
      }
      if (scopes.includes("angels")) {
        angelPollingService.removeListener("bet:new", handleNewBet);
      }
      res.end();
    });
  })
);

export default router;

