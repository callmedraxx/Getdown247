import axios, { AxiosInstance } from "axios";
import { CookieJar } from "tough-cookie";
import { wrapper } from "axios-cookiejar-support";
import { load } from "cheerio";
import { WAGER_LOGIN_URL } from "../config/env";

export interface LoginResult {
  cookie: string;
  finalUrl: string;
}

export class WagerLoginService {
  private readonly baseUrl: string;

  constructor(baseUrl: string = WAGER_LOGIN_URL) {
    this.baseUrl = baseUrl.endsWith("/")
      ? baseUrl.slice(0, -1)
      : baseUrl;
    console.info(
      `[WagerLoginService] Initialized with base URL: ${this.baseUrl}`
    );
  }

  async login(username: string, password: string): Promise<LoginResult> {
    console.info(
      `[WagerLoginService] Attempting login for user "${username}" using base URL ${this.baseUrl}`
    );

    const jar = new CookieJar();
    const client = this.createHttpClient(jar);

    const { formState, userAgent } = await this.fetchLoginForm(client);

    const payload = new URLSearchParams({
      __VIEWSTATE: formState.viewState,
      __VIEWSTATEGENERATOR: formState.viewStateGenerator,
      Account: username,
      Password: password,
      BtnSubmit: "",
    });

    const origin = this.resolveOrigin();

    const response = await client.post("/", payload.toString(), {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": userAgent,
        Origin: origin,
        Referer: `${origin}/`,
      },
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const finalUrl =
      ((response.request as any)?.res?.responseUrl as string | undefined) ??
      `${origin}/`;

    const cookie = await jar.getCookieString(origin);
    console.info(
      `[WagerLoginService] Login response for "${username}" redirected to ${finalUrl}`
    );

    if (!cookie || !cookie.includes("ASP.NET_SessionId")) {
      throw new Error("Invalid credentials provided. Session cookie missing.");
    }

    if (!finalUrl.includes("Welcome.aspx")) {
      throw new Error(
        "Invalid credentials or unexpected redirect during login."
      );
    }

    return { cookie, finalUrl };
  }

  private createHttpClient(jar: CookieJar): AxiosInstance {
    const origin = this.resolveOrigin();

    return wrapper(
      axios.create({
        baseURL: `${origin}/`,
        jar,
        withCredentials: true,
        headers: {
          "Accept":
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
          "Accept-Language": "en-US,en;q=0.9",
          "Cache-Control": "max-age=0",
          Connection: "keep-alive",
        },
        timeout: 15000,
      })
    );
  }

  private async fetchLoginForm(client: AxiosInstance) {
    const origin = this.resolveOrigin();
    console.info(
      `[WagerLoginService] Fetching login form for origin ${origin}`
    );

    const response = await client.get("/", {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: `${origin}/`,
      },
    });

    const $ = load(response.data);
    const viewState = $("#__VIEWSTATE").attr("value") ?? "";
    const viewStateGenerator = $("#__VIEWSTATEGENERATOR").attr("value") ?? "";

    if (!viewState || !viewStateGenerator) {
      throw new Error("Unable to locate VIEWSTATE fields on the login page.");
    }

    return {
      formState: { viewState, viewStateGenerator },
      userAgent:
        response.config.headers?.["User-Agent"] ??
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    };
  }

  private resolveOrigin(): string {
    try {
      const origin = `${new URL(this.baseUrl).origin}`;
      return origin;
    } catch (error) {
      console.error(
        `[WagerLoginService] Failed to parse base URL "${this.baseUrl}"`,
        error
      );
      throw new Error(
        `Invalid login base URL: ${this.baseUrl}`
      );
    }
  }
}

