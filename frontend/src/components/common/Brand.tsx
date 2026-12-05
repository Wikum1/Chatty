import { AudioWaveform } from "lucide-react";

export function Brand({ markOnly = false }: { markOnly?: boolean }) {
  return <span className="brand">
    <span className="brand-mark" aria-hidden="true"><AudioWaveform size={21} strokeWidth={2.3} /></span>
    {!markOnly && <span className="brand-name">Chatty<span>.</span></span>}
  </span>;
}
