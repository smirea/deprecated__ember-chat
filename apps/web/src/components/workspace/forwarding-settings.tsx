import { useEffect, useRef, useState, type FormEvent } from "react";
import { MAX_EMAIL_ADDRESS_LENGTH, MAX_FORWARDING_ADDRESSES, type ForwardingAddresses } from "@ember/protocol";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { forwardingAddresses } from "@/lib/api";

export function ForwardingSettings({ primary, initial }: { primary: string | null; initial: ForwardingAddresses }) {
  const [{ primaryVerified, primaryVerificationAddress, addresses }, setCurrent] = useState(initial);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const revision = useRef(0);
  const pending = addresses.some(a => a.verificationAddress && !a.unavailable);
  const needsCheck = !!primary && (!primaryVerified || pending);

  async function refresh() {
    const requested = ++revision.current;
    try {
      const current = await forwardingAddresses();
      if (revision.current === requested) {
        setCurrent(current);
        setError("");
      }
    } catch {
      if (revision.current === requested) setError("Couldn’t check verification. Try again.");
    }
  }

  useEffect(() => {
    if (busy || !needsCheck) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [busy, needsCheck]);

  async function change(method: "POST" | "DELETE", emailAddress: string) {
    revision.current++;
    setBusy(true);
    setError("");
    try {
      setCurrent(await forwardingAddresses({ method, emailAddress }));
      if (method === "POST") setEmail("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t update your forwarding addresses.");
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!busy && email.trim()) void change("POST", email.trim());
  }

  async function copy(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(address);
    } catch {
      setError("Select the verification address and copy it manually.");
    }
  }

  function verification(emailAddress: string, verificationAddress: string) {
    return (
      <div className="space-y-2 rounded-lg bg-muted p-3">
        <p>Send a blank email from <strong className="wrap-anywhere">{emailAddress}</strong> to this one-time address. It won’t post to a channel.</p>
        <p className="select-all font-mono text-xs break-all">{verificationAddress}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" asChild><a href={`mailto:${verificationAddress}?subject=Verify%20my%20Ember%20address`}>Open email app</a></Button>
          <Button size="sm" variant="outline" onClick={() => copy(verificationAddress)}>{copied === verificationAddress ? "Copied" : "Copy address"}</Button>
        </div>
      </div>
    );
  }

  return (
    <section aria-labelledby="forwarding-title" className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-sm">
      <div>
        <h2 id="forwarding-title" className="text-lg font-semibold">Forwarding addresses</h2>
        <p className="mt-1 text-muted-foreground">
          Send to <strong className="text-foreground wrap-anywhere">chat+channel-name@stf.lol</strong> to post in a channel you’ve joined.{" "}
          {primaryVerified ? `You can add up to ${MAX_FORWARDING_ADDRESSES} extra addresses for posting by email.` : "Verify your primary address to add other addresses."}
        </p>
      </div>
      {primary ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium wrap-anywhere">{primary}</span>
          <span className="text-muted-foreground">Primary · {primaryVerified ? "Verified" : "Unverified"}</span>
        </div>
      ) : <p>Save a primary email address above to get started.</p>}
      {primary && primaryVerificationAddress && verification(primary, primaryVerificationAddress)}
      {addresses.map(({ emailAddress, verificationAddress, unavailable }) => (
        <div key={emailAddress} className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium wrap-anywhere">{emailAddress}</p>
              <p className="text-muted-foreground">{unavailable ? "In use by another account" : !primaryVerified ? "Paused" : verificationAddress ? "Awaiting verification" : "Verified"}</p>
            </div>
            <Button variant="ghost" size="sm" disabled={busy} aria-label={`Remove ${emailAddress}`} onClick={() => change("DELETE", emailAddress)}>Remove</Button>
          </div>
          {primaryVerified && verificationAddress && !unavailable && verification(emailAddress, verificationAddress)}
        </div>
      ))}
      {needsCheck && <Button className="self-start" variant="outline" size="sm" disabled={busy} onClick={refresh}>Check verification</Button>}
      {primaryVerified && addresses.length < MAX_FORWARDING_ADDRESSES && (
        <form onSubmit={add} className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Input
            type="email" required autoComplete="off" autoCapitalize="none" spellCheck={false} data-1p-ignore
            maxLength={MAX_EMAIL_ADDRESS_LENGTH} className="min-w-0 flex-[1_1_12rem] bg-background"
            aria-label="Additional email address" placeholder="Additional email address" disabled={busy}
            value={email} onChange={event => setEmail(event.target.value)}
          />
          <Button disabled={busy || !email.trim()} type="submit">Add address</Button>
        </form>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}
