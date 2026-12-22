import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  clearScreen: false,
  test: {
    // Playwright specs use their own runner; Vitest must not try to execute
    // them (their `test()` signature is incompatible). Same for the landing
    // site's capture harness, which lives outside this package.
    exclude: ["**/node_modules/**", "**/dist/**", "e2e/**", "landing/**"],
    coverage: {
      exclude: [
        "dist/**",
        "src-tauri/**",
        "src-tauri/target/**",
        "src-tauri/overlays/**",
        "e2e/**",
      ],
    },
  },
  build: {
    // Small files are inlined as `data:` URLs, and the CSP of the installed app
    // blocks those for sounds and fonts.
    assetsInlineLimit: (file) => (/\.(opus|woff2?)$/.test(file) ? false : undefined),
    // three.js, in the chunk of the recap: read from disk, only when it plays.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("recharts") || id.includes("d3-")) return "charts";
          if (id.includes("@tauri-apps")) return "tauri";
          if (id.includes("@tanstack")) return "query";
          if (id.includes("i18next")) return "i18n";
          // clsx/tailwind-merge are shared by the entry (cn util) and recharts.
          // Without an explicit home they landed in the charts chunk, which
          // forced every window to preload all of recharts at startup.
          if (id.includes("clsx") || id.includes("tailwind-merge")) return "ui";
          // Only the React runtime itself. A bare `includes("react")` also
          // swept in every `*-react` / `@radix-ui/react-*` package, motion,
          // lucide and other libraries, so the startup chunk carried code
          // that only lazy pages use. Everything else is split by Rollup
          // next to the routes that import it.
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id))
            return "react";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
