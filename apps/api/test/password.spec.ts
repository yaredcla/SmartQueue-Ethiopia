import assert from "node:assert/strict";
import test from "node:test";
import { hashPassword, verifyPassword } from "../src/identity/password";

test("password hashes verify without storing plaintext", async () => {
  const password = "A long and unique password 2026!";
  const hash = await hashPassword(password);
  assert.notEqual(hash, password);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword("wrong password", hash), false);
});

test("malformed or weak password encodings fail closed", async () => {
  assert.equal(await verifyPassword("password", "plaintext"), false);
  assert.equal(await verifyPassword("password", "scrypt$1$1$1$bad$bad"), false);
});
