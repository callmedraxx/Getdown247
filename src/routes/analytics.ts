import { Router, Request, Response, NextFunction } from "express";
import { getHistoryStore } from "../storage";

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
 * /api/analytics:
 *   get:
 *     summary: Get betting analytics (wins, losses, win rate, recent bets)
 *     tags:
 *       - Analytics
 *     parameters:
 *       - in: query
 *         name: credentialUsername
 *         schema:
 *           type: string
 *         description: Filter analytics by specific credential username. If not provided, returns analytics for all credentials combined.
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [main, angels]
 *           default: main
 *         description: Which scope to fetch analytics from
 *     responses:
 *       200:
 *         description: Analytics data including wins, losses, win rate, and recent bets
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalWins:
 *                   type: number
 *                 totalLosses:
 *                   type: number
 *                 totalPushes:
 *                   type: number
 *                 winRate:
 *                   type: number
 *                   description: Win rate as a percentage
 *                 totalWinLoss:
 *                   type: number
 *                   description: Total amount won/lost (can be negative)
 *                 recentBets:
 *                   type: array
 *                   items:
 *                     type: object
 */
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { credentialUsername, scope = "main" } = req.query;

    const historyStore = getHistoryStore(scope as "main" | "angels");
    await historyStore.init();

    const analytics = await historyStore.getAnalytics(
      credentialUsername as string | undefined
    );

    res.json({
      data: {
        ...analytics,
        recentBets: analytics.recentBets.map((bet) => ({
          ...bet,
          createdAt: bet.createdAt.toISOString(),
        })),
      },
    });
  })
);

export default router;

