import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppNavigation } from "@/components/app-navigation";
import { ImageLightbox } from "@/components/image-lightbox";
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
  description: "独立运行的商品采集与发布工作台",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className={`${geist.variable} ${geistMono.variable}`}>
        <AppNavigation />
        <ImageLightbox />
        <div
          id="main-content"
          tabIndex={-1}
          className="min-h-[100dvh] pt-12 outline-none transition-[padding] duration-200 xl:pl-[var(--app-sidebar-width,15.5rem)]"
        >
          {children}
        </div>
      </body>
    </html>
  );
}
