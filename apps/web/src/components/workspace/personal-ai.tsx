import { createContext, useEffect, useRef, useState } from "react";
import { MAX_USER_NAME_LENGTH } from "@ember/protocol";
import { NavArrowDown } from "@/components/icons/iconoir";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { changeAiAvatar, myAi, renameAi, type PersonalAi } from "@/lib/api";
import { avatarVariantOf } from "@/lib/previews";
import { PictureField } from "./picture-picker";
import { BotMark } from "./user-avatar";

export const PersonalAiEnabled = createContext(false);

function setupPrompt({ handle, name, ownerId, ownerHandle }: PersonalAi, claim: string) {
  const origin = location.origin;
  return `Set up @${handle} in this T3 Code thread. Read ${origin}/ember-orchestrator/SKILL.md. Install the skill and check ~/.chat.stf.lol/setup.json by running this on the T3 server:
curl -fsS ${origin}/ember-install.mjs | bun - ${origin} ${handle} ${ownerId}
Follow the installed skill. Reuse my saved choices and thread routes. Skip the questions if complete, otherwise ask only for missing answers using native single-select inputs with free text. Switch this thread’s model last, only if requested.
For each new Ember conversation, reuse a suitable T3 thread or create a persistent top-level one in the appropriate T3 project with completion notifications off. Use the chat.stf.lol group across projects. Hand it the conversation and step away. Its worker should reply directly as my bot within the scope I choose. Use a thread by default. When I ask for a channel reply, post there with --channel, including for visuals.
Current bot name: ${JSON.stringify(name)}
Owner: @${ownerHandle} (ID ${ownerId})
Pairing code (15 min): ${claim}`;
}

export function PersonalAiSettings({ onboarding = false, ownerAvatar }: { onboarding?: boolean; ownerAvatar?: string }) {
  const [ai, setAi] = useState<PersonalAi>();
  const [name, setName] = useState("");
  const editingName = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState("");
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let current = true;
    myAi().then(
      (value) => {
        if (current) {
          setAi(value);
          setName(value.name);
        }
      },
      () => {
        if (current) setNotice("Couldn’t load your AI. Sign in with a member account and try again.");
      },
    );
    const refresh = () => {
      myAi().then(
        (value) => {
          if (current) {
            setAi(value);
            if (!editingName.current) setName(value.name);
          }
        },
        () => {},
      );
    };
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);

  async function act(perform: () => Promise<PersonalAi>, success: string) {
    setBusy(true);
    setNotice("");
    setFallback("");
    try {
      const { claim, token, ...value } = await perform();
      setAi(value);
      if (!claim && !token) {
        setName(value.name);
        editingName.current = false;
      }
      const copy = claim ? setupPrompt(value, claim) : token;
      if (copy) {
        try {
          await navigator.clipboard.writeText(copy);
        } catch {
          setFallback(copy);
          setNotice("Select and copy the private text below.");
          return;
        }
      }
      setNotice(success);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn’t update your AI.");
    } finally {
      setBusy(false);
    }
  }
  if (!ai)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {notice || "Loading your AI…"}
      </p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm">
      <div className="flex items-center gap-4">
        <div className="ai-face relative shrink-0 rounded-full">
          {onboarding ? (
            <img src={ai.avatarUrl} alt="" className="size-16 rounded-full object-cover" />
          ) : (
            <PictureField
              id="ai_avatar"
              label="Upload AI avatar"
              alt="AI avatar"
              size="small"
              src={!ai.customAvatar && ownerAvatar ? ownerAvatar : ai.avatarUrl}
              disabled={busy}
              onChoose={(file) => act(async () => changeAiAvatar({ file, variant: await avatarVariantOf(file) }), "AI avatar updated.")}
            />
          )}
          <BotMark top />
        </div>
        <div className="min-w-0">
          <strong className="break-all text-base">@{ai.handle}</strong>
          <p id="ai_avatar-description" className="text-muted-foreground">
            {ai.active ? "Connected" : "Not connected"}
          </p>
          {!onboarding && ai.customAvatar && (
            <button className="underline" disabled={busy} onClick={() => act(() => changeAiAvatar(null), "Following your avatar.")}>
              Use my avatar
            </button>
          )}
        </div>
      </div>
      {!onboarding && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => renameAi(name), "AI name saved.");
          }}
        >
          <label className="flex min-w-0 flex-1 flex-col gap-1 font-medium">
            AI display name
            <Input
              value={name}
              maxLength={MAX_USER_NAME_LENGTH}
              onChange={(e) => {
                editingName.current = true;
                setName(e.target.value);
              }}
            />
          </label>
          <Button variant="outline" disabled={busy || !name.trim() || name.trim() === ai.name}>
            Save name
          </Button>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => act(() => myAi("pair"), "Setup copied. Paste into T3 Code.")}>
          Copy setup
        </Button>
        <div className="inline-flex">
          <Button
            variant="outline"
            className={onboarding ? undefined : "rounded-e-none"}
            disabled={busy}
            onClick={() => act(() => myAi("token"), "Token copied.")}
          >
            Copy token
          </Button>
          {!onboarding && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="rounded-s-none border-s-0 px-2" aria-label="Token options" disabled={busy}>
                  <NavArrowDown className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setConfirming(true)}>Regenerate token…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {confirming && (
        <div className="flex flex-wrap items-center gap-2">
          <p>Replace the token and disconnect this AI?</p>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              setConfirming(false);
              void act(() => myAi("rotate"), "Token replaced. Copy setup to reconnect.");
            }}
          >
            Regenerate
          </Button>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      )}
      {notice && (
        <p role="status" className="text-muted-foreground">
          {notice}
        </p>
      )}
      {fallback && (
        <textarea aria-label="Private setup text" className="h-32 w-full rounded-md border p-2" readOnly onFocus={(e) => e.target.select()} value={fallback} />
      )}
    </div>
  );
}

export function AiWelcome({ close }: { close: () => void }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <aside className="fixed right-4 bottom-20 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-xl border bg-background p-3 shadow-lg sm:bottom-6">
        <span className="text-sm font-medium">Your AI is ready to pair</span>
        <Button size="sm" onClick={() => setOpen(true)}>
          Set up
        </Button>
        <Button variant="ghost" size="sm" onClick={close}>
          Later
        </Button>
      </aside>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle className="text-xl font-semibold">Meet your AI</DialogTitle>
        <DialogDescription className="sr-only">Connect your AI to T3 Code.</DialogDescription>
        <PersonalAiSettings onboarding />
        <Button variant="outline" onClick={close}>
          Continue to chat
        </Button>
      </DialogContent>
    </Dialog>
  );
}
