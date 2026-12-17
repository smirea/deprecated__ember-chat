import { WorkerEntrypoint } from "cloudflare:workers";
import { confirmEmail, receiveEmail } from "./channel-email";
import { withFiles } from "./files/budget";
import type { Env } from "./env";
import ember from "./index";
import { checkQuota, quotaFailure } from "./quota";

export * from "./index";
export { ChatQuota } from "./quota";

export default {
  async fetch(request, env) {
    if (!env.QUOTA || !env.QUOTA_TRIP_SECRET || !env.SESSION_SECRET || !env.CHAT_FILES) throw new Error("Missing chat quota, session or file configuration");
    const denied = await checkQuota(request, env);
    if (denied) return denied;
    const { pathname } = new URL(request.url);
    if (pathname === "/verify-email") return confirmEmail(request, env);
    if (/^\/api\/account\/(assistant|huddles|resend_api_key)(\/|$)/.test(pathname) && request.method !== "DELETE") {
      return Response.json({ error: "This integration is disabled on the free plan." }, { status: 403 });
    }
    return ember.fetch(request, withFiles(env));
  },
} satisfies ExportedHandler<Env>;

// Only the email-save service binding selects this entrypoint. Never mount it on the public router.
export class ChannelEmail extends WorkerEntrypoint<Env> {
  override async fetch(request: Request) {
    if (!this.env.QUOTA || !this.env.QUOTA_TRIP_SECRET || !this.env.CHAT_FILES || !this.env.SESSION_SECRET) throw new Error("Missing Ember email configuration");
    try {
      return await checkQuota(request, this.env) ?? await receiveEmail(request, withFiles(this.env));
    } catch (error) {
      const denied = quotaFailure(error);
      if (denied) return denied;
      throw error;
    }
  }
}
