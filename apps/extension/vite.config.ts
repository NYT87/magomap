import { readdirSync, readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { DEV_EXTENSION_KEY } from "./src/extensionId.ts";
import { apiOrigin, connectableMatches } from "./src/origins.ts";

// One service worker file, the toolbar popup (popup.html), its strings (_locales), plus
// manifest.json with `externally_connectable` added for this build. The popup imports nothing
// the worker does at runtime, so the worker stays one self-contained file. No minifying, so what Chrome runs (and what readInPage serialises into the Kakao
// Map page) stays readable.
//
// `vite build` is the release build: only production magomap may connect.
// `vite build --mode development` (`build:dev`) also lets the local dev servers connect.
export default defineConfig(({ mode }) => {
  const dev = mode === "development";
  return {
    publicDir: false,
    define: { __MAGOMAP_ORIGIN__: JSON.stringify(apiOrigin(dev)) },
    build: {
      // Apart from the release's dist/, so rebuilding one never changes the other's files.
      outDir: dev ? "dist-dev" : "dist",
      emptyOutDir: true,
      target: "chrome120",
      minify: false,
      rolldownOptions: {
        input: { background: "src/background.ts", popup: "popup.html" },
        output: {
          format: "es",
          entryFileNames: "[name].js",
          assetFileNames: "[name][extname]",
        },
      },
    },
    plugins: [
      {
        name: "magomap-extension-manifest",
        generateBundle() {
          const manifest = JSON.parse(
            readFileSync(new URL("./manifest.json", import.meta.url), "utf8"),
          ) as Record<string, unknown>;
          // The dev build is its own extension (its own id), beside the release, never over it.
          if (dev) {
            manifest.key = DEV_EXTENSION_KEY;
            manifest.name = `${manifest.name} (dev)`;
          }
          manifest.externally_connectable = { matches: connectableMatches(dev) };
          // The popup's magomap requests come from the worker: host access avoids CORS.
          manifest.host_permissions = [
            ...(manifest.host_permissions as string[]),
            `${apiOrigin(dev)}/*`,
          ];
          for (const lang of readdirSync(new URL("./_locales/", import.meta.url))) {
            this.emitFile({
              type: "asset",
              fileName: `_locales/${lang}/messages.json`,
              source: readFileSync(new URL(`./_locales/${lang}/messages.json`, import.meta.url)),
            });
          }
          for (const icon of readdirSync(new URL("./icons/", import.meta.url))) {
            this.emitFile({
              type: "asset",
              fileName: `icons/${icon}`,
              source: readFileSync(new URL(`./icons/${icon}`, import.meta.url)),
            });
          }
          this.emitFile({
            type: "asset",
            fileName: "manifest.json",
            source: `${JSON.stringify(manifest, null, 2)}\n`,
          });
        },
      },
    ],
  };
});
