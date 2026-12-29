import { expect, test } from "bun:test";
import { fetchModels, REGIONS, validateKey } from "./boundless";

const region = REGIONS[0]!;
const row = (id: string, values: string[], always_reasons = false) => ({
  context_length: 1048576, id, pricing: { input: 0.5, output: 2 }, reasoning: { always_reasons, parameter: "reasoning_effort", values },
});
const gateway = (routes: Record<string, unknown>) => async (url: string) => {
  const hit = Object.entries(routes).find(([path]) => url.endsWith(path));
  return hit ? Response.json({ data: hit[1] }) : new Response("{}", { status: 503 });
};

test("maps prices, efforts, vision and names, and drops duplicates and tool-less models", async () => {
  const models = await fetchModels(region, "k", gateway({
    "/api/catalog": [{ id: "z-ai/glm-5.3", name: "GLM-5.3" }],
    "/v1/model/info": [
      { model_info: { cache_read_input_token_cost: 2.5e-8, supports_vision: true }, model_name: "qwen/q" },
      { model_info: { supports_function_calling: false }, model_name: "convaiinnovations/laya" },
    ],
    "/v1/models": [row("glm-5.3", ["low"], true), row("z-ai/glm-5.3", ["low", "high", "max"], true), row("qwen/q", ["none", "low", "high"]), row("convaiinnovations/laya", []), row("team-model", [])],
  }));
  expect(models.map((m) => m.id)).toEqual(["z-ai/glm-5.3", "qwen/q", "team-model"]);
  const [glm, qwen, team] = models;
  expect(glm).toMatchObject({ name: "GLM-5.3", thinking: { defaultLevel: "high", efforts: ["low", "high", "max"], requiresEffort: true } });
  expect(glm!.compat.reasoningDisableMode).toBeUndefined();
  expect(qwen).toMatchObject({ cost: { input: 0.5, output: 2 }, input: ["text", "image"], maxTokens: 128000 });
  expect(qwen!.cost.cacheRead).toBeCloseTo(0.025);
  expect(qwen!.compat.reasoningDisableMode).toBe("none-effort");
  expect(team!.reasoning).toBe(false);
});

test("a failing model list throws; failing extras do not", async () => {
  await expect(fetchModels(region, "k", gateway({}))).rejects.toThrow("503");
  expect(await fetchModels(region, "k", gateway({ "/v1/models": [row("a/b", ["low"])] }))).toHaveLength(1);
});

test("login strips Bearer and rejects a refused key", async () => {
  expect(await validateKey(region, " Bearer sk-1 ", async () => Response.json({}))).toBe("sk-1");
  await expect(validateKey(region, "sk-1", async () => new Response("", { status: 401 }))).rejects.toThrow("did not accept");
});
