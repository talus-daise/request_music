import type { Env } from "../../lib/types";
import { isAdminAuthenticated, isAdminConfigured } from "../../lib/admin-auth";
import { jsonResponse } from "../../lib/utils";

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  return jsonResponse({
    authenticated: await isAdminAuthenticated(request, env),
    configured: isAdminConfigured(env)
  });
};
