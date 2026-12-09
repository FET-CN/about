// Crafting, the local CMS, as an Astro integration: only `astro dev` mounts it
// (UI at /_crafting/, API at /_crafting/api/). `astro build` output never contains any of it.
// Keep this file free of top-level work: it is imported by every astro command.

/** @returns {import("astro").AstroIntegration} */
export default function crafting() {
  let dispose = null;
  return {
    name: "flowecho-crafting",
    hooks: {
      "astro:config:setup": ({ command, updateConfig }) => {
        if (command !== "dev") return;
        updateConfig({
          vite: {
            // Runtime state (check results, trash) is not source; don't wake the watcher for it.
            server: { watch: { ignored: ["**/.crafting/**"] } },
          },
        });
      },
      "astro:server:setup": async ({ server }) => {
        // Imported lazily so builds never load the server code.
        const { attachCrafting } = await import("./lib/app.mjs");
        dispose = await attachCrafting(server);
      },
      "astro:server:start": ({ address, logger }) => {
        const port = address?.port ?? 4321;
        logger.info(`Crafting: http://localhost:${port}/_crafting/`);
      },
      "astro:server:done": () => {
        dispose?.();
        dispose = null;
      },
    },
  };
}
