"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";

export function Dialog({ title, onClose, children, description, closeButton = true }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  description?: string;
  closeButton?: boolean;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { t } = useTheme();
  useEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog ref={element} className="ui-dialog" aria-labelledby={id} aria-describedby={description ? `${id}-description` : undefined}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.currentTarget === event.target) onClose(); }}>
      <div className="ui-dialog-body">
        <header className="ui-dialog-header">
          <div>
            <h2 id={id} className="ui-dialog-title">{title}</h2>
            {description && <p id={`${id}-description`} className="muted mt-1 text-sm">{description}</p>}
          </div>
          {closeButton && <button type="button" className="icon-button" aria-label={t("Close dialog")} onClick={onClose}><X size={19} /></button>}
        </header>
        {children}
      </div>
    </dialog>
  );
}
