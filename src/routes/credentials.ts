import { Router, Request, Response, NextFunction } from "express";
import { credentialManager, angelCredentialManager } from "../services/credentialManager";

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
 * /api/credentials:
 *   get:
 *     summary: List stored credentials
 *     tags:
 *       - Credentials
 *     responses:
 *       200:
 *         description: A list of credentials without plaintext passwords.
 */
router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const credentials = await credentialManager.listCredentials();
    res.json({ data: credentials });
  })
);

/**
 * @openapi
 * /api/credentials:
 *   post:
 *     summary: Add and verify new credentials
 *     tags:
 *       - Credentials
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - username
 *               - password
 *             properties:
 *               username:
 *                 type: string
 *               password:
 *                 type: string
 *                 format: password
 *     responses:
 *       201:
 *         description: Credential stored successfully.
 */
router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { username, password } = req.body ?? {};
    const credential = await credentialManager.addCredential({
      username,
      password,
    });
    res.status(201).json({ data: credential });
  })
);

/**
 * @openapi
 * /api/credentials/{username}:
 *   put:
 *     summary: Update credentials
 *     tags:
 *       - Credentials
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - username
 *               - password
 *             properties:
 *               username:
 *                 type: string
 *               password:
 *                 type: string
 *                 format: password
 *     responses:
 *       200:
 *         description: Credential updated successfully.
 */
router.put(
  "/:username",
  asyncHandler(async (req, res) => {
    const { username } = req.params;
    const { username: bodyUsername, password } = req.body ?? {};
    const credential = await credentialManager.updateCredential(username, {
      username: bodyUsername,
      password,
    });
    res.json({ data: credential });
  })
);

/**
 * @openapi
 * /api/credentials/{username}/refresh:
 *   post:
 *     summary: Refresh cookies for an existing credential
 *     tags:
 *       - Credentials
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Cookie refreshed successfully.
 */
router.post(
  "/:username/refresh",
  asyncHandler(async (req, res) => {
    const { username } = req.params;
    const credential = await credentialManager.refreshCredential(username);
    res.json({ data: credential });
  })
);

/**
 * @openapi
 * /api/credentials/{username}:
 *   delete:
 *     summary: Remove a credential
 *     tags:
 *       - Credentials
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       204:
 *         description: Credential deleted successfully.
 */
router.delete(
  "/:username",
  asyncHandler(async (req, res) => {
    const { username } = req.params;
    await credentialManager.deleteCredential(username);
    res.status(204).send();
  })
);

/**
 * @openapi
 * /api/credentials/usernames:
 *   get:
 *     summary: Get list of available account usernames (without sensitive data)
 *     tags:
 *       - Credentials
 *     parameters:
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [main, angels]
 *           default: main
 *         description: Which scope to fetch usernames from
 *     responses:
 *       200:
 *         description: A list of usernames only (no cookies or passwords)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     type: string
 */
router.get(
  "/usernames",
  asyncHandler(async (req, res) => {
    const { scope = "main" } = req.query;
    
    const manager = scope === "angels" ? angelCredentialManager : credentialManager;
    const credentials = await manager.listCredentials();
    
    // Extract only usernames
    const usernames = credentials.map((cred) => cred.username);
    
    res.json({ data: usernames });
  })
);

export default router;

