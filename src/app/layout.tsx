import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import MetaPixel from "@/components/MetaPixel";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Same logo used in transactional emails (src/lib/brevo.ts) - also the
// image WhatsApp/Facebook/etc. show in a link preview card when someone
// shares a site link (e.g. a referral link), since none of that existed
// here before.
const LOGO_URL =
  "https://vf7pcobtrhakoohu.public.blob.vercel-storage.com/products/d668a454-d736-4695-a156-89a2b7aa42ff.png";

export const metadata: Metadata = {
  title: "Biggystone Fashion Atelier",
  description: "Luxury-look jewelry at real prices. Retail and pre-order wholesale.",
  verification: {
    google: "jqLgHP_OKZ2O5oowA6JFL5cBpkhbzLExnnEE5h2PtVs",
  },
  openGraph: {
    title: "Biggystone Fashion Atelier",
    description: "Luxury-look jewelry at real prices. Retail and pre-order wholesale.",
    siteName: "Biggystone Fashion Atelier",
    images: [{ url: LOGO_URL }],
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "Biggystone Fashion Atelier",
    description: "Luxury-look jewelry at real prices. Retail and pre-order wholesale.",
    images: [LOGO_URL],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <MetaPixel />
        {children}
      </body>
    </html>
  );
}
