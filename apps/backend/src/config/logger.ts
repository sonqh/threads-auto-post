import winston from "winston";
import chalk from "chalk";
import { appConfig } from "./env.js";

type LogFields = Record<string, unknown>;

const privateFields = new Set([
  "authorization", "accesstoken", "refreshtoken", "longlivedaccesstoken", "clientsecret", "apikey",
  "password", "cookie", "setcookie", "config", "request", "response",
]);

function redactField(key: string, value: unknown): unknown {
  return privateFields.has(key.toLowerCase().replace(/[-_]/g, "")) ? "[redacted]" : value;
}

function formatMetadata(metadata: LogFields): string {
  const visited = new WeakSet<object>();
  return JSON.stringify(metadata, (key: string, value: unknown) => {
    const redacted = redactField(key, value);
    if (typeof redacted === "bigint") return redacted.toString();
    if (redacted && typeof redacted === "object") {
      if (visited.has(redacted)) return "[Circular]";
      visited.add(redacted);
    }
    return redacted;
  });
}

// Custom format with colors
const coloredFormat = winston.format.printf(
  ({ level, message, timestamp, ...metadata }) => {
    let coloredLevel = level;

    switch (level) {
      case "error":
        coloredLevel = chalk.red.bold(level.toUpperCase());
        break;
      case "warn":
        coloredLevel = chalk.yellow.bold(level.toUpperCase());
        break;
      case "info":
        coloredLevel = chalk.blue.bold(level.toUpperCase());
        break;
      case "debug":
        coloredLevel = chalk.gray(level.toUpperCase());
        break;
      default:
        coloredLevel = level.toUpperCase();
    }

    const time = chalk.dim(timestamp);
    const metaStr =
      Object.keys(metadata).length > 0
        ? " " + formatMetadata(metadata)
        : "";

    return `${time} [${coloredLevel}] ${String(message).replace(/[\r\n]+/g, " ")}${metaStr}`;
  }
);

// Create logger
export const logger = winston.createLogger({
  level: appConfig.logging.level,
  format: winston.format.combine(
    winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
    winston.format.errors({ stack: true }),
    coloredFormat
  ),
  transports: [
    new winston.transports.Console({
      stderrLevels: ["error", "warn"],
      format: winston.format.combine(
        winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
        coloredFormat
      ),
    }),
    // PM2 already captures stdout and stderr in production.
    ...(appConfig.server.nodeEnv === "production" ? [] : [new winston.transports.File({
      filename: "logs/combined.log",
      maxsize: 5 * 1024 * 1024,
      maxFiles: 3,
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json({ replacer: redactField })
      ),
    })]),
  ],
});

// Log helpers by level and subsystem.
export const log = {
  success: (message: string, meta?: LogFields) => {
    logger.info(message, meta);
  },
  error: (message: string, error?: unknown) => {
    if (error instanceof Error) {
      logger.error(message, {
        error: error.message,
        stack: error.stack,
      });
    } else if (error && typeof error === "object") {
      logger.error(message, error);
    } else {
      logger.error(message, { error });
    }
  },
  warn: (message: string, meta?: LogFields) => {
    logger.warn(message, meta);
  },
  info: (message: string, meta?: LogFields) => {
    logger.info(message, meta);
  },
  debug: (message: string, meta?: LogFields) => {
    logger.debug(message, meta);
  },
  api: (method: string, path: string, status?: number) => {
    const statusColor = status && status < 400 ? chalk.green : chalk.red;
    logger.info(
      `${chalk.magenta("API")} ${chalk.bold(method)} ${path} ${
        status ? statusColor(`[${status}]`) : ""
      }`
    );
  },
  thread: (message: string, meta?: LogFields) => {
    logger.info(message, meta);
  },
  queue: (message: string, meta?: LogFields) => {
    logger.info(message, meta);
  },
  schedule: (message: string, meta?: LogFields) => {
    logger.info(message, meta);
  },
};
