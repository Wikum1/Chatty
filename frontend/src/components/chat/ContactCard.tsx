"use client";

import { useEffect, useRef, useState } from "react";
import { contactQuery } from "@/lib/contact-link";
import type { User } from "@/lib/types";

export function ContactCard({ user }: { user: User & { username: string } }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    let closed = false;
    const link = window.location.origin + "/chat" + contactQuery({ contactId: user.id, username: user.username });
    setUrl(link);
    void import("@/vendor/qrcode.mjs").then(({ qrcode }) => {
      if (closed || !canvas.current) return;
      const node = canvas.current;
      const qr = qrcode(0, "M");
      qr.addData(link, "Byte");
      qr.make();
      const modules = qr.getModuleCount();
      const scale = 6;
      const quiet = 4;
      node.width = node.height = (modules + quiet * 2) * scale;
      const context = node.getContext("2d");
      if (!context) throw Error("Canvas unavailable");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, node.width, node.height);
      context.fillStyle = "#080b12";
      for (let row = 0; row < modules; row++) {
        for (let column = 0; column < modules; column++) {
          if (qr.isDark(row, column)) context.fillRect((column + quiet) * scale, (row + quiet) * scale, scale, scale);
        }
      }
    }).catch(() => { if (!closed) setStatus("Could not draw the QR code. You can still copy the link."); });
    return () => { closed = true; };
  }, [user.id, user.username]);

  async function copy() {
    try { await navigator.clipboard.writeText(url); setStatus("Contact link copied."); }
    catch { setStatus("Select and copy the link below."); }
  }

  return <div className="dialog-fields">
    <p className="muted text-sm">People can open this contact link when your profile is visible in search.</p>
    <canvas ref={canvas} className="contact-qr" role="img" aria-label={`Contact QR code for @${user.username}`} />
    <input aria-label="Contact link" className="form-input" readOnly value={url} onFocus={(event) => event.target.select()} />
    <button type="button" className="btn-secondary" disabled={!url} onClick={() => void copy()}>Copy contact link</button>
    {status && <p role="status" className="muted text-sm">{status}</p>}
  </div>;
}
