import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { minPasswordLength, passwordProblem } from "./passwords.js";

describe("password rules", () => {
  it("asks for length, not composition, and refuses the obvious", () => {
    expect(passwordProblem("short-pass1", {}, 12)).toBe("Use at least 12 characters");
    expect(passwordProblem("short1")).toBe("Use at least 8 characters");
    expect(passwordProblem("Password1")).toBe("This password is too common");
    expect(passwordProblem("harbour-7")).toBeNull();
    expect(passwordProblem("x".repeat(129), {}, 12)).toBe("Use at most 128 characters");
    expect(passwordProblem("Password1234", {}, 12)).toBe("This password is too common");
    expect(passwordProblem("zzzzzzzzzzzzzz", {}, 12)).toBe("Use more than one repeated character");
    expect(passwordProblem("maya.lin-studio-2026", { email: "maya.lin@studio.example" }, 12)).toBe(
      "Do not use your email or name in the password",
    );
    expect(passwordProblem("MayaLin forever", { name: "Maya Lin" }, 12)).toBe("Do not use your email or name in the password");
    // Plain words and spaces are fine when long enough; no symbols or capitals required.
    expect(passwordProblem("correct horse battery staple", { email: "maya@studio.example", name: "Maya" }, 12)).toBeNull();
  });

  it("takes its minimum from PASSWORD_MIN_LENGTH within 8 to 64, else 8", () => {
    expect(minPasswordLength({})).toBe(8);
    expect(minPasswordLength({ PASSWORD_MIN_LENGTH: "15" })).toBe(15);
    expect(minPasswordLength({ PASSWORD_MIN_LENGTH: "4" })).toBe(8);
    expect(minPasswordLength({ PASSWORD_MIN_LENGTH: "lots" })).toBe(8);
  });

  it("refuses a weak password at sign-up with the reason, and never at sign-in", async () => {
    const db = openDb(":memory:");
    const app = createApp(db, {
      allowedOrigins: ["http://localhost:8080"],
      mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-pw-")),
      allowQueuedWithoutEngine: true,
    });
    const register = (password: string) =>
      app.request("/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Maya", email: "maya@studio.example", password }),
      });
    const weak = await register("letmein");
    // Seven characters: under the minimum of 8.
    expect(weak.status).toBe(400);
    expect(((await weak.json()) as { error: { message: string } }).error.message).toBe("Use at least 8 characters");
    expect(db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });

    // An account made under older rules (here, straight in the database) still signs in.
    const { hashPassword } = await import("./crypto.js");
    db.prepare("INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('old', 'Old', 'old@studio.example', ?, ?)").run(
      hashPassword("short1"),
      new Date().toISOString(),
    );
    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "old@studio.example", password: "short1" }),
    });
    expect(login.status).toBe(200);

    expect((await register("a long and fine passphrase")).status).toBe(201);
  });
});
