"use client";

import { useState } from "react";
import { Dialog } from "@/components/common/Dialog";
import { aiLanguages, aiProviderNames } from "@/lib/ai";
import { useAiStatus } from "./AiDialogs";
import type { TranslationSetup } from "./useLiveTranslation";

export function LiveTranslationDialog({ chatId, current, onChange, onClose }: {
  chatId: number; current: TranslationSetup | null; onChange: (setup: TranslationSetup | null) => void; onClose: () => void;
}) {
  const status = useAiStatus();
  const [language, setLanguage] = useState<TranslationSetup["language"]>(current?.language ?? "en");
  const [confirm, setConfirm] = useState(false);
  return <Dialog title="Live chat translation" onClose={onClose}>
    <form className="dialog-fields" onSubmit={(event) => {
      event.preventDefault();
      if (status?.provider && confirm) { onChange({ chatId, provider: status.provider, language }); onClose(); }
    }}>
      <p className="muted">Chatty sends new incoming plain-text messages from this open conversation for translation. It skips disappearing messages. Translations appear only on this device during this chat session.</p>
      <label className="field-label">Translate to
        <select className="form-input" value={language} onChange={(event) => { setLanguage(event.target.value as TranslationSetup["language"]); setConfirm(false); }}>
          {Object.entries(aiLanguages).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {status?.provider ? <label className="setting-check"><input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
        Allow sharing eligible incoming messages with {aiProviderNames[status.provider]} while this chat is open
      </label> : <p className="muted" role="status">{status ? status.error || "AI translation is unavailable." : "Checking AI availability…"}</p>}
      <div className="dialog-actions">
        {current && <button type="button" className="btn-secondary" onClick={() => { onChange(null); onClose(); }}>Turn off translation</button>}
        <button type="submit" className="btn-primary" disabled={!status?.provider || !confirm}>{current ? "Update translation" : "Start translation"}</button>
      </div>
    </form>
  </Dialog>;
}
