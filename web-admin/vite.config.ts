import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  appType: 'spa',
  server: {
    host: "::",
    port: 8080,
    proxy: {
      '/longao-api': {
        target: 'http://127.0.0.1:3297',
        rewrite: path => path.replace(/^\/longao-api/, '/api'),
        cookiePathRewrite: '/',
      },
      '/api': 'http://127.0.0.1:3297',
    },
  },
  plugins: [react(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
