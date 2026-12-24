import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

/**
 * Identity of this build. Baked into the bundle (`import.meta.env.VITE_BUILD_ID`)
 * AND written to `dist/version.json`, so a long-open tab can compare the code it
 * is running against the code the server is currently handing out. CI can pin it
 * (BUILD_ID=<git sha>); otherwise a build timestamp is enough — every rebuild
 * produces a different value, which is the only property the check needs.
 */
const buildId = process.env.BUILD_ID || `${Date.now().toString(36)}`;

/**
 * Emits `version.json` next to the hashed assets. It is a plain static file, so
 * the bare Caddy `file_server` in the `ui` Docker target serves it with no
 * server-side support; the client fetches it with `cache: "no-store"` to bypass
 * the HTTP cache. Note Caddy's `try_files {path} /index.html` means a missing
 * version.json answers with index.html at 200 — the client treats unparseable
 * responses as "unknown" and stays quiet.
 */
function buildStampPlugin(): Plugin {
  return {
    name: "moveet:build-stamp",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify({ buildId })}\n`,
      });
    },
  };
}

/**
 * Keeps the map's code out of the way of the page, but not behind it.
 *
 * The build fails when the page would load the WebGL stack before it can show
 * anything. One static import anywhere under `main.tsx` is enough for that, and
 * nothing about the running app gives it away.
 *
 * The HTML names the map's chunks at low priority, so that they are on their
 * way before the app has started and asked for them.
 */
function lazyMapPlugin(): Plugin {
  return {
    name: "moveet:lazy-map",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle = {} }) {
        const chunks = Object.values(bundle).filter((file) => file.type === "chunk");
        const entry = chunks.find((chunk) => chunk.isEntry);
        const map = chunks.find((chunk) => chunk.facadeModuleId?.endsWith("/src/Map/Map.tsx"));
        if (!entry || !map) throw new Error("The map is not a chunk of its own any more");
        return [map.fileName, ...map.imports]
          .filter((file) => file !== entry.fileName && !entry.imports.includes(file))
          .map((file) => ({
            tag: "link",
            attrs: {
              rel: "modulepreload",
              crossorigin: true,
              fetchpriority: "low",
              href: `/${file}`,
            },
            injectTo: "head" as const,
          }));
      },
    },
    generateBundle(_options, bundle) {
      const seen = new Set<string>();
      const visit = (fileName: string, path: string[]) => {
        const chunk = bundle[fileName];
        if (seen.has(fileName) || chunk?.type !== "chunk") return;
        seen.add(fileName);
        const trail = [...path, chunk.name];
        if (chunk.name === "deckgl") {
          this.error(`The entry loads deck.gl up front: ${trail.join(" > ")}`);
        }
        for (const next of chunk.imports) visit(next, trail);
      };
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk" && chunk.isEntry) visit(chunk.fileName, []);
      }
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), buildStampPlugin(), lazyMapPlugin()],
  define: {
    "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId),
  },
  server: {
    port: 5012,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Split the heavy, rarely-changing rendering/vendor deps into their own
        // chunks so the app shell can load (and the map chunk can be lazily
        // fetched) without dragging the whole WebGL stack into the entry bundle.
        codeSplitting: {
          groups: [
            // First in line: a group takes what its modules import along, and
            // with React or Vite's import helper inside `deckgl` the entry
            // would load the whole WebGL stack to get at them.
            {
              name: "react",
              test: /node_modules\/(react|react-dom|scheduler)\/|vite\/preload-helper/,
              priority: 1,
            },
            { name: "deckgl", test: /node_modules\/@(deck|luma|math)\.gl\// },
            { name: "radix", test: /node_modules\/(@radix-ui|radix-ui)\// },
            { name: "icons", test: /node_modules\/lucide-react\// },
          ],
        },
      },
    },
  },
});
