import puppeteer, { Browser, Page } from "puppeteer";
import { GETDOWN_LOGIN_URL } from "../config/env";

export interface LoginResult {
  cookie: string;
  playerToken?: string;
  finalUrl: string;
}

export class GetdownLoginService {
  private readonly baseUrl: string;
  private browser: Browser | null = null;

  constructor(baseUrl: string = GETDOWN_LOGIN_URL) {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
    console.info(
      `[GetdownLoginService] Initialized with base URL: ${this.baseUrl}`
    );
  }

  async login(username: string, password: string): Promise<LoginResult> {
    console.info(
      `[GetdownLoginService] Attempting login for user "${username}" using base URL ${this.baseUrl}`
    );

    let browser: Browser | null = null;
    let page: Page | null = null;

    try {
      // Launch browser with stealth settings to avoid Cloudflare detection
      // Use system Chromium if PUPPETEER_EXECUTABLE_PATH is set (Docker environment)
      const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
      
      browser = await puppeteer.launch({
        headless: true,
        executablePath,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-accelerated-2d-canvas",
          "--disable-gpu",
          "--window-size=1920,1080",
          "--disable-blink-features=AutomationControlled",
          "--single-process", // Helps in containerized environments
        ],
      });

      page = await browser.newPage();

      // Set realistic viewport and user agent
      await page.setViewport({ width: 1920, height: 1080 });
      await page.setUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
      );

      // Set extra headers to appear more like a real browser
      await page.setExtraHTTPHeaders({
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "gzip, deflate, br",
        "sec-ch-ua": '"Google Chrome";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"macOS"',
      });

      // Navigate to the main page first to get initial cookies and pass Cloudflare
      console.info(`[GetdownLoginService] Navigating to ${this.baseUrl}/`);
      await page.goto(`${this.baseUrl}/`, {
        waitUntil: "networkidle2",
        timeout: 60000,
      });

      // Wait for Cloudflare challenge to complete (if any)
      await this.waitForCloudflare(page);

      // Now perform login by submitting the form
      console.info(`[GetdownLoginService] Submitting login credentials for "${username}"`);
      
      // Fill in the login form and submit
      // First, try to find the login form fields
      const loginSuccess = await this.performLogin(page, username, password);

      if (!loginSuccess) {
        throw new Error("Login failed - could not find or submit login form");
      }

      // Wait for navigation after login
      await this.waitForCloudflare(page);

      // Get the final URL after login
      const finalUrl = page.url();
      console.info(`[GetdownLoginService] Final URL after login: ${finalUrl}`);

      // Extract all cookies
      const cookies = await page.cookies();
      const cookieString = cookies
        .map((c) => `${c.name}=${c.value}`)
        .join("; ");

      console.info(
        `[GetdownLoginService] Login successful for "${username}", got ${cookies.length} cookies`
      );

      // Try to extract player token from localStorage or page context
      const playerToken = await this.extractPlayerToken(page);
      if (playerToken) {
        console.info(
          `[GetdownLoginService] Captured player token for "${username}": ${playerToken.substring(0, 8)}...`
        );
      } else {
        console.warn(
          `[GetdownLoginService] No player token found for "${username}"`
        );
      }

      // Verify we have essential cookies
      const hasSessionCookie = cookies.some(
        (c) =>
          c.name === "ASP.NET_SessionId" ||
          c.name.includes("Session") ||
          c.name.includes("Auth")
      );

      if (!hasSessionCookie) {
        console.warn(
          `[GetdownLoginService] Warning: No session cookie found. Available cookies: ${cookies.map((c) => c.name).join(", ")}`
        );
      }

      // Check if login was successful by looking at the final URL or page content
      const isLoggedIn = await this.verifyLoginSuccess(page, finalUrl);
      if (!isLoggedIn) {
        throw new Error(
          "Invalid credentials or login failed - not redirected to expected page"
        );
      }

      return { cookie: cookieString, playerToken, finalUrl };
    } catch (error) {
      console.error(
        `[GetdownLoginService] Login failed for "${username}":`,
        error
      );
      throw error;
    } finally {
      if (page) {
        await page.close().catch(() => {});
      }
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }

  private async waitForCloudflare(page: Page): Promise<void> {
    const maxWaitTime = 30000; // 30 seconds max
    const startTime = Date.now();

    while (Date.now() - startTime < maxWaitTime) {
      const content = await page.content();
      
      // Check for Cloudflare challenge indicators
      const isCloudflareChallenge =
        content.includes("Just a moment") ||
        content.includes("Checking your browser") ||
        content.includes("cf-browser-verification") ||
        content.includes("challenge-running");

      if (!isCloudflareChallenge) {
        console.info("[GetdownLoginService] Cloudflare check passed or not present");
        return;
      }

      console.info("[GetdownLoginService] Waiting for Cloudflare challenge to complete...");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    console.warn("[GetdownLoginService] Cloudflare wait timeout - proceeding anyway");
  }

  private async performLogin(
    page: Page,
    username: string,
    password: string
  ): Promise<boolean> {
    try {
      // Wait a bit for the page to fully load
      await new Promise((resolve) => setTimeout(resolve, 1000));

      // Try to find username field by various selectors
      const usernameSelectors = [
        'input[name="UserName"]',
        'input[name="userName"]',
        'input[name="username"]',
        'input[id="UserName"]',
        'input[id="txtUserName"]',
        'input[type="text"][name*="user" i]',
        'input[placeholder*="user" i]',
      ];

      const passwordSelectors = [
        'input[name="Password"]',
        'input[name="password"]',
        'input[id="Password"]',
        'input[id="txtPassword"]',
        'input[type="password"]',
      ];

      let usernameField: string | null = null;
      let passwordField: string | null = null;

      // Find username field
      for (const selector of usernameSelectors) {
        try {
          const element = await page.$(selector);
          if (element) {
            usernameField = selector;
            break;
          }
        } catch {
          // Continue to next selector
        }
      }

      // Find password field
      for (const selector of passwordSelectors) {
        try {
          const element = await page.$(selector);
          if (element) {
            passwordField = selector;
            break;
          }
        } catch {
          // Continue to next selector
        }
      }

      if (usernameField && passwordField) {
        console.info(
          `[GetdownLoginService] Found login form fields: username=${usernameField}, password=${passwordField}`
        );

        // Clear and type username
        await page.click(usernameField, { clickCount: 3 });
        await page.type(usernameField, username);

        // Clear and type password
        await page.click(passwordField, { clickCount: 3 });
        await page.type(passwordField, password);

        // Find and click submit button
        const submitSelectors = [
          'input[type="submit"]',
          'button[type="submit"]',
          'input[value="Login"]',
          'input[value="Sign In"]',
          'button:has-text("Login")',
          'button:has-text("Sign In")',
          "#btnLogin",
          "#BtnSubmit",
        ];

        for (const selector of submitSelectors) {
          try {
            const button = await page.$(selector);
            if (button) {
              console.info(`[GetdownLoginService] Clicking submit button: ${selector}`);
              await Promise.all([
                page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }),
                button.click(),
              ]);
              return true;
            }
          } catch {
            // Continue to next selector
          }
        }

        // If no submit button found, try pressing Enter
        console.info("[GetdownLoginService] No submit button found, pressing Enter");
        await Promise.all([
          page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }),
          page.keyboard.press("Enter"),
        ]);
        return true;
      }

      // Alternative: Try to POST directly to the login endpoint
      console.info("[GetdownLoginService] No form fields found, trying direct POST");
      
      const response = await page.evaluate(
        async (baseUrl: string, user: string, pass: string) => {
          try {
            const formData = new URLSearchParams();
            formData.append("UserName", user);
            formData.append("Password", pass);

            const res = await fetch(`${baseUrl}/Security/ValidateCredentials`, {
              method: "POST",
              headers: {
                "Content-Type": "application/x-www-form-urlencoded",
              },
              body: formData.toString(),
              credentials: "include",
            });

            return {
              ok: res.ok,
              status: res.status,
              url: res.url,
            };
          } catch (e) {
            return { ok: false, error: String(e) };
          }
        },
        this.baseUrl,
        username,
        password
      );

      console.info("[GetdownLoginService] Direct POST response:", response);
      
      // Navigate to a known logged-in page to verify
      await page.goto(`${this.baseUrl}/`, {
        waitUntil: "networkidle2",
        timeout: 30000,
      });

      return response.ok;
    } catch (error) {
      console.error("[GetdownLoginService] Error performing login:", error);
      return false;
    }
  }

  private async extractPlayerToken(page: Page): Promise<string | undefined> {
    try {
      // Try to get player token from localStorage
      const token = await page.evaluate(() => {
        // Common localStorage keys for player tokens
        const possibleKeys = [
          "playerToken",
          "PlayerToken",
          "player_token",
          "token",
          "authToken",
          "auth_token",
          "userToken",
          "user_token",
          "accessToken",
          "access_token",
        ];

        for (const key of possibleKeys) {
          const value = localStorage.getItem(key);
          if (value) {
            // Check if it looks like a UUID/token
            if (value.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
              return value;
            }
            // Try parsing as JSON in case it's wrapped
            try {
              const parsed = JSON.parse(value);
              if (typeof parsed === "string" && parsed.match(/^[0-9a-f]{8}-/i)) {
                return parsed;
              }
              if (parsed.token) return parsed.token;
              if (parsed.playerToken) return parsed.playerToken;
            } catch {
              // Not JSON, check if it's a raw token
              if (value.length > 30) return value;
            }
          }
        }

        // Try sessionStorage as well
        for (const key of possibleKeys) {
          const value = sessionStorage.getItem(key);
          if (value) {
            if (value.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
              return value;
            }
          }
        }

        // Check for any window variables that might contain the token
        const win = window as any;
        if (win.playerToken) return win.playerToken;
        if (win.PlayerToken) return win.PlayerToken;
        if (win.authToken) return win.authToken;
        if (win.user?.token) return win.user.token;
        if (win.user?.playerToken) return win.user.playerToken;

        return null;
      });

      if (token) {
        return token;
      }

      // Try to intercept network requests that might contain the token
      // by checking if there's a token in the page's JavaScript variables
      const tokenFromScript = await page.evaluate(() => {
        // Look for script tags that might set the token
        const scripts = document.querySelectorAll("script");
        for (const script of scripts) {
          const content = script.textContent || "";
          // Look for UUID-like patterns in script content
          const matches = content.match(/["']([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']/i);
          if (matches && matches[1]) {
            return matches[1];
          }
        }
        return null;
      });

      return tokenFromScript || undefined;
    } catch (error) {
      console.warn("[GetdownLoginService] Error extracting player token:", error);
      return undefined;
    }
  }

  private async verifyLoginSuccess(page: Page, finalUrl: string): Promise<boolean> {
    // Check URL patterns that indicate successful login
    const successIndicators = [
      "Welcome",
      "Dashboard",
      "Home",
      "Main",
      "Account",
      "wager",
      "Wager",
    ];

    // Check if URL contains success indicators
    for (const indicator of successIndicators) {
      if (finalUrl.toLowerCase().includes(indicator.toLowerCase())) {
        return true;
      }
    }

    // Check page content for logged-in indicators
    try {
      const content = await page.content();
      const loggedInIndicators = [
        "Logout",
        "Log Out",
        "Sign Out",
        "Welcome",
        "My Account",
        "Balance",
        "Open Bets",
      ];

      for (const indicator of loggedInIndicators) {
        if (content.includes(indicator)) {
          return true;
        }
      }

      // Check for login failure indicators
      const failureIndicators = [
        "Invalid",
        "incorrect",
        "failed",
        "error",
        "try again",
      ];

      for (const indicator of failureIndicators) {
        if (content.toLowerCase().includes(indicator.toLowerCase())) {
          console.warn(
            `[GetdownLoginService] Found failure indicator: ${indicator}`
          );
          return false;
        }
      }
    } catch {
      // Ignore errors checking content
    }

    // If we can't determine, assume success if we got cookies
    return true;
  }
}

