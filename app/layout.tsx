import type { Metadata } from "next";
import { headers } from "next/headers";
// Shared styles first, then each feature's own, so a feature's rules win
// over shared rules of the same weight.
import "./globals.css";
import "./app-header.css";
import "./weekly-planner/weekly-planner.css";
import "./course-planner/course-planner.css";
import "./coach.css";

const title = "LoadLens — Student capacity planner";
const description =
  "See whether your academic work can realistically fit into your week, then build a balanced plan.";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ??
    requestHeaders.get("host") ??
    "localhost:3001";
  const protocol = requestHeaders.get("x-forwarded-proto") ??
    (host.startsWith("localhost") ? "http" : "https");
  const baseUrl = new URL(`${protocol}://${host}`);
  const imageUrl = new URL("/og.png", baseUrl).toString();

  return {
    metadataBase: baseUrl,
    title,
    description,
    openGraph: {
      type: "website",
      url: baseUrl,
      siteName: "LoadLens",
      title,
      description,
      images: [{ url: imageUrl, width: 1729, height: 910, alt: "LoadLens weekly capacity planner and workload heatmap" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imageUrl],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
