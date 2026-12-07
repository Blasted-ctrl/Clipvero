import { StudioPage } from "@/components/studio-pages";
import { notFound } from "next/navigation";
import { usesFastAPI } from "@/server/backend";
import { FoundationPage } from "@/components/foundation";
const sections = [
  "overview",
  "create",
  "projects",
  "characters",
  "pipelines",
  "automation",
  "review",
  "calendar",
  "analytics",
  "insights",
  "assets",
  "settings",
  "billing",
  "help",
];
export default async function Page({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (usesFastAPI()) {
    if (
      section !== "overview" &&
      section !== "settings" &&
      section !== "projects" &&
      section !== "create"
    )
      notFound();
    return (
      <FoundationPage
        section={section === "create" ? "projects" : section}
        creating={section === "create"}
      />
    );
  }
  if (!sections.includes(section)) notFound();
  return <StudioPage section={section} />;
}
