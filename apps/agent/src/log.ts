import { pino } from "pino";

export const log = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { svc: "par-agent" },
  redact: { paths: ["*.secret", "*.SECRET", "*.apiKey", "*.authorization"], remove: true },
});
