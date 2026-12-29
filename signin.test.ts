import { expect, test } from "bun:test";
import { REGIONS } from "./boundless";
import { findSetup, signIn } from "./signin";

const region = REGIONS[0]!;
const setup = { clientId: "c", issuer: "https://auth.test" };
const reply = (body: unknown, status = 200) => Response.json(body, { status });

/** Answers each path with its next queued response; the last one repeats. */
function server(routes: Record<string, Response[]>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ init, url });
    const queue = Object.entries(routes).find(([path]) => url.endsWith(path))?.[1];
    if (!queue) return reply({}, 404);
    return (queue.length > 1 ? queue.shift()! : queue[0]!).clone();
  };
  return { calls, fetcher };
}
const grant = {
  "/device": [reply({ device_code: "d", expires_in: 60, interval: 1, user_code: "AB-CD", verification_uri_complete: "https://auth.test/ok?x=1" })],
  "/oauth-authorization-server": [reply({ device_authorization_endpoint: "https://auth.test/device", token_endpoint: "https://auth.test/token" })],
};
const host = (answers: string[] = []) => {
  const urls: string[] = [];
  return { onAuth: (info: { url: string }) => void urls.push(info.url), onPrompt: async () => answers.shift() ?? "", urls };
};
const now = async () => {};

test("waits for approval, asks for a two-factor code and returns the key", async () => {
  const { calls, fetcher } = server({
    ...grant,
    "/api/setup/key": [reply({ error: "account_settling" }, 409), reply({ error: "two_factor_required" }, 403), reply({ key: "sk-new" })],
    "/token": [reply({ error: "authorization_pending" }, 400), reply({ error: "slow_down" }, 400), reply({ access_token: "t" })],
  });
  const h = host(["1", "123456"]);
  expect(await signIn(region, setup, h, fetcher, now)).toBe("sk-new");
  expect(h.urls[0]).toStartWith(`${region.console}/authorize?`);
  expect(new URL(h.urls[0]!).searchParams.get("user_code")).toBe("AB-CD");
  expect(JSON.parse(String(calls.at(-1)!.init!.body)).secondFactorCode).toBe("123456");
  expect(calls.some((c) => c.url.includes("sk-new") || c.url.includes("access_token"))).toBe(false);
});

test("stops when declined, expired, or sent to another host", async () => {
  const declined = server({ ...grant, "/token": [reply({ error: "access_denied" }, 400)] });
  await expect(signIn(region, setup, host(), declined.fetcher, now)).rejects.toThrow("declined");
  const pending = server({ ...grant, "/token": [reply({ error: "authorization_pending" }, 400)] });
  await expect(signIn(region, setup, host(), pending.fetcher, now)).rejects.toThrow("expired");
  const foreign = server({ "/oauth-authorization-server": [reply({ device_authorization_endpoint: "https://auth.test.evil/device", token_endpoint: "https://auth.test/token" })] });
  await expect(signIn(region, setup, host(), foreign.fetcher, now)).rejects.toThrow("no_device_grant");
});

test("falls back to pasting a key where browser sign-in is off", async () => {
  expect(await findSetup(region, async () => reply({ error: "setup_unavailable" }, 503))).toBeNull();
  expect(await findSetup(region, async () => { throw new Error("offline"); })).toBeNull();
  expect(await findSetup(region, async () => reply(setup))).toEqual(setup);
});
