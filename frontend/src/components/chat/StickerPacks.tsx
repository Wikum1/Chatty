"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useSocket } from "@/contexts/SocketContext";
import { apiFetch, getSessionId, uploadChatFile } from "@/lib/api";

type Sticker = { id: number; label: string; attachmentId: string; url: string };
type Pack = { id: number; name: string; stickers: Sticker[] };

export function StickerPacks({ onSend }: { onSend: (sticker: Sticker) => Promise<boolean> }) {
  const { mediaReady } = useAuth();
  const { socket } = useSocket();
  const [packs, setPacks] = useState<Pack[] | null>(null);
  const [id, setId] = useState<number | null>(null);
  const [managing, setManaging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pack = packs?.find((pack) => pack.id === id);

  const load = useCallback(async (signal?: AbortSignal) => {
    const token = getSessionId();
    try {
      const data = await apiFetch<{ packs: Pack[] }>("/stickers", {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000)
      });
      if (!signal?.aborted && getSessionId() === token) setPacks(data.packs);
    } catch (cause) {
      if (!signal?.aborted && getSessionId() === token) setError(cause instanceof Error ? cause.message : "Could not load sticker packs.");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => { void load(controller.signal); };
    refresh();
    socket?.on("stickers:changed", refresh);
    socket?.on("connect", refresh);
    return () => { controller.abort(); socket?.off("stickers:changed", refresh); socket?.off("connect", refresh); };
  }, [socket, load]);

  async function change(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update your stickers."); }
    finally { setBusy(false); }
  }

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = new FormData(form).get("name");
    void change(async () => {
      const result = await apiFetch<{ pack?: Pack }>("/stickers" + (pack ? "/" + pack.id : ""), {
        method: pack ? "PATCH" : "POST", body: JSON.stringify({ name }), signal: AbortSignal.timeout(10000)
      });
      if (result?.pack) { setId(result.pack.id); setManaging(true); }
      if (!pack) form.reset();
    });
  }

  function addSticker(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const image = data.get("image");
    if (!pack || !(image instanceof File) || !image.size) return;
    void change(async () => {
      if (image.size > 2 * 1024 * 1024) throw Error("Sticker images must be 2 MiB or smaller.");
      const token = getSessionId();
      const { file } = await uploadChatFile(image, "media", AbortSignal.timeout(20000));
      if (!token || getSessionId() !== token) throw Error("Your session changed.");
      await apiFetch("/stickers/" + pack.id, { method: "POST", body: JSON.stringify({ attachmentId: file.id, label: data.get("label") }),
        signal: AbortSignal.timeout(10000) });
      form.reset();
    });
  }

  return <div className="dialog-fields">
    {!packs && !error && <p className="muted" role="status">Loading sticker packs…</p>}
    <div className="feature-actions" aria-label="Sticker packs">
      {packs?.map((item) => <button className="btn-secondary" type="button" key={item.id} aria-pressed={pack?.id === item.id} disabled={busy}
        onClick={() => { setId(item.id); setManaging(false); setConfirmDelete(false); setError(""); }}>{item.name}</button>)}
      <button className="btn-secondary" type="button" disabled={busy} onClick={() => { setId(null); setManaging(true); setConfirmDelete(false); setError(""); }}>New pack</button>
    </div>

    {pack && <>
      <div className="sticker-grid">
        {pack.stickers.map((sticker) => <div key={sticker.id} className="sticker-asset">
          <button type="button" className="btn-secondary sticker-preview" disabled={busy} aria-label={"Send sticker " + sticker.label}
            onClick={() => {
              setBusy(true);
              setError("");
              void onSend(sticker).catch(() => setError("Could not queue the sticker.")).finally(() => setBusy(false));
            }}>
            {mediaReady ? <img src={sticker.url} alt={sticker.label} loading="lazy" /> : sticker.label}
          </button>
          {managing && <button type="button" className="btn-secondary danger-text" disabled={busy} aria-label={"Remove sticker " + sticker.label}
            onClick={() => void change(() => apiFetch("/stickers/" + pack.id + "/assets/" + sticker.id,
              { method: "DELETE", signal: AbortSignal.timeout(10000) }))}>Remove</button>}
        </div>)}
      </div>
      {!pack.stickers.length && <p className="muted">This pack has no stickers yet.</p>}
      <button type="button" className="btn-secondary justify-self-start" aria-expanded={managing}
        onClick={() => { setManaging(!managing); setConfirmDelete(false); }}>{managing ? "Done managing" : "Manage pack"}</button>
    </>}

    {managing && <form key={pack ? pack.id + ":" + pack.name : "new"} className="feature-entry" onSubmit={saveName}>
      <label className="field-label">Pack name<input className="form-input" name="name" maxLength={36} required defaultValue={pack?.name} /></label>
      <button type="submit" className="btn-secondary justify-self-start" disabled={busy}>{pack ? "Rename pack" : "Create pack"}</button>
    </form>}

    {pack && managing && <>
      <form className="feature-entry" onSubmit={addSticker}>
        <label className="field-label">Sticker image<input type="file" name="image" className="form-input" disabled={busy}
          accept="image/png,image/jpeg,image/webp,image/gif" required /></label>
        <label className="field-label">Sticker description<input name="label" className="form-input" maxLength={80} required /></label>
        <button type="submit" className="btn-primary justify-self-start" disabled={busy}>Add sticker</button>
      </form>
      {confirmDelete ? <div className="feature-actions">
        <button className="btn-secondary" type="button" onClick={() => setConfirmDelete(false)}>Keep pack</button>
        <button className="btn-secondary danger-text" type="button" disabled={busy} onClick={() => void change(async () => {
          await apiFetch("/stickers/" + pack.id, { method: "DELETE", signal: AbortSignal.timeout(10000) });
          setId(null); setManaging(false); setConfirmDelete(false);
        })}>Confirm delete pack</button>
      </div> : <button type="button" className="btn-secondary danger-text justify-self-start" onClick={() => setConfirmDelete(true)}>Delete pack</button>}
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
