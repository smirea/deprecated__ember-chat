import { expect, it } from "vitest";
import { parseHtml } from "./index";
import { emailContent } from "./email";

it("Email keeps layout and links without allowing active content, automatic remote images or styles that escape into chat", () => {
  const mail = emailContent(parseHtml, `<table style="border-collapse:collapse"><tr><td bgcolor="#eee">
    <a href="https://example.org/news" style="background-color:navy;padding:12px;position:fixed;color:white">Read</a>
    <img src="https://example.org/logo" onerror="run()"><span style="background:url(https://example.org/pixel)">News</span>
    <a href="javascript:run()">No</a><script>run()</script><style>body{display:none}</style>
    <action-text-attachment sgid="someone"></action-text-attachment></td></tr></table>`);
  expect(mail.html).toContain("<table");
  expect(mail.html).toContain("background-color:navy");
  expect(mail.html).toContain('href="https://example.org/news"');
  expect(mail.html).not.toMatch(/position|onerror|run\(|script|url\(|<style|sgid|\ssrc=/);
  expect(mail.remoteImages).toBe(true);
});

it("A forwarded email retains the original sender and message even when the subject repeats", () => {
  const original = "<div><br></div><br><div><div>---------- Forwarded message ---------<br>From: <strong>Team</strong> &lt;news@example.org&gt;<br>Date: Yesterday<br>Subject: Notes<br>To: Alex<br></div><br><br><div>Hello</div></div>";
  const mail = emailContent(parseHtml, original, { subject: "Fwd: Notes" });
  expect(mail.headers).toEqual([["From", "Team <news@example.org>"], ["Date", "Yesterday"], ["To", "Alex"]]);
  expect(mail.html).toContain("Hello");
  expect(mail.html).not.toMatch(/Forwarded message|Subject:|<br>/);
});

it("Only inline images delivered with this email can use a private file URL", () => {
  const logo = "/files/room/upload/signature/logo.png";
  const html = `<img src="cid:logo"><img src="/files/room/other/key/photo.png"><img src="cid:missing" alt="Drawing">`;
  const saved = emailContent(parseHtml, html, { inline: new Map([["logo", logo]]) });
  const shown = emailContent(parseHtml, saved.html, { host: "chat.stf.lol" });
  expect(shown.html).toContain(logo);
  expect(shown.html).toContain("Drawing");
  expect(shown.html).not.toContain("photo.png");
  expect(shown.remoteImages).toBe(false);
});
