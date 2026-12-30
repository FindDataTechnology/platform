import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 视觉样例页的独立 Vite 服务：只服务 test/visual，不参与库构建。
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
    fs: { allow: [__dirname, "../../src", "../../node_modules"] },
  },
});