import { initials } from "@/lib/chat";

export function Avatar({ name, image, online, size = "md" }: { name: string; image?: string | null; online?: boolean; size?: "sm" | "md" | "lg" }) {
  const sizeClass = size === "sm" ? "h-10 w-10 text-sm" : size === "lg" ? "h-14 w-14 text-lg" : "h-12 w-12 text-base";

  return (
    <div className="relative shrink-0">
      {image ? (
        <img src={image} alt={name} className={`${sizeClass} rounded-full object-cover`} />
      ) : (
        <div className={`${sizeClass} flex items-center justify-center rounded-full bg-emerald-500 font-black text-white shadow-sm`}>
          {initials(name)}
        </div>
      )}
      {online !== undefined && (
        <span className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white dark:border-zinc-950 ${online ? "bg-emerald-400" : "bg-zinc-400"}`} />
      )}
    </div>
  );
}
