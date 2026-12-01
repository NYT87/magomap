import { defineTheme } from "@nyt87/tokens/theme";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { readBuildInfo } from "./build-info";

const build = readBuildInfo();

// magomap's pine as the accent (<html data-accent="pine">), as on the homepage; the build fails
// below WCAG contrast. https://github.com/NYT87/design-system (Theming)
const pine = defineTheme({
  name: "pine",
  light: { accent: "#1f6f5c", "on-accent": "#ffffff", "accent-ink": "#1f6f5c", ring: "#1f6f5c" },
  dark: { accent: "#6fc2a8", "on-accent": "#141816", "accent-ink": "#6fc2a8", ring: "#6fc2a8" },
});
if (pine.failures.length > 0) {
  throw new Error(`pine theme contrast: ${JSON.stringify(pine.failures)}`);
}
const pineTheme = (): Plugin => ({
  name: "magomap-pine",
  transformIndexHtml: (html) => html.replace("</head>", `<style>${pine.css}</style>\n  </head>`),
});

// https://vite-pwa-org.netlify.app/guide/ (generateSW), https://developer.chrome.com/docs/workbox/
// https://vite.dev/config/shared-options.html#define (values are code text, so JSON.stringify strings)
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(build.version),
    __APP_COMMIT__: JSON.stringify(build.commit),
    __APP_BUILT_AT__: JSON.stringify(build.builtAt ?? ""),
  },
  plugins: [
    react(),
    pineTheme(),
    VitePWA({
      strategies: "generateSW",
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["icons/*"],
      manifest: {
        name: "magomap",
        short_name: "magomap",
        description: "Your own map of places and visits.",
        display: "standalone",
        start_url: "/",
        scope: "/",
        theme_color: "#1F6F5C",
        background_color: "#FBF8F2",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ["**/*.{js,css,html,svg,png}"],
        runtimeCaching: [
          {
            // Pretendard subsets load on demand; keep each once used, for offline starts.
            urlPattern: ({ request }) => request.destination === "font",
            handler: "CacheFirst",
            options: {
              cacheName: "mm-fonts",
              expiration: { maxEntries: 200, maxAgeSeconds: 365 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: /^https:\/\/tile\.openstreetmap\.org\//,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "mm-osm-tiles",
              expiration: { maxEntries: 300, maxAgeSeconds: 30 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
            },
          },
          // Kakao hosts are never cached (their terms, and their tiles change).
        ],
      },
    }),
  ],
  server: {
    proxy: { "/api": "http://localhost:8787" },
  },
});
