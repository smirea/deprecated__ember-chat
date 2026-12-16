import { useEffect, useState } from "react";
import type { AiActivity } from "@ember/protocol";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useNameOf } from "@/hooks/use-directory";
import { UserAvatar } from "./user-avatar";

function duration(start: string, end: number, precise = false) {
  const ms = Math.max(0, end - Date.parse(start));
  if (precise && ms < 1000) return `${ms}ms`;
  if (precise && ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}:${rest}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}

function Timing({ entry, now }: { entry: AiActivity; now: number }) {
  const nameOf = useNameOf();
  const { bot, deliveringAt, startedAt, finishedAt } = entry;
  const end = finishedAt ? Date.parse(finishedAt) : now;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-1 tabular-nums">
      <strong className="truncate">{nameOf(bot)}</strong>
      <strong className="text-end">Total {duration(deliveringAt, end, true)}</strong>
      <span>💌 Delivering</span>
      <span className="text-end">{duration(deliveringAt, startedAt ? Date.parse(startedAt) : end, true)}</span>
      {startedAt && (
        <>
          <span>👀 Looking into it</span>
          <span className="text-end">{duration(startedAt, end, true)}</span>
        </>
      )}
    </div>
  );
}

function ProgressPill({ entries }: { entries: AiActivity[] }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const nameOf = useNameOf();
  const first = entries[0]!;
  const since = first.startedAt ?? first.deliveringAt;
  const done = !!first.finishedAt;
  useEffect(() => {
    if (done) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [done, since]);
  const names = entries.map(({ bot }) => nameOf(bot)).join(", ");
  const stage = done ? "Done" : first.startedAt ? "Looking into it" : "Delivering";
  return (
    <Tooltip open={open} onOpenChange={setOpen} delayDuration={180}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${stage} · ${names}`}
          onClick={() => setOpen(true)}
          className="mt-1 inline-flex min-h-6 max-w-full cursor-help flex-wrap items-center gap-x-1.5 gap-y-1 rounded-xl bg-hover px-2 text-xs text-message-muted hover:text-message-ink focus-visible:outline-2 focus-visible:outline-link touch:min-h-8 touch:rounded-2xl"
        >
          {done ? (
            <>
              <span className="font-bold text-positive">✓</span>
              Done
              {entries.map(({ id, bot }) => (
                <UserAvatar key={id} user={bot} className="size-5" />
              ))}
            </>
          ) : (
            <>
              <span aria-hidden className="text-sm">
                {first.startedAt ? "👀" : "💌"}
              </span>
              <span className="max-w-32 truncate font-medium">{names}</span>
              <span className="tabular-nums">{duration(since, now)}</span>
            </>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent collisionPadding={8} sideOffset={5} className="grid max-h-[60vh] w-56 gap-3 overflow-auto px-3 py-2.5">
        {entries.map((entry) => (
          <Timing key={entry.id} entry={entry} now={now} />
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

export function AiProgress({ activity }: { activity: AiActivity[] }) {
  const active = activity.filter((entry) => !entry.finishedAt);
  const done = activity.filter((entry) => entry.finishedAt);
  return (
    <>
      {active.map((entry) => (
        <ProgressPill key={entry.id} entries={[entry]} />
      ))}
      {!!done.length && <ProgressPill entries={done} />}
    </>
  );
}
