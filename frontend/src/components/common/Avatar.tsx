"use client";

import { useState } from "react";
import { initials } from "@/lib/chat";

export function Avatar({ name, image, online, size = "md" }: {
  name: string;
  image?: string | null;
  online?: boolean;
  size?: "sm" | "md" | "lg";
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const tone = Array.from(name).reduce((sum, char) => sum + char.codePointAt(0)!, 0) % 4;

  return <span className="avatar" data-size={size} data-color={tone} aria-hidden="true">
    {image && image !== failedImage
      ? <img src={image} alt="" referrerPolicy="no-referrer" onError={() => setFailedImage(image)} />
      : initials(name)}
    {online && <span className="avatar-online" />}
  </span>;
}
