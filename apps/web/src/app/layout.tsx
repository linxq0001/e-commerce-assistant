import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppNavigation } from "@/components/app-navigation";
import { ImageLightbox } from "@/components/image-lightbox";
import { QueryProvider } from "@/components/providers/query-provider";
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const geist = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "电商商品助手",
  description: "云端模块化单体与本地代理协同工作台",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className={`${geist.variable} ${geistMono.variable}`}>
        <QueryProvider>
          <TooltipProvider delayDuration={300}>
            <ConfirmDialogProvider>
              <AppNavigation />
              <ImageLightbox />
              <div
                id="main-content"
                tabIndex={-1}
                className="min-h-[100dvh] min-w-0 overflow-x-clip pt-13 outline-none transition-[padding] duration-200 xl:pl-[var(--app-sidebar-width,15rem)]"
              >
                {children}
              </div>
              <Toaster />
            </ConfirmDialogProvider>
          </TooltipProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
