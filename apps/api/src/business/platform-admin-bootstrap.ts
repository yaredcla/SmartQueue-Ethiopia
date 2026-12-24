import "reflect-metadata";
import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
import { Pool } from "pg";
import { hashPassword } from "../identity/password";

loadEnv({ path: resolve(__dirname, "../../../.env") });

async function main(): Promise<void> {
  const {
    DATABASE_URL,
    PLATFORM_ADMIN_EMAIL,
    PLATFORM_ADMIN_NAME,
    PLATFORM_ADMIN_PASSWORD,
  } = process.env;
  if (
    !DATABASE_URL ||
    !PLATFORM_ADMIN_EMAIL ||
    !PLATFORM_ADMIN_NAME ||
    !PLATFORM_ADMIN_PASSWORD
  ) {
    throw new Error(
      "DATABASE_URL, PLATFORM_ADMIN_EMAIL, PLATFORM_ADMIN_NAME, and PLATFORM_ADMIN_PASSWORD are required",
    );
  }
  if (PLATFORM_ADMIN_PASSWORD.length < 12)
    throw new Error(
      "Platform administrator password must have at least 12 characters",
    );
  const pool = new Pool({ connectionString: DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const email = PLATFORM_ADMIN_EMAIL.trim().toLowerCase();
    const prior = await client.query<{ id: string }>(
      "SELECT id FROM staff_users WHERE email=$1 FOR UPDATE",
      [email],
    );
    if (prior.rowCount)
      throw new Error(
        "A user with this email already exists; bootstrap is create-only",
      );
    const user = await client.query<{ id: string }>(
      "INSERT INTO staff_users (email,display_name,password_hash) VALUES ($1,$2,$3) RETURNING id",
      [
        email,
        PLATFORM_ADMIN_NAME.trim(),
        await hashPassword(PLATFORM_ADMIN_PASSWORD),
      ],
    );
    await client.query(
      "INSERT INTO platform_admin_users (user_id) VALUES ($1)",
      [user.rows[0]!.id],
    );
    await client.query(
      "INSERT INTO audit_logs (actor_user_id,action,resource_type,resource_id,after_state) VALUES ($1,'platform.admin.bootstrapped','platform_admin',$1,jsonb_build_object('email',$2))",
      [user.rows[0]!.id, email],
    );
    await client.query("COMMIT");
    process.stdout.write("Created platform administrator.\n");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `Platform administrator bootstrap failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
});
