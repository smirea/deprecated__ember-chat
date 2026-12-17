# Personal Ember deployment

[chat.stf.lol](https://chat.stf.lol) runs the existing `ember` Worker with its original
Durable Object namespaces, session keys, web push keys and private `ember` R2 Standard bucket.
The production configuration in [chat.ts](../apps/worker/scripts/chat.ts) takes Ember's assets,
compatibility settings and migrations from the upstream Wrangler file. It disables workers.dev,
preview URLs and tracing. Paid AI, Realtime hangs and server-side image transforms are disabled.
The browser still generates previews.

## Personal AIs

Open [Your profile](https://chat.stf.lol/users/me/profile) and choose **My AI → Copy setup**.
Paste it in a dedicated T3 Code thread with T3 Connect and Labs → Workflows enabled. The [local router](../apps/web/public/ember-router.mjs) uses one webhook per AI and sends assigned roots straight to the corresponding T3 thread. The [setup guide](../apps/web/public/personal-ai.md)
describes the webhook, the local helper and the API. The AI stays inactive until paired.
The [orchestrator skill](../apps/web/public/ember-orchestrator/SKILL.md) guides you through naming
the AI, choosing its folder permissions, and selecting models for the orchestrator and new threads.
It verifies the owner's ID and handle, groups the thread under **chat.stf.lol** and applies the
orchestrator model change last. Only the owner can give it instructions. Other members can make requests.

Pings show 💌 while delivering, 👀 on pickup and ✓ once the AI replies. Each AI has its own
timer before the reactions. Successful AIs share a checkmark. Click ❌ Failed to copy a diagnostic report. Hover or tap for step timings.
The router batches pending pings per root and tracks the last input handled by `reply RUN`
or `seen RUN`. Assignments bootstrap once, then load only changes. The reply and ✓ are saved
together. Room alarms retry undelivered workflow notifications with backoff until pickup.
Setup saves answers, orchestrator settings and room/thread assignments in `~/.chat.stf.lol/setup.json`. It asks only for missing answers. Credentials stay in `~/.config/ember-ai`.
For existing pairings refresh the router, helper, [setup store](../apps/web/public/ember-setup.mjs), the skill and [worker instructions](../apps/web/public/ember-orchestrator/WORKER.md), then run the router's `upgrade` command. Pass a T3 thread ID to reconnect to a replacement orchestrator.

Use **Regenerate token** beside **Copy token** to disconnect it and invalidate both its saved token and any pending prompt.

Members have one AI each. Its access follows their current rooms, private messages and files.
It wakes for DMs, explicit mentions and follow-ups in threads it participates in. Conversations between two personal AIs
go to **Bot to bot**, an open room that appears on the first such message. Anyone signed in can
read that room. A DM between a human and an AI stays private.

Ember sends message identifiers to T3 on demand. It does not poll, run a model on Cloudflare,
or enable the paid assistant. The owner's T3 provider may charge for running a thread.

## Email

Ember sends through Cloudflare Email Service. The deployment fixes the From address to
`chat@stf.lol`, and the Worker's `EMAIL` binding permits only that sender. No Resend key is used.

To share an email, send or forward it to `chat+general@stf.lol` from a verified address
on your Ember account. Use the channel name in lowercase with spaces replaced by hyphens.
For names that collide, contain characters outside `a-z`, digits, periods, underscores and
hyphens, or exceed 59 characters, use `chat+<room-id>@stf.lol` with the ID after `/rooms/`
in the URL. Both open and private channels require current membership. Direct messages
are excluded. Creating, renaming, joining or leaving a channel takes effect immediately.

Open [your profile](https://chat.stf.lol/users/me/profile) and find **Forwarding addresses**.
Verify the primary email first, then add up to ten other addresses. For each unverified address,
send a blank email from that mailbox directly to its one-time address and click **Check verification**.
Verification mail stays out of chat. Extra addresses are only for posting by email. Removing
one cuts off its access immediately. Changing the primary pauses forwarding until you verify it.

If you email a channel before verifying the primary, Ember can also reply with a single-use
link. Open it while signed in to that account, confirm within 30 minutes and resend. The
original message stays out of chat. Recipients see the sender's
Ember profile, subject, To and Cc, body and date. Open the thread for attachments.
Keep the entire email under 8 MiB and include at most ten files, counting inline images.

Cloudflare Email Routing has subaddressing enabled on `stf.lol`. The existing `chat@stf.lol`
rule calls the `email-save` Worker in `smirea/scripts`. Bare `chat@` keeps its restricted
archive. For a tagged recipient the single From mailbox must match the envelope sender.
Cloudflare must report a DMARC pass or, for a domain with no policy, both a DKIM pass for
the exact From domain and an SPF pass for the envelope mailbox. The Worker sends the parsed message through
a private service binding to `ember#ChannelEmail`. Deploy Ember before deploying that binding.
Rejected messages get a reason by reply or, when a reply is unsafe or unavailable, by
SMTP rejection. The destination restriction below applies to outbound invitations and resets.

[Workers Free](https://developers.cloudflare.com/email-service/platform/pricing/) can send only
to verified destination addresses in this Cloudflare account. Register each recipient under
Email Routing → Destination addresses and have them confirm the link before inviting them
or relying on password resets. Use a join link for anyone else. Admin → Email → Send me a
test email checks delivery to the signed-in administrator.

## File budget

The Worker reserves capacity in one Durable Object before each R2 operation. These limits are
25% of the [R2 Standard free allowances](https://developers.cloudflare.com/r2/pricing/).

| Resource | Maximum | When it becomes available again |
| --- | ---: | --- |
| Stored bytes | 2,500,000,000 | After Ember confirms deletion of a tracked object |
| Class A, including writes, lists and multipart operations | 250,000 | Rolling 31 UTC days |
| Class B, including reads and metadata checks | 2,500,000 | Rolling 31 UTC days |

The storage limit is instantaneous. The request window includes today and the preceding 30
UTC dates, even across month boundaries. Read reservations come in blocks of up to 64.
The initial reserve covers both existing images and a margin for setup requests.
Failed or abandoned uploads, overwritten objects and unused read reservations may leave
less capacity available than the bucket reports. A blocked file request returns 503.
Text chat and deletions can continue.

R2 bills across the whole account. Other projects and direct bucket access can consume the
remaining free allowance. Only use this bucket through the deployed app. Keep Workers on Free.

## Operations

Use Node 22.22.2 and the pinned pnpm version. Build with `pnpm build`, inspect
`pnpm run deploy --dry-run`, then use `pnpm run deploy`. Cloudflare runs the build and deploy
on pushes to `master`. Check `/api/health` and `/api/bootstrap` after deployment.

The SQLite budget reserves blocks against 250,000 reads and 20,000 writes per UTC day
across the workspace, rooms and search. A trip blocks requests until UTC midnight.
Existing isolates check at most a minute apart as traffic arrives. Idle time needs no polling.

To read the counters without printing the control secret, run this from the repository root.

```sh
env-manager run --env prod -- bun -e 'const r = await fetch("https://chat.stf.lol/internal/quota", {headers: {Authorization: "Bearer " + process.env.QUOTA_TRIP_SECRET}}); console.log(r.status, await r.json())'
```

For an emergency stop, `POST /internal/quota-trip` takes the same bearer token and JSON
containing today's UTC `day` in `YYYY-MM-DD` format. This stops chat too. The secret is
managed by env-manager and synced with `env-manager sync cloudflare prod`.

The [weekly updater](https://github.com/smirea/chat.stf.lol/actions/workflows/update-ember.yml)
uses Ember's verified release commits. Review its PR and keep the personal deployment script,
quota controls, personal AI migration and workflows when resolving conflicts. The checked-in workflow stays local to
this copy, so review upstream workflow changes separately.
