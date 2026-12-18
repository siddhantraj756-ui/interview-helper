/**
 * Thin Worker entry so older Wrangler / Workers Builds always have a `main`.
 * Static files are served from the ASSETS binding ([assets] in wrangler.toml).
 */
export default {
  async fetch(request, env) {
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('ASSETS binding missing', { status: 500 });
  },
};
