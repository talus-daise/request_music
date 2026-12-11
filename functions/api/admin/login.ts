import type { Env } from "../../lib/types";
import {
  checkAdminPassword,
  clearLoginFailures,
  createSessionCookie,
  isAdminConfigured,
  isLoginRateLimited,
  recordLoginFailure
} from "../../lib/admin-auth";
import { jsonResponse } from "../../lib/utils";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!isAdminConfigured(env)) {
      return jsonResponse(
        { error: "ADMIN_KEY が未設定です。Cloudflare Pages の環境変数に設定してください。" },
        503
      );
    }

    if (await isLoginRateLimited(request, env)) {
      return jsonResponse(
        { error: "ログイン試行が多すぎます。しばらく待ってから再試行してください。" },
        429
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (!checkAdminPassword(env, body.password)) {
      await recordLoginFailure(request, env);
      return jsonResponse({ error: "パスワードが違います。" }, 401);
    }

    await clearLoginFailures(request, env);
    const response = jsonResponse({ ok: true });
    response.headers.set("set-cookie", await createSessionCookie(request, env));
    return response;
  } catch (error) {
    console.error("Failed to log in as admin", error);
    return jsonResponse({ error: "ログインに失敗しました。" }, 500);
  }
};
