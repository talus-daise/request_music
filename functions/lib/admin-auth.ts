import type { Env } from "./types";
import { jsonResponse } from "./utils";

// Admin authentication for the manage page. The password is the ADMIN_KEY
// secret (already used by /api/admin-reset). A successful login sets a
// session cookie whose value is an HMAC of a fixed message keyed by
// ADMIN_KEY, so no session table is needed and changing ADMIN_KEY
// invalidates every existing session.
//
// Fail-closed: when ADMIN_KEY is not configured, admin APIs return 503
// instead of letting anyone in.

const SESSION_COOKIE_NAME = "admin_session";
const SESSION_MESSAGE = "request-music-admin-session-v1";
const SESSION_MAX_AGE_SECONDS = 2592000; // 30 days
const LOGIN_FAILURE_LIMIT = 10;
const LOGIN_FAILURE_WINDOW_MINUTES = 10;

export function isAdminConfigured(env: Env): boolean {
  return typeof env.ADMIN_KEY === "string" && env.ADMIN_KEY.length > 0;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sessionToken(env: Env): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.ADMIN_KEY ?? ""),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(SESSION_MESSAGE));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

export async function isAdminAuthenticated(request: Request, env: Env): Promise<boolean> {
  if (!isAdminConfigured(env)) return false;

  const headerKey = request.headers.get("x-admin-key");
  if (headerKey !== null && timingSafeEqual(headerKey, env.ADMIN_KEY as string)) {
    return true;
  }

  const cookie = readCookie(request, SESSION_COOKIE_NAME);
  if (cookie === null) return false;
  return timingSafeEqual(cookie, await sessionToken(env));
}

// Returns null when the request may proceed, or the error Response to send.
export async function requireAdmin(request: Request, env: Env): Promise<Response | null> {
  if (!isAdminConfigured(env)) {
    return jsonResponse(
      { error: "ADMIN_KEY が未設定です。Cloudflare Pages の環境変数に設定してください。" },
      503
    );
  }
  if (await isAdminAuthenticated(request, env)) return null;
  return jsonResponse({ error: "管理者ログインが必要です。" }, 401);
}

function sessionCookieHeader(request: Request, value: string, maxAgeSeconds: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

export async function createSessionCookie(request: Request, env: Env): Promise<string> {
  return sessionCookieHeader(request, await sessionToken(env), SESSION_MAX_AGE_SECONDS);
}

export function clearSessionCookie(request: Request): string {
  return sessionCookieHeader(request, "", 0);
}

export function checkAdminPassword(env: Env, password: unknown): boolean {
  return (
    isAdminConfigured(env) &&
    typeof password === "string" &&
    timingSafeEqual(password, env.ADMIN_KEY as string)
  );
}

function clientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}

async function ensureLoginAttempts(env: Env): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS admin_login_attempts (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       ip TEXT NOT NULL,
       attempted_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`
  ).run();
}

export async function isLoginRateLimited(request: Request, env: Env): Promise<boolean> {
  await ensureLoginAttempts(env);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM admin_login_attempts
     WHERE ip = ?1 AND attempted_at > datetime('now', ?2)`
  ).bind(clientIp(request), `-${LOGIN_FAILURE_WINDOW_MINUTES} minutes`).first<{ c: number }>();
  return Number(row?.c ?? 0) >= LOGIN_FAILURE_LIMIT;
}

export async function recordLoginFailure(request: Request, env: Env): Promise<void> {
  await ensureLoginAttempts(env);
  await env.DB.prepare(
    `INSERT INTO admin_login_attempts (ip) VALUES (?1)`
  ).bind(clientIp(request)).run();
  // Keep the table small; old rows are only needed for the rate-limit window.
  await env.DB.prepare(
    `DELETE FROM admin_login_attempts WHERE attempted_at < datetime('now', '-1 day')`
  ).run();
}

export async function clearLoginFailures(request: Request, env: Env): Promise<void> {
  await ensureLoginAttempts(env);
  await env.DB.prepare(
    `DELETE FROM admin_login_attempts WHERE ip = ?1`
  ).bind(clientIp(request)).run();
}
