import type { Env } from "../../lib/types";
import { clearSessionCookie } from "../../lib/admin-auth";
import { jsonResponse } from "../../lib/utils";

export const onRequestPost: PagesFunction<Env> = async ({ request }) => {
  const response = jsonResponse({ ok: true });
  response.headers.set("set-cookie", clearSessionCookie(request));
  return response;
};
