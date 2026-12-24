import "reflect-metadata";
import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { WsAdapter } from "@nestjs/platform-ws";
import helmet from "helmet";
import { Pool } from "pg";
import { AppModule } from "./app.module";
import { DATABASE } from "./database/database.module";

loadEnv({ path: resolve(__dirname, "../../../.env") });

async function bootstrap(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const sessionTtl = Number(process.env.SESSION_TTL_HOURS ?? "12");
  if (!Number.isInteger(sessionTtl) || sessionTtl < 1 || sessionTtl > 24)
    throw new Error("SESSION_TTL_HOURS must be between 1 and 24");
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useWebSocketAdapter(new WsAdapter(app));
  app.use(helmet());
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? "http://localhost:3000",
    credentials: true,
    methods: ["GET", "POST", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token"],
  });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.getHttpAdapter().get(
    "/health",
    async (
      _request: unknown,
      response: {
        status: (code: number) => { send: (body: unknown) => void };
      },
    ) => {
      try {
        await app.get<Pool>(DATABASE).query("SELECT 1");
        response.status(200).send({ status: "ok" });
      } catch {
        response.status(503).send({ status: "unavailable" });
      }
    },
  );
  await app.listen(Number(process.env.PORT ?? "4000"), "0.0.0.0");
}

void bootstrap();
