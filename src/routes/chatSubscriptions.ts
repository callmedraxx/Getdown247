import { Router, Request, Response, NextFunction } from "express";
import { getChatSubscriptionStore } from "../storage";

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
 * /api/chat-subscriptions:
 *   get:
 *     summary: List all subscribed chat IDs
 *     tags:
 *       - Chat Subscriptions
 *     parameters:
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [main, angels]
 *           default: main
 *         description: Which bot scope to get chat subscriptions for
 *     responses:
 *       200:
 *         description: A list of chat IDs that are subscribed to notifications
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     type: number
 *                   description: Array of chat IDs
 *                 scope:
 *                   type: string
 *                   description: The scope of the bot (main or angels)
 *                 count:
 *                   type: number
 *                   description: Total number of subscribed chats
 */
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const scope = (req.query.scope as string) || "main";
    
    if (scope !== "main" && scope !== "angels") {
      res.status(400).json({
        error: "Invalid scope. Must be 'main' or 'angels'",
      });
      return;
    }

    const store = getChatSubscriptionStore(scope as "main" | "angels");
    const chatIds = await store.listChatIds();

    res.json({
      data: chatIds,
      scope,
      count: chatIds.length,
    });
  })
);

/**
 * @openapi
 * /api/chat-subscriptions/{chatId}:
 *   get:
 *     summary: Check if a specific chat ID is subscribed
 *     tags:
 *       - Chat Subscriptions
 *     parameters:
 *       - in: path
 *         name: chatId
 *         required: true
 *         schema:
 *           type: integer
 *         description: The chat ID to check
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [main, angels]
 *           default: main
 *         description: Which bot scope to check
 *     responses:
 *       200:
 *         description: Subscription status for the chat ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 chatId:
 *                   type: number
 *                 subscribed:
 *                   type: boolean
 *                 scope:
 *                   type: string
 *       400:
 *         description: Invalid chat ID or scope
 */
router.get(
  "/:chatId",
  asyncHandler(async (req, res) => {
    const scope = (req.query.scope as string) || "main";
    const chatId = parseInt(req.params.chatId, 10);

    if (isNaN(chatId)) {
      res.status(400).json({
        error: "Invalid chat ID. Must be a number",
      });
      return;
    }

    if (scope !== "main" && scope !== "angels") {
      res.status(400).json({
        error: "Invalid scope. Must be 'main' or 'angels'",
      });
      return;
    }

    const store = getChatSubscriptionStore(scope as "main" | "angels");
    const subscribed = await store.hasChatId(chatId);

    res.json({
      chatId,
      subscribed,
      scope,
    });
  })
);

export default router;

