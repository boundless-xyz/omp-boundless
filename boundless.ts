/** Boundless discovery and login checks, free of omp imports so `bun test` runs anywhere. */

export type Region = { id: string; name: string; envKey: string; baseUrl: string; console: string };

export const REGIONS: readonly Region[] = [
  {
    id: "boundless",
    name: "Boundless",
    envKey: "BOUNDLESS_API_KEY",
    baseUrl: "https://api.inference.boundless.network/v1",
    console: "https://inference.boundless.network",
  },
  {
    id: "boundless-eu",
    name: "Boundless EU",
    envKey: "BOUNDLESS_EU_API_KEY",
    baseUrl: "https://api.eu.inference.boundless.network/v1",
    console: "https://eu.inference.boundless.network",
  },
];

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

export type BoundlessModel = {
  id: string;
  name: string;
  reasoning: boolean;
  thinking?: { mode: "effort"; efforts: Effort[]; defaultLevel: Effort; requiresEffort: boolean };
  input: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
  compat: Record<string, unknown>;
};

type Json = Record<string, unknown>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Every model takes an output limit this high: Claude and GPT stop at 128,000, open weights go to the context window. */
const MAX_OUTPUT = 128_000;
/** omp gives a provider 15 s for the whole refresh. */
const TIMEOUT_MS = 10_000;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown, fallback: number) => (typeof value === "number" && value >= 0 ? value : fallback);
const rows = (body: unknown): Json[] => (isRecord(body) && Array.isArray(body.data) ? body.data.filter(isRecord) : []);

async function getJson(fetcher: Fetch, url: string, key?: string): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json", "user-agent": "omp-boundless" };
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetcher(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return response.json();
}

/** Strip what people paste around a key, then check it. `/v1/models` needs a valid key and costs nothing. */
export async function validateKey(region: Region, pasted: string, fetcher: Fetch = fetch): Promise<string> {
  const key = pasted.trim().replace(/^Bearer\s+/i, "");
  if (!key) throw new Error("No API key entered.");
  const response = await fetcher(`${region.baseUrl}/models`, {
    headers: { authorization: `Bearer ${key}`, "user-agent": "omp-boundless" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error(`${region.name} did not accept that key. Create one at ${region.console}/settings/api-keys`);
  }
  if (!response.ok) throw new Error(`${region.name} answered HTTP ${response.status}. Try again.`);
  return key;
}

const COMPAT = {
  reasoningContentField: "reasoning_content",
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  supportsStore: false,
  // The gateway takes `reasoning_effort` on every model, Qwen included, not `enable_thinking`.
  thinkingFormat: "openai",
};

function toModel(row: Json, info: Json | undefined, name: string | undefined): BoundlessModel {
  const id = String(row.id);
  const pricing = isRecord(row.pricing) ? row.pricing : {};
  const reasoning = isRecord(row.reasoning) ? row.reasoning : undefined;
  const values = Array.isArray(reasoning?.values) ? reasoning.values : [];
  const efforts = EFFORTS.filter((effort) => values.includes(effort));
  const always = reasoning?.always_reasons === true;
  const contextWindow = num(row.context_length, 131_072);
  return {
    id,
    name: name ?? id,
    reasoning: efforts.length > 0,
    ...(efforts.length > 0 && {
      thinking: {
        mode: "effort",
        efforts,
        defaultLevel: efforts.includes("high") ? "high" : efforts[0]!,
        requiresEffort: always,
      },
    }),
    input: info?.supports_vision === true ? ["text", "image"] : ["text"],
    cost: {
      input: num(pricing.input, 0),
      output: num(pricing.output, 0),
      cacheRead: num(info?.cache_read_input_token_cost, 0) * 1_000_000,
      cacheWrite: 0,
    },
    contextWindow,
    maxTokens: Math.min(contextWindow, MAX_OUTPUT),
    compat: !always && values.includes("none") ? { ...COMPAT, reasoningDisableMode: "none-effort" } : COMPAT,
  };
}

/** The models this key may call. Throws when the list itself fails, so omp keeps the one it has. */
export async function fetchModels(region: Region, key: string, fetcher: Fetch = fetch): Promise<BoundlessModel[]> {
  const optional = (url: string, auth?: string) => getJson(fetcher, url, auth).then(rows, () => [] as Json[]);
  const [listed, infos, catalog] = await Promise.all([
    getJson(fetcher, `${region.baseUrl}/models`, key).then(rows),
    optional(`${region.baseUrl}/model/info`, key),
    optional(`${region.console}/api/catalog`),
  ]);
  const info = new Map(infos.map((row) => [row.model_name, isRecord(row.model_info) ? row.model_info : {}]));
  const names = new Map(catalog.map((row) => [row.id, row.name]));
  const ids = listed.map((row) => String(row.id));
  // Some models are listed twice, as `glm-5.3` and `z-ai/glm-5.3`; keep the full id.
  const full = new Set(ids.filter((id) => id.includes("/")).map((id) => id.slice(id.indexOf("/") + 1)));
  return listed
    .filter((row) => !full.has(String(row.id)))
    .filter((row) => info.get(row.id)?.supports_function_calling !== false)
    .map((row) => {
      const name = names.get(row.id);
      return toModel(row, info.get(row.id), typeof name === "string" ? name : undefined);
    });
}

/** Offered before the first refresh, so `/model` is never empty. */
export const FALLBACK_MODEL: BoundlessModel = {
  ...toModel(
    {
      id: "deepseek/deepseek-v4.1-flash-1017",
      context_length: 1_048_576,
      pricing: { input: 0.097, output: 0.39 },
      reasoning: { values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], always_reasons: false },
    },
    { supports_vision: true, cache_read_input_token_cost: 1.9e-9 },
    "DeepSeek V4.1 Flash 1017",
  ),
};
