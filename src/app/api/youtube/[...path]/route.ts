import { z } from "zod";
import { requireIdentity, checkOrigin, rateLimit } from "@/server/auth";
import { agentBoundary, agentJson, agentError } from "@/server/agent-http";
import {
  beginYouTubeConnection,
  cancelYouTubeUpload,
  completeYouTubeConnection,
  disconnectYouTube,
  draftUploadMetadata,
  queueYouTubeUpload,
  retryYouTubeUpload,
  youtubeUploadStatus,
} from "@/server/youtube-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { headers: { "Cache-Control": "no-store" } };

async function handle(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    agentBoundary(request);
    const me = await requireIdentity();
    const { path } = await context.params;
    const key = path.join("/");
    if (request.method !== "GET") checkOrigin(request);
    if (key === "callback" && request.method === "GET") {
      const url = new URL(request.url);
      if (url.searchParams.has("error"))
        return Response.redirect(
          new URL("/insights?youtube=declined", request.url),
          303,
        );
      await completeYouTubeConnection(
        me,
        z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .parse(url.searchParams.get("state")),
        z.string().min(1).max(4096).parse(url.searchParams.get("code")),
      );
      return Response.redirect(
        new URL("/insights?youtube=connected", request.url),
        303,
      );
    }
    if (key === "status" && request.method === "GET")
      return Response.json(youtubeUploadStatus(me.workspaceId), noStore);
    if (key === "connect" && request.method === "POST") {
      rateLimit(`yt-connect:${me.workspaceId}`, 20, 3600000);
      return Response.json(beginYouTubeConnection(me), noStore);
    }
    if (key === "connection" && request.method === "DELETE")
      return Response.json(await disconnectYouTube(me.workspaceId));
    if (key === "uploads" && request.method === "POST") {
      rateLimit(`yt-upload:${me.workspaceId}`, 30, 3600000);
      return Response.json(
        queueYouTubeUpload(me.workspaceId, await agentJson(request)),
        { status: 201, ...noStore },
      );
    }
    if (key === "draft" && request.method === "POST") {
      rateLimit(`yt-draft:${me.workspaceId}`, 30, 3600000);
      return Response.json(
        await draftUploadMetadata(me.workspaceId, await agentJson(request)),
        noStore,
      );
    }
    if (
      path[0] === "uploads" &&
      path.length === 2 &&
      request.method === "DELETE"
    )
      return Response.json(
        cancelYouTubeUpload(me.workspaceId, z.string().uuid().parse(path[1])),
      );
    if (
      path[0] === "uploads" &&
      path.length === 3 &&
      path[2] === "retry" &&
      request.method === "POST"
    ) {
      const input = z
        .object({ confirmedMissing: z.boolean().default(false) })
        .strict()
        .parse(await agentJson(request));
      return Response.json(
        retryYouTubeUpload(
          me.workspaceId,
          z.string().uuid().parse(path[1]),
          input.confirmedMissing,
        ),
      );
    }
    return Response.json({ error: { message: "Not found." } }, { status: 404 });
  } catch (error) {
    return agentError(error);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
