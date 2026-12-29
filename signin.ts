/**
 * Browser sign-in that ends with a new API key, on the same public endpoints as `npx @boundless.md/setup`:
 * an OAuth device grant, then `POST /api/setup/key` on the console.
 */
import type { Region } from "./boundless";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Json = Record<string, unknown>;
export type SignInHost = {
  onAuth(info: { url: string; instructions?: string }): void;
  onPrompt(prompt: { message: string; placeholder?: string }): Promise<string>;
  onProgress?(message: string): void;
  signal?: AbortSignal;
};
type Setup = { clientId: string; issuer: string };

const TIMEOUT_MS = 15_000;

const FAILURES: Record<string, string> = {
  access_denied: "You declined the sign-in in the browser.",
  expired_token: "The sign-in expired before it was approved. Run /login again.",
  key_limit_reached: "Your account has reached its key limit. Revoke a key in the console, then run /login again.",
  member_suspended: "This account is suspended. Contact support.",
  not_approved: "Your account is waiting for approval.",
  setup_recovery_required: "A key was already created for this sign-in and cannot be shown again. Run /login again.",
  team_not_provisioned: "Your Team is not set up for API access yet. Open the console to finish.",
  team_suspended: "Your Team is suspended. Contact support.",
  two_factor_code_locked: "Too many wrong two-factor codes. Wait 15 minutes, then run /login again.",
  two_factor_not_enrolled: "Your Team requires two-factor authentication. Turn it on in the console, then run /login again.",
};
const failure = (code: string) => new Error(FAILURES[code] ?? `Boundless sign-in failed (${code}).`);
const text = (value: unknown) => (typeof value === "string" ? value : "");

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error("Login cancelled"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

async function send(fetcher: Fetch, url: string, init: RequestInit = {}, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetcher(url, {
    ...init,
    headers: { ...init.headers, "user-agent": "omp-boundless" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  return { response, body: (await response.json().catch(() => ({}))) as Json };
}

/** The region's sign-in settings, or null where browser sign-in is off or unreachable: paste a key there. */
export async function findSetup(region: Region, fetcher: Fetch = fetch): Promise<Setup | null> {
  try {
    const { response, body } = await send(fetcher, `${region.console}/api/setup`);
    const issuer = new URL(text(body.issuer));
    if (!response.ok || !body.clientId || issuer.protocol !== "https:") return null;
    return { clientId: text(body.clientId), issuer: issuer.origin };
  } catch {
    return null;
  }
}

/** Opens the browser, waits for approval and returns a new API key. */
export async function signIn(region: Region, setup: Setup, host: SignInHost, fetcher: Fetch = fetch, sleep = wait): Promise<string> {
  const { signal } = host;
  const post = (url: string, form: Record<string, string>) =>
    send(fetcher, url, { body: new URLSearchParams(form), method: "POST" }, signal);

  const { body: meta } = await send(fetcher, `${setup.issuer}/.well-known/oauth-authorization-server`, {}, signal);
  const deviceUrl = text(meta.device_authorization_endpoint);
  const tokenUrl = text(meta.token_endpoint);
  if (![deviceUrl, tokenUrl].every((url) => url.startsWith(`${setup.issuer}/`))) throw failure("no_device_grant");

  const { response: started, body: grant } = await post(deviceUrl, { client_id: setup.clientId, scope: "profile" });
  if (!started.ok) throw failure(`http_${started.status}`);
  const code = text(grant.user_code);
  const approve = text(grant.verification_uri_complete) || text(grant.verification_uri);
  host.onAuth({
    instructions: `Sign in and check that the code is ${code}. omp gets a new API key when you approve.`,
    url: `${region.console}/authorize?${new URLSearchParams({ redirect_url: approve, user_code: code })}`,
  });

  const token = await approval();
  host.onProgress?.("Creating an API key");
  return createKey(token);

  async function approval(): Promise<string> {
    let seconds = Math.max(Number(grant.interval) || 5, 1);
    let left = Number(grant.expires_in) || 600;
    let unreachable = 0;
    while (left > 0) {
      await sleep(seconds * 1000, signal);
      left -= seconds;
      const answer = await post(tokenUrl, {
        client_id: setup.clientId,
        device_code: text(grant.device_code),
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }).catch(() => null);
      if (signal?.aborted) throw new Error("Login cancelled");
      if (!answer) {
        if (++unreachable > 6) throw failure("network");
        continue;
      }
      if (answer.response.ok && answer.body.access_token) return text(answer.body.access_token);
      const error = text(answer.body.error);
      if (error === "slow_down") seconds += 5;
      else if (error !== "authorization_pending") throw failure(error || `http_${answer.response.status}`);
    }
    throw failure("expired_token");
  }

  async function createKey(accessToken: string): Promise<string> {
    let secondFactorCode: string | undefined;
    for (let tries = 0; tries < 10; tries++) {
      const { response, body } = await send(
        fetcher,
        `${region.console}/api/setup/key`,
        {
          body: JSON.stringify({ kind: "standard", secondFactorCode }),
          headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
          method: "POST",
        },
        signal,
      );
      if (response.ok && body.key) return text(body.key);
      const error = text(body.error) || `http_${response.status}`;
      if (error === "two_factor_required" || error === "two_factor_code_invalid") {
        const message = error === "two_factor_required" ? "Enter your two-factor code" : "That code didn't match. Enter your two-factor code";
        do secondFactorCode = (await host.onPrompt({ message, placeholder: "123456" })).trim();
        while (secondFactorCode.length < 6);
      } else if (error === "account_settling" || response.status === 429) {
        await sleep(Math.min(Number(response.headers.get("retry-after")) || 3, 30) * 1000, signal);
      } else throw failure(error);
    }
    throw failure("network");
  }
}
