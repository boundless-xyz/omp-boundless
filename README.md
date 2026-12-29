# omp-boundless

[Boundless](https://inference.boundless.network) provider for [omp (Oh My Pi)](https://github.com/can1357/oh-my-pi).

```bash
omp plugin install omp-boundless
```

Then run `/login` in omp and pick **Boundless**. Your browser opens; sign in and approve, and omp gets its own new API key. From a shell: `omp login boundless`.

For **Boundless EU**, the console opens instead: create an API key and paste it back. To use a key you already have, set the variable in the table below.

Pick a model with `/model`. The list, prices, context windows and thinking levels come live from the gateway and show only what your key can call.

| Provider | Gateway | Key without `/login` |
| --- | --- | --- |
| `boundless` | `api.inference.boundless.network` | `BOUNDLESS_API_KEY` |
| `boundless-eu` | `api.eu.inference.boundless.network` | `BOUNDLESS_EU_API_KEY` |

A US key does not work in the EU, or the other way round. omp keeps the model list for up to two hours: after you change a key in the environment, run `omp models refresh`.

If `~/.omp/agent/models.yml` already has a `boundless` provider (our setup command writes one), its `apiKey` wins over `/login`. Remove that block to use the key you log in with.

Remove the plugin with `omp plugin uninstall omp-boundless`.

## Development

`bun test`, then `omp plugin link .` to try it.
