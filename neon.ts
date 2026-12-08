import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: true,
  aiGateway: true,
  buckets: {
    "user-uploads": {},
  },
  functions: {
    opencluelyapi: {
      name: "OpenCluely API",
      source: "server/src/index.ts",
    },
  },
  preview: {
    realtime: true,
  },
});
