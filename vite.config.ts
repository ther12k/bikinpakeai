import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { applySiteUrl } from "./src/site-url";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile(), siteUrlPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});

function siteUrlPlugin(): Plugin {
  return {
    name: "bikinpakeai-site-url",
    transformIndexHtml(html) {
      return applySiteUrl(html, process.env.SITE_URL);
    },
  };
}
