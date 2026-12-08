import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const local = loadEnv(mode, process.cwd(), "LONGAO_DEV_");
  const api = local.LONGAO_DEV_API_TARGET || "http://127.0.0.1:3297";
  const port = Number(local.LONGAO_DEV_PORT || 8080);
  const proxy: Record<string, string | ProxyOptions> = {
    '/longao-api': {
      target: api,
      rewrite: path => path.replace(/^\/longao-api/, '/api'),
      cookiePathRewrite: '/',
    },
    '/api': api,
  };
  return {
    appType: 'spa',
    server: {
      host: "::",
      port,
      proxy,
    },
    plugins: [
      react(),
      mode === "development" && componentTagger(),
      !!local.LONGAO_DEV_API_TARGET && {
        name: "longao-dev-api-target",
        apply: "serve",
        config(config) {
          // The main dashboard follows its configured API even when started by an older local launcher.
          // An isolated server on a different port keeps its own explicit proxy.
          if (config.server?.port === port) return { server: { proxy } };
        },
      },
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
  };
});
