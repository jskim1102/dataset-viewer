import { defineConfig, loadEnv, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";

function requiredPort(value: string | undefined, name: string): number {
  const port = Number.parseInt(value ?? "", 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`${name} must be a valid TCP port`);
  }
  return port;
}

function requiredExtensions(value: string | undefined): string[] {
  const extensions = (value ?? "")
    .split(",")
    .map((extension) => extension.trim().replace(/^\./, "").toLowerCase())
    .filter(Boolean);
  if (extensions.length === 0) {
    throw new Error("ALLOWED_IMAGE_EXTS must contain at least one extension");
  }
  return extensions;
}

export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, "..", "");
  const config: UserConfig = {
    envDir: "..",
    plugins: [react()],
    define: {
      __ALLOWED_IMAGE_EXTS__: JSON.stringify(requiredExtensions(env.ALLOWED_IMAGE_EXTS)),
    },
  };
  if (command === "serve" && !isPreview) {
    const backendPort = requiredPort(env.BACKEND_PORT, "BACKEND_PORT");
    config.server = {
      host: "127.0.0.1",
      port: requiredPort(env.FRONTEND_PORT, "FRONTEND_PORT"),
      strictPort: true,
      proxy: {
        "/api": {
          target: env.VITE_API_TARGET ?? `http://127.0.0.1:${backendPort}`,
          changeOrigin: true
        }
      }
    };
  }
  return config;
});
