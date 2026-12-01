import { resolve } from "node:path";
import { type IconName, icon, names } from "@nyt87/icons";
import { defineTheme } from "@nyt87/tokens/theme";
import { defineConfig, type Plugin } from "vite";
import { appUrlOf } from "./scripts/check-pages";

// APP_URL (the deployed app) and SITE_URL (this homepage) are read at build time.
const APP_URL = appUrlOf(process.env.APP_URL);
const SITE_URL = (process.env.SITE_URL || "https://nyt87.github.io/magomap").replace(/\/$/, "");

// magomap's pine as the accent (<html data-accent="pine">); the build fails below WCAG contrast.
const pine = defineTheme({
  name: "pine",
  light: { accent: "#1f6f5c", "on-accent": "#ffffff", "accent-ink": "#1f6f5c", ring: "#1f6f5c" },
  dark: { accent: "#6fc2a8", "on-accent": "#141816", "accent-ink": "#6fc2a8", ring: "#6fc2a8" },
});
if (pine.failures.length > 0) {
  throw new Error(`pine theme contrast: ${JSON.stringify(pine.failures)}`);
}

function iconName(name: string): IconName {
  const known = names.find((n) => n === name);
  if (!known) throw new Error(`unknown icon %ICON:${name}%`);
  return known;
}

const inject = (): Plugin => ({
  name: "magomap-urls",
  transformIndexHtml: (html) =>
    html
      .replaceAll("%APP_URL%", APP_URL)
      .replaceAll("%SITE_URL%", SITE_URL)
      // Icons from the design system, inlined: %ICON:github% (decorative; the link carries the name).
      .replace(/%ICON:([a-z-]+)%/g, (_, name: string) => icon(iconName(name)))
      .replace("</head>", `<style>${pine.css}</style>\n  </head>`),
});

// English is the default at the root; Korean lives under ko/.
const pages = [
  "",
  "get-started/",
  "privacy/",
  "terms/",
  "ko/",
  "ko/get-started/",
  "ko/privacy/",
  "ko/terms/",
];

export default defineConfig({
  base: "/magomap/",
  plugins: [inject()],
  build: {
    rollupOptions: {
      input: Object.fromEntries(
        pages.map((p) => [p || "home", resolve(import.meta.dirname, `${p}index.html`)]),
      ),
    },
  },
});
