import { MessageCircle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Brand } from "./Brand";

export function EmptyState({ title, description, icon: Icon = MessageCircle, children }: {
  title: string; description?: string; icon?: LucideIcon; children?: ReactNode;
}) {
  return <div className="empty-state">
    <span className="empty-icon"><Icon size={25} strokeWidth={1.65} aria-hidden="true" /></span>
    <p className="empty-title">{title}</p>
    {description && <p className="muted">{description}</p>}
    {children}
  </div>;
}

export function ListSkeleton({ rows = 6, label = "Loading conversations" }: { rows?: number; label?: string }) {
  return <div className="skeleton-list" role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: rows }, (_, index) => <div className="skeleton-row" aria-hidden="true" key={index}>
      <i className="skeleton-face" /><div><i /><i /></div>
    </div>)}
  </div>;
}

export function WorkspaceSkeleton() {
  return <main className="workspace" aria-busy="true" aria-label="Loading Chatty">
    <div className="workspace-frame">
      <div className="workspace-rail skeleton-rail"><Brand markOnly /></div>
      <aside className="workspace-sidebar"><div className="skeleton-heading"><i /><i /></div><ListSkeleton /></aside>
      <section className="workspace-loading" aria-hidden="true"><span className="skeleton-face" /><i /><i /><i /></section>
    </div>
  </main>;
}
