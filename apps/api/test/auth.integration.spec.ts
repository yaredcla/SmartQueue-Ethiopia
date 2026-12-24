import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { WsAdapter } from "@nestjs/platform-ws";
import { ValidationPipe } from "@nestjs/common";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { AppModule } from "../src/app.module";
import { AuthService } from "../src/identity/auth.service";
import { hashPassword } from "../src/identity/password";

const databaseUrl = process.env.TEST_DATABASE_URL;

test(
  "staff login, session validation, CSRF validation, expiry, and logout invalidation",
  {
    skip:
      !databaseUrl &&
      "Set TEST_DATABASE_URL to an isolated database after applying migrations.",
  },
  async () => {
    const pool = new Pool({ connectionString: databaseUrl });
    const userId = randomUUID();
    const businessId = randomUUID();
    const branchId = randomUUID();
    const email = `milestone-${userId}@example.test`;
    const service = new AuthService(pool, new AuditService(pool));

    try {
      await pool.query("INSERT INTO businesses (id, name) VALUES ($1, $2)", [
        businessId,
        "Milestone Test Business",
      ]);
      await pool.query(
        "INSERT INTO branches (id, business_id, name) VALUES ($1, $2, $3)",
        [branchId, businessId, "Test Branch"],
      );
      await pool.query(
        "INSERT INTO staff_users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)",
        [
          userId,
          email,
          "Milestone Test User",
          await hashPassword("milestone test password 2026"),
        ],
      );
      await pool.query(
        "INSERT INTO staff_memberships (user_id, business_id, branch_id, role) VALUES ($1, $2, $3, $4)",
        [userId, businessId, branchId, "MANAGER"],
      );

      await assert.rejects(() => service.login(email, "not the password"), {
        status: 401,
      });
      const first = await service.login(
        email,
        "milestone test password 2026",
        "integration-test",
      );
      assert.equal(first.staff.email, email);
      assert.equal(first.staff.memberships.length, 1);
      assert.equal("password_hash" in first.staff, false);
      const active = await service.authenticate(first.sessionToken);
      assert.equal(active.staff.userId, userId);
      assert.equal(
        await service.verifyCsrf(active.csrfTokenHash, first.csrfToken),
        true,
      );
      assert.equal(
        await service.verifyCsrf(active.csrfTokenHash, "incorrect"),
        false,
      );

      await service.logout(active.sessionId, userId);
      await assert.rejects(() => service.authenticate(first.sessionToken), {
        status: 401,
      });
      const auditEvents = await pool.query<{
        action: string;
        resource_type: string;
      }>(
        "SELECT action, resource_type FROM audit_logs WHERE actor_user_id = $1 ORDER BY occurred_at",
        [userId],
      );
      assert.deepEqual(
        auditEvents.rows.map((row) => row.action),
        ["staff.session.created", "staff.session.revoked"],
      );
      assert.ok(
        auditEvents.rows.every((row) => row.resource_type === "staff_session"),
      );

      const app = await NestFactory.create(AppModule, { logger: ["error"] });
      app.useWebSocketAdapter(new WsAdapter(app));
      try {
        app.setGlobalPrefix("api/v1");
        app.useGlobalPipes(
          new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            transform: true,
          }),
        );
        await app.listen(0, "127.0.0.1");
        const address = app.getHttpServer().address() as AddressInfo;
        const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
        const loginResponse = await fetch(`${baseUrl}/auth/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email,
            password: "milestone test password 2026",
          }),
        });
        const loginResponseBody = await loginResponse.text();
        assert.equal(loginResponse.status, 200, loginResponseBody);
        const cookie = loginResponse.headers.get("set-cookie");
        assert.ok(cookie?.includes("HttpOnly"));
        assert.ok(cookie?.includes("SameSite=Strict"));
        const cookiePair = cookie!.split(";", 1)[0]!;
        const loginBody = JSON.parse(loginResponseBody) as {
          csrfToken: string;
          staff: { userId: string };
        };
        assert.equal(loginBody.staff.userId, userId);
        const meResponse = await fetch(`${baseUrl}/auth/me`, {
          headers: { cookie: cookiePair },
        });
        assert.equal(meResponse.status, 200);
        assert.equal(
          ((await meResponse.json()) as { staff: { userId: string } }).staff
            .userId,
          userId,
        );
        const csrfDenied = await fetch(`${baseUrl}/auth/logout`, {
          method: "POST",
          headers: { cookie: cookiePair },
        });
        assert.equal(csrfDenied.status, 403);
        const logoutResponse = await fetch(`${baseUrl}/auth/logout`, {
          method: "POST",
          headers: {
            cookie: cookiePair,
            "x-csrf-token": loginBody.csrfToken,
          },
        });
        assert.equal(logoutResponse.status, 204);
        assert.ok(
          logoutResponse.headers.get("set-cookie")?.includes("Max-Age=0"),
        );
        const revokedResponse = await fetch(`${baseUrl}/auth/me`, {
          headers: { cookie: cookiePair },
        });
        assert.equal(revokedResponse.status, 401);
      } finally {
        await app.close();
      }

      const second = await service.login(email, "milestone test password 2026");
      const secondSession = await service.authenticate(second.sessionToken);
      await pool.query(
        "UPDATE staff_sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE id = $1",
        [secondSession.sessionId],
      );
      await assert.rejects(() => service.authenticate(second.sessionToken), {
        status: 401,
      });
    } finally {
      await pool.end();
    }
  },
);
