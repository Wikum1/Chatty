import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/chat",
    name: "Chatty",
    short_name: "Chatty",
    description: "Private conversations, group chats, and calls in one place.",
    start_url: "/chat",
    scope: "/",
    display: "standalone",
    background_color: "#090d1b",
    theme_color: "#13192c",
    icons: [
      { src: "/icons/chatty-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/chatty-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/chatty-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  };
}
