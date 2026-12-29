import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { type BoundlessModel, fetchModels, REGIONS, validateKey } from "./boundless";
import { findSetup, signIn } from "./signin";

/** omp types efforts as a const enum; the strings are the same. */
const forHost = (models: BoundlessModel[]) => models as never;

export default function boundless(pi: ExtensionAPI) {
  for (const region of REGIONS) {
    pi.registerProvider(region.id, {
      api: "openai-completions",
      // omp reads an unset variable name as a literal key and shows the provider as logged in.
      ...(process.env[region.envKey] && { apiKey: region.envKey }),
      baseUrl: region.baseUrl,
      fetchDynamicModels: async (key) => {
        // Throw rather than return []: omp keeps any list it gets, so models would stay hidden after a key is set.
        if (!key) throw new Error(`Set ${region.envKey} or run /login`);
        return forHost(await fetchModels(region, key));
      },
      oauth: {
        name: region.name,
        async login(callbacks) {
          const setup = await findSetup(region);
          if (setup) return signIn(region, setup, callbacks);
          callbacks.onAuth({
            url: `${region.console}/settings/api-keys`,
            instructions: "Create an API key in the Boundless console and paste it here",
          });
          return validateKey(region, await callbacks.onPrompt({ message: `Paste your ${region.name} API key`, placeholder: "sk-..." }));
        },
      },
    });
  }
}
