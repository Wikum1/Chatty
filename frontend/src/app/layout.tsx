import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AuthProvider } from "@/contexts/AuthContext";
import { SocketProvider } from "@/contexts/SocketContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { ToastProvider } from "@/contexts/ToastContext";
import { PwaProvider } from "@/contexts/PwaContext";

export const metadata: Metadata = {
  title: "Chatty — Conversations in one place",
  description: "Private conversations, group chats, and calls in one place.",
  applicationName: "Chatty",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Chatty", statusBarStyle: "default" },
  icons: {
    icon: { url: "/icons/chatty-favicon-64.png", sizes: "64x64", type: "image/png" },
    apple: { url: "/icons/chatty-apple-180.png", sizes: "180x180", type: "image/png" }
  }
};

export const viewport: Viewport = { themeColor: "#13192c" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <ToastProvider>
            <AuthProvider>
              <SocketProvider><PwaProvider>{children}</PwaProvider></SocketProvider>
            </AuthProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
