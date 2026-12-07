import { z } from "zod";
import { requireIdentity, checkOrigin, rateLimit } from "@/server/auth";
import { agentBoundary, agentJson, agentError } from "@/server/agent-http";
import {
  addChannel,
  insightsOverview,
  refreshChannel,
  removeChannel,
  suggestMetadata,
  videoInsight,
} from "@/server/youtube";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { headers: { "Cache-Control": "no-store" } };
const channelId = z.string().regex(/^UC[\w-]{22}$/);
const videoId = z.string().regex(/^[\w-]{11}$/);
const keyword = z.string().trim().max(100).optional();

async function handle(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    agentBoundary(request);
    const me = await requireIdentity();
    const { path } = await context.params;
    if (request.method !== "GET") checkOrigin(request);
    const key = path.join("/");
    if (key === "overview" && request.method === "GET")
      return Response.json(insightsOverview(me.workspaceId), noStore);
    if (key === "channels" && request.method === "POST") {
      rateLimit(`yt-channel:${me.workspaceId}`, 30, 3600000);
      const input = z
        .object({
          channel: z.string().trim().min(2).max(200),
          role: z.enum(["own", "competitor"]),
        })
        .strict()
        .parse(await agentJson(request));
      return Response.json(
        await addChannel(me.workspaceId, input.channel, input.role),
        { status: 201, ...noStore },
      );
    }
    if (
      path[0] === "channels" &&
      path.length === 3 &&
      path[2] === "refresh" &&
      request.method === "POST"
    ) {
      rateLimit(`yt-refresh:${me.workspaceId}`, 60, 3600000);
      return Response.json(
        await refreshChannel(me.workspaceId, channelId.parse(path[1])),
        noStore,
      );
    }
    if (
      path[0] === "channels" &&
      path.length === 2 &&
      request.method === "DELETE"
    )
      return Response.json(
        removeChannel(me.workspaceId, channelId.parse(path[1])),
      );
    if (path[0] === "videos" && path.length === 2 && request.method === "GET") {
      const url = new URL(request.url);
      return Response.json(
        videoInsight(
          me.workspaceId,
          videoId.parse(path[1]),
          keyword.parse(url.searchParams.get("keyword") ?? undefined) ||
            undefined,
        ),
        noStore,
      );
    }
    if (
      path[0] === "videos" &&
      path.length === 3 &&
      path[2] === "suggest" &&
      request.method === "POST"
    ) {
      rateLimit(`yt-suggest:${me.workspaceId}`, 20, 3600000);
      const input = z
        .object({ keyword })
        .strict()
        .parse(await agentJson(request));
      return Response.json(
        await suggestMetadata(
          me.workspaceId,
          videoId.parse(path[1]),
          input.keyword || undefined,
        ),
        noStore,
      );
    }
    return Response.json({ error: { message: "Not found." } }, { status: 404 });
  } catch (error) {
    return agentError(error);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
