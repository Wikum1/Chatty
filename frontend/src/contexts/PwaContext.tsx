"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/common/Dialog";

type InstallRequest = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const PwaContext = createContext<{ installed: boolean; openInstall: () => void } | null>(null);

export function PwaProvider({ children }: { children: React.ReactNode }) {
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const request = useRef<InstallRequest | null>(null);
  const activate = useRef(false);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [nativePrompt, setNativePrompt] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [appleTouch, setAppleTouch] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [update, setUpdate] = useState<"waiting" | "applying" | null>(null);
  const [updateError, setUpdateError] = useState("");

  useEffect(() => {
    const worker = navigator.serviceWorker;
    const display = window.matchMedia("(display-mode: standalone)");
    const standalone = () => display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const onDisplay = () => setInstalled(standalone());
    onDisplay();
    setAppleTouch(/iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
    let disposed = false;
    let tracked: ServiceWorker | null;
    let lastUpdate = 0;

    function offer() {
      if (disposed) return;
      if (registration.current?.waiting && worker?.controller) setUpdate("waiting");
    }
    function observe() {
      tracked?.removeEventListener("statechange", offer);
      tracked = registration.current?.installing ?? null;
      tracked?.addEventListener("statechange", offer);
    }
    function rememberPrompt(event: Event) {
      event.preventDefault();
      request.current = event as InstallRequest;
      setNativePrompt(true);
    }
    function finishInstall() {
      request.current = null;
      setNativePrompt(false);
      setInstalled(true);
      setInstallOpen(false);
    }
    function changedController() {
      if (activate.current) {
        clearTimeout(timeout.current);
        window.location.reload();
      } else {
        setUpdate(null);
      }
    }
    function check() {
      if (document.hidden || Date.now() - lastUpdate < 10 * 60_000) return;
      lastUpdate = Date.now();
      void registration.current?.update().then(offer).catch(() => {});
      worker?.controller?.postMessage({ type: "CHATTY_WARM_SHELL" });
    }

    window.addEventListener("beforeinstallprompt", rememberPrompt);
    window.addEventListener("appinstalled", finishInstall);
    display.addEventListener("change", onDisplay);
    if (worker && window.isSecureContext) {
      worker.addEventListener("controllerchange", changedController);
      window.addEventListener("online", check);
      document.addEventListener("visibilitychange", check);
      void worker.register("/sw.js", { scope: "/", updateViaCache: "none" }).then((registered) => {
        if (disposed) return;
        registration.current = registered;
        registered.addEventListener("updatefound", observe);
        observe();
        offer();
      }).catch(() => {});
    }
    return () => {
      disposed = true;
      clearTimeout(timeout.current);
      registration.current?.removeEventListener("updatefound", observe);
      tracked?.removeEventListener("statechange", offer);
      worker?.removeEventListener("controllerchange", changedController);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      display.removeEventListener("change", onDisplay);
      window.removeEventListener("beforeinstallprompt", rememberPrompt);
      window.removeEventListener("appinstalled", finishInstall);
    };
  }, []);

  async function install() {
    const item = request.current;
    if (!item) return;
    request.current = null;
    setNativePrompt(false);
    try {
      await item.prompt();
      if ((await item.userChoice).outcome === "accepted") setInstallOpen(false);
    } catch {}
  }

  function updateApplication() {
    const waiting = registration.current?.waiting;
    if (!waiting) { setUpdate(null); return; }
    if (!navigator.onLine) {
      setUpdateError("Reconnect to apply the update.");
      return;
    }
    setUpdate("applying");
    setUpdateError("");
    activate.current = true;
    waiting.postMessage({ type: "CHATTY_ACTIVATE_UPDATE" });
    timeout.current = setTimeout(() => {
      activate.current = false;
      setUpdate("waiting");
      setUpdateError("The update did not activate. Try again.");
    }, 15_000);
  }

  return <PwaContext.Provider value={{ installed, openInstall: () => setInstallOpen(true) }}>
    {children}
    {update && <aside className="pwa-update" aria-label="Chatty update">
      <p role="status">{update === "applying" ? "Applying Chatty update…" : "A Chatty update is ready."}</p>
      {updateError && <p className="danger-text" role="alert">{updateError}</p>}
      <div className="dialog-actions">
        <button className="btn-secondary" type="button" disabled={update === "applying"} onClick={() => setUpdate(null)}>Later</button>
        <button className="btn-primary" type="button" disabled={update === "applying"} onClick={updateApplication}>Update and reload</button>
      </div>
    </aside>}
    {installOpen && !installed && <Dialog title="Install Chatty" onClose={() => setInstallOpen(false)}>
      <div className="dialog-fields">
        {nativePrompt ? <button type="button" className="btn-primary" onClick={() => void install()}>Install app</button>
          : appleTouch ? <p>Open Chatty in Safari, tap <strong>Share</strong>, then choose <strong>Add to Home Screen</strong>.</p>
            : <p>Use your browser’s app installation command. In Edge, open <strong>Apps</strong> from the menu. In Safari on Mac, use <strong>File → Add to Dock</strong>.</p>}
      </div>
    </Dialog>}
  </PwaContext.Provider>;
}

export function usePwaInstall() {
  return useContext(PwaContext);
}
