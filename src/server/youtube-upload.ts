import { createHash, randomBytes } from "node:crypto";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { z } from "zod";
import {
  appUrl,
  pilotOwnerEmail,
  requirePilotWorkspace,
  type Identity,
} from "./auth";
import { all, dataDir, one, run, transaction } from "./db";
import { AppError, requireValue } from "./errors";
import { getAsset } from "./projects";
import { openCredentials, sealCredentials } from "./social";
import { youtubeUploadSchema, type YouTubeUpload } from "@/lib/youtube-upload";

/**
 * Direct uploads to the owner's own YouTube channel through the official
 * Data API: Google OAuth (offline access), resumable videos.insert, and
 * thumbnails.set. Uploads run in the publisher process, never in a web
 * request. A video is only sent after the owner fills in its metadata and
 * confirms the destination; sources are an approved current render or a
 * finished video file in the owner's upload folder (YOUTUBE_UPLOAD_DIR).
 *
 * Google limits: API projects that haven't passed YouTube's compliance audit
 * get every API upload locked private. Apps left in "Testing" on the OAuth
 * consent screen get refresh tokens that expire after seven days.
 */
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"]);
const MAX_ATTEMPTS = 8;

export function youtubeUploadDir() {
  return resolve(
    /* turbopackIgnore: true */ process.env.YOUTUBE_UPLOAD_DIR ||
      resolve(dataDir, "youtube-uploads"),
  );
}

export function oauthConfig() {
  const clientId = process.env.YOUTUBE_CLIENT_ID,
    secret = process.env.YOUTUBE_CLIENT_SECRET;
  if (!clientId || !secret)
    throw new AppError(
      503,
      "Add YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET to .env, then restart the website and publisher.",
    );
  const origin = new URL(appUrl());
  const local = ["localhost", "127.0.0.1"].includes(origin.hostname);
  if (origin.protocol !== "https:" && !local)
    throw new AppError(
      503,
      "Google sign-in needs an HTTPS APP_URL (or localhost) that matches the redirect URI in Google Cloud.",
    );
  return {
    clientId,
    secret,
    redirectUri: `${origin.origin}/api/youtube/callback`,
  };
}
export function oauthConfigured() {
  return !!process.env.YOUTUBE_CLIENT_ID && !!process.env.YOUTUBE_CLIENT_SECRET;
}

export class GoogleError extends Error {
  constructor(
    public status: number,
    public reason: string,
    message: string,
  ) {
    super(message);
  }
}

/** Bounded fetch that never echoes tokens or keys back in its errors. */
async function google(
  url: string,
  init: RequestInit & { timeout?: number } = {},
) {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(init.timeout ?? 30000),
    });
  } catch {
    throw new GoogleError(0, "network", "Google did not respond.");
  }
  return response;
}
async function readJson(response: Response) {
  const text = await response.text();
  if (text.length > 2 * 1024 * 1024)
    throw new GoogleError(response.status, "oversized", "Oversized response.");
  try {
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    throw new GoogleError(
      response.status,
      "unreadable",
      "Unreadable response.",
    );
  }
}
function errorReason(body: unknown, status: number) {
  const parsed = z
    .object({
      error: z.union([
        z.string(),
        z.object({
          errors: z.array(z.object({ reason: z.string() })).optional(),
          status: z.string().optional(),
        }),
      ]),
    })
    .safeParse(body);
  if (!parsed.success) return String(status);
  const e = parsed.data.error;
  return (
    (typeof e === "string" ? e : (e.errors?.[0]?.reason ?? e.status)) ??
    String(status)
  )
    .replace(/[^a-zA-Z0-9_]/g, "")
    .slice(0, 60);
}
const friendly = (reason: string) =>
  ({
    invalid_grant:
      "Google revoked or expired Clipvero's access. Reconnect YouTube. Apps in Testing mode must reconnect every seven days.",
    quotaExceeded:
      "Today's YouTube upload quota is used up. It resets at midnight Pacific time.",
    uploadLimitExceeded:
      "YouTube says this channel has reached its upload limit for now.",
    forbidden: "YouTube refused the upload for this channel.",
    youtubeSignupRequired:
      "This Google account has no YouTube channel. Create one, then reconnect.",
    invalidTitle: "YouTube rejected the title.",
    invalidDescription: "YouTube rejected the description.",
    invalidTags: "YouTube rejected the tags.",
    invalidPublishAt: "YouTube rejected the scheduled time.",
  })[reason] ?? `YouTube rejected the request (${reason}).`;

async function form(url: string, params: Record<string, string>) {
  const response = await google(url, {
    method: "POST",
    body: new URLSearchParams(params),
  });
  const body = await readJson(response);
  if (!response.ok) {
    const reason = errorReason(body, response.status);
    throw new GoogleError(response.status, reason, friendly(reason));
  }
  return body;
}

const tokenSchema = z.object({
  access_token: z.string().min(1).max(10000),
  refresh_token: z.string().min(1).max(10000).optional(),
  expires_in: z.number().positive().max(86400),
  scope: z.string().max(4000).optional(),
});

export function beginYouTubeConnection(me: Identity) {
  requirePilotWorkspace(me.workspaceId);
  const config = oauthConfig();
  const state = randomBytes(32).toString("hex");
  run("DELETE FROM social_oauth_states WHERE expires_at<?", Date.now());
  run(
    "INSERT INTO social_oauth_states VALUES (?,?,?,?,?)",
    createHash("sha256").update(state).digest("hex"),
    me.workspaceId,
    me.userId,
    "youtube",
    Date.now() + 600000,
  );
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  }).toString();
  return { url: url.toString() };
}

export async function completeYouTubeConnection(
  me: Identity,
  state: string,
  code: string,
) {
  requirePilotWorkspace(me.workspaceId);
  transaction(() => {
    const found = run(
      "DELETE FROM social_oauth_states WHERE state_hash=? AND workspace_id=? AND user_id=? AND provider='youtube' AND expires_at>?",
      createHash("sha256").update(state).digest("hex"),
      me.workspaceId,
      me.userId,
      Date.now(),
    );
    if (!found.changes)
      throw new AppError(
        403,
        "This sign-in request expired or was already used. Start again from Creator insights.",
      );
  });
  const config = oauthConfig();
  let token: z.infer<typeof tokenSchema>;
  try {
    token = tokenSchema.parse(
      await form("https://oauth2.googleapis.com/token", {
        code,
        client_id: config.clientId,
        client_secret: config.secret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      }),
    );
  } catch (error) {
    throw new AppError(
      502,
      error instanceof GoogleError
        ? error.message
        : "Google returned an incomplete sign-in response.",
    );
  }
  const granted = token.scope?.split(" ") ?? [];
  if (!granted.includes(SCOPES[0]))
    throw new AppError(
      403,
      "YouTube upload permission wasn't granted. Connect again and allow uploads.",
    );
  if (!token.refresh_token)
    throw new AppError(
      502,
      "Google didn't return offline access. Remove Clipvero at myaccount.google.com/permissions and connect again.",
    );
  const channel = await mineChannel(token.access_token);
  const id = crypto.randomUUID();
  transaction(() => {
    run(
      "UPDATE youtube_connections SET credentials='',disconnected_at=? WHERE workspace_id=? AND disconnected_at IS NULL",
      Date.now(),
      me.workspaceId,
    );
    run(
      "INSERT INTO youtube_connections VALUES (?,?,?,?,?,?,NULL,?)",
      id,
      me.workspaceId,
      channel.id,
      channel.title,
      sealCredentials(id, {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
      }),
      Date.now() + token.expires_in * 1000,
      Date.now(),
    );
  });
  return { channelId: channel.id, title: channel.title };
}

async function mineChannel(accessToken: string) {
  const response = await google(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  const body = await readJson(response);
  if (!response.ok)
    throw new AppError(502, friendly(errorReason(body, response.status)));
  const item = z
    .object({
      items: z
        .array(
          z.object({
            id: z.string(),
            snippet: z.object({ title: z.string() }),
          }),
        )
        .optional(),
    })
    .parse(body).items?.[0];
  if (!item)
    throw new AppError(
      409,
      "This Google account has no YouTube channel. Pick the account that owns your channel.",
    );
  return { id: item.id, title: item.snippet.title };
}

type ConnectionRow = {
  id: string;
  workspace_id: string;
  channel_id: string;
  title: string;
  credentials: string;
  expires_at: number;
};
function activeConnection(workspace: string) {
  return one<ConnectionRow>(
    "SELECT id,workspace_id,channel_id,title,credentials,expires_at FROM youtube_connections WHERE workspace_id=? AND disconnected_at IS NULL",
    workspace,
  );
}

export async function disconnectYouTube(workspace: string) {
  const connection = requireValue(
    activeConnection(workspace),
    "YouTube isn't connected.",
  );
  const leased = one(
    "SELECT id FROM youtube_uploads WHERE connection_id=? AND state='uploading' AND lease_until>?",
    connection.id,
    Date.now(),
  );
  if (leased)
    throw new AppError(
      409,
      "An upload is in progress. Wait for it to finish before disconnecting.",
    );
  const credentials = openCredentials(connection.id, connection.credentials);
  transaction(() => {
    run(
      "UPDATE youtube_connections SET credentials='',disconnected_at=? WHERE id=?",
      Date.now(),
      connection.id,
    );
    run(
      "UPDATE youtube_uploads SET state='cancelled',error='YouTube was disconnected before this upload started.',updated_at=? WHERE connection_id=? AND state='queued' AND session IS NULL",
      Date.now(),
      connection.id,
    );
  });
  // Best effort: revoke at Google too, so the token stops working there.
  if (credentials.refreshToken)
    await google("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      body: new URLSearchParams({ token: credentials.refreshToken }),
      timeout: 10000,
    }).catch(() => undefined);
  return { ok: true };
}

/** Returns a usable access token, refreshing it when it expires soon. */
async function accessToken(connection: ConnectionRow) {
  const credentials = openCredentials(connection.id, connection.credentials);
  if (connection.expires_at > Date.now() + 300000)
    return credentials.accessToken;
  const config = oauthConfig();
  if (!credentials.refreshToken)
    throw new GoogleError(401, "invalid_grant", friendly("invalid_grant"));
  const token = tokenSchema.parse(
    await form("https://oauth2.googleapis.com/token", {
      client_id: config.clientId,
      client_secret: config.secret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    }),
  );
  run(
    "UPDATE youtube_connections SET credentials=?,expires_at=? WHERE id=? AND disconnected_at IS NULL",
    sealCredentials(connection.id, {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? credentials.refreshToken,
    }),
    Date.now() + token.expires_in * 1000,
    connection.id,
  );
  return token.access_token;
}

/** Finished video files the owner placed in the upload folder. */
export function listUploadFiles() {
  const dir = youtubeUploadDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => VIDEO_EXT.has(extname(n).toLowerCase()))
    .flatMap((name) => {
      try {
        const info = statSync(resolve(dir, name));
        return info.isFile() && info.size > 0
          ? [{ name, bytes: info.size, modifiedAt: info.mtimeMs }]
          : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
    .slice(0, 100);
}
function uploadFilePath(name: string) {
  if (basename(name) !== name || name.startsWith("."))
    throw new AppError(400, "Choose a file from the upload folder.");
  if (!VIDEO_EXT.has(extname(name).toLowerCase()))
    throw new AppError(400, "Choose a video file.");
  return resolve(youtubeUploadDir(), name);
}

type RenderSource = {
  id: string;
  title: string;
  description: string | null;
  revision: number;
  output_asset_id: string;
};
function approvedRenders(workspace: string) {
  return all<RenderSource>(
    "SELECT id,title,description,revision,output_asset_id FROM projects WHERE workspace_id=? AND status IN ('approved','scheduled') AND rendered_revision=revision AND output_asset_id IS NOT NULL ORDER BY updated_at DESC LIMIT 100",
    workspace,
  );
}

const uploadSelect =
  "SELECT u.id,u.title,u.source_kind AS sourceKind,COALESCE(u.file_name,p.title,'Clipvero render') AS sourceName,u.bytes,u.uploaded_bytes AS uploadedBytes,u.privacy,u.publish_at AS publishAt,u.state,u.video_id AS videoId,u.error,u.note,u.created_at AS createdAt FROM youtube_uploads u LEFT JOIN projects p ON p.id=u.project_id";

export function youtubeUploadStatus(workspace: string) {
  const connection = activeConnection(workspace);
  return {
    configured: oauthConfigured(),
    connection: connection
      ? { channelId: connection.channel_id, title: connection.title }
      : null,
    uploadDir: youtubeUploadDir(),
    files: listUploadFiles(),
    renders: approvedRenders(workspace).map((p) => ({
      projectId: p.id,
      title: p.title,
      description: p.description ?? "",
    })),
    thumbnails: all<{ id: string; name: string }>(
      "SELECT id,name FROM assets WHERE workspace_id=? AND kind='image' AND mime IN ('image/png','image/jpeg') ORDER BY created_at DESC LIMIT 100",
      workspace,
    ),
    uploads: all<Omit<YouTubeUpload, "progress"> & { uploadedBytes: number }>(
      `${uploadSelect} WHERE u.workspace_id=? ORDER BY u.created_at DESC LIMIT 50`,
      workspace,
    ).map(({ uploadedBytes, ...u }) => ({
      ...u,
      progress:
        u.state === "uploading" && u.bytes
          ? Math.min(1, uploadedBytes / u.bytes)
          : null,
    })),
  };
}

export function queueYouTubeUpload(workspace: string, raw: unknown) {
  requirePilotWorkspace(workspace);
  const input = youtubeUploadSchema.parse(raw);
  const connection = requireValue(
    activeConnection(workspace),
    "Connect your YouTube channel first.",
  );
  let source: {
    projectId: string | null;
    revision: number | null;
    assetId: string | null;
    fileName: string | null;
    bytes: number;
  };
  if (input.source.kind === "render") {
    const projectId = input.source.projectId;
    const project = requireValue(
      approvedRenders(workspace).find((p) => p.id === projectId),
      "Only an approved, current render can be uploaded.",
    );
    const asset = getAsset(workspace, project.output_asset_id);
    source = {
      projectId: project.id,
      revision: project.revision,
      assetId: asset.id,
      fileName: null,
      bytes: asset.bytes,
    };
  } else {
    const path = uploadFilePath(input.source.name);
    let size: number;
    try {
      const info = statSync(path);
      if (!info.isFile()) throw new Error();
      size = info.size;
    } catch {
      throw new AppError(404, "That file is no longer in the upload folder.");
    }
    if (!size) throw new AppError(400, "That file is empty.");
    source = {
      projectId: null,
      revision: null,
      assetId: null,
      fileName: input.source.name,
      bytes: size,
    };
  }
  if (input.thumbnailAssetId) {
    const thumb = getAsset(workspace, input.thumbnailAssetId);
    if (
      thumb.kind !== "image" ||
      !["image/png", "image/jpeg"].includes(thumb.mime)
    )
      throw new AppError(400, "Thumbnails must be PNG or JPEG images.");
    if (thumb.bytes > 2 * 1024 * 1024)
      throw new AppError(400, "YouTube thumbnails must be 2 MB or smaller.");
  }
  const id = crypto.randomUUID(),
    now = Date.now();
  run(
    `INSERT INTO youtube_uploads(id,workspace_id,connection_id,source_kind,project_id,revision,asset_id,file_name,bytes,title,description,tags,category_id,privacy,publish_at,made_for_kids,thumbnail_asset_id,state,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`,
    id,
    workspace,
    connection.id,
    input.source.kind,
    source.projectId,
    source.revision,
    source.assetId,
    source.fileName,
    source.bytes,
    input.title,
    input.description,
    JSON.stringify(input.tags),
    input.categoryId,
    // YouTube only schedules private videos; it makes them public at publishAt.
    input.publishAt ? "private" : input.privacy,
    input.publishAt,
    input.madeForKids ? 1 : 0,
    input.thumbnailAssetId,
    now,
    now,
  );
  return { id };
}

export function cancelYouTubeUpload(workspace: string, id: string) {
  const changed = run(
    "UPDATE youtube_uploads SET state='cancelled',updated_at=? WHERE workspace_id=? AND id=? AND state IN ('queued','failed') AND session IS NULL AND (lease_until IS NULL OR lease_until<?)",
    Date.now(),
    workspace,
    id,
    Date.now(),
  );
  if (!changed.changes)
    throw new AppError(
      409,
      "Only uploads that haven't started sending can be cancelled.",
    );
  return { ok: true };
}

/**
 * Retry a failed upload, or an uncertain one after the owner confirmed in
 * YouTube Studio that the video isn't there (so a second copy can't appear).
 */
export function retryYouTubeUpload(
  workspace: string,
  id: string,
  confirmedMissing: boolean,
) {
  const row = requireValue(
    one<{ state: string }>(
      "SELECT state FROM youtube_uploads WHERE workspace_id=? AND id=?",
      workspace,
      id,
    ),
  );
  if (row.state === "uncertain" && !confirmedMissing)
    throw new AppError(
      409,
      "Check YouTube Studio first. Retry only if the video isn't there.",
    );
  const changed = run(
    "UPDATE youtube_uploads SET state='queued',session=NULL,attempts=0,uploaded_bytes=0,error=NULL,next_try=0,lease_until=NULL,lease_token=NULL,updated_at=? WHERE workspace_id=? AND id=? AND state IN ('failed','uncertain')",
    Date.now(),
    workspace,
    id,
  );
  if (!changed.changes)
    throw new AppError(409, "Only failed uploads can be retried.");
  return { ok: true };
}

type UploadRow = {
  id: string;
  workspace_id: string;
  connection_id: string;
  source_kind: "render" | "file";
  project_id: string | null;
  revision: number | null;
  asset_id: string | null;
  file_name: string | null;
  bytes: number;
  title: string;
  description: string;
  tags: string;
  category_id: string;
  privacy: string;
  publish_at: number | null;
  made_for_kids: number;
  thumbnail_asset_id: string | null;
  session: string | null;
  attempts: number;
};

function finish(
  id: string,
  token: string,
  fields: {
    state: string;
    error?: string | null;
    note?: string | null;
    videoId?: string | null;
    keepSession?: boolean;
    retryIn?: number;
  },
) {
  run(
    `UPDATE youtube_uploads SET state=?,error=?,note=COALESCE(?,note),video_id=COALESCE(?,video_id),${fields.keepSession ? "" : "session=NULL,"}next_try=?,lease_until=NULL,lease_token=NULL,updated_at=? WHERE id=? AND lease_token=?`,
    fields.state,
    fields.error ?? null,
    fields.note ?? null,
    fields.videoId ?? null,
    Date.now() + (fields.retryIn ?? 0),
    Date.now(),
    id,
    token,
  );
}

function claim() {
  return transaction(() => {
    const email = pilotOwnerEmail();
    const row = one<UploadRow>(
      "SELECT u.* FROM youtube_uploads u WHERE (?='' OR u.workspace_id IN (SELECT w.id FROM workspaces w JOIN users us ON us.id=w.owner_id WHERE lower(us.email)=?)) AND u.state IN ('queued','uploading') AND u.next_try<=? AND (u.lease_until IS NULL OR u.lease_until<?) ORDER BY u.created_at LIMIT 1",
      email,
      email,
      Date.now(),
      Date.now(),
    );
    if (!row) return null;
    const token = crypto.randomUUID();
    run(
      "UPDATE youtube_uploads SET state='uploading',lease_until=?,lease_token=?,attempts=attempts+1,updated_at=? WHERE id=?",
      Date.now() + 15 * 60000,
      token,
      Date.now(),
      row.id,
    );
    return { row, token };
  });
}

function sourcePath(row: UploadRow) {
  if (row.source_kind === "file") return uploadFilePath(row.file_name!);
  const project = one<{ revision: number; output_asset_id: string | null }>(
    "SELECT revision,output_asset_id FROM projects WHERE workspace_id=? AND id=? AND status IN ('approved','scheduled') AND rendered_revision=revision",
    row.workspace_id,
    row.project_id!,
  );
  if (
    !project ||
    project.revision !== row.revision ||
    project.output_asset_id !== row.asset_id
  )
    throw new AppError(
      409,
      "The video changed or lost its approval after it was queued. Queue it again.",
    );
  return resolve(
    dataDir,
    "assets",
    getAsset(row.workspace_id, row.asset_id!).filename,
  );
}

const videoSchema = z.object({
  id: z.string().min(1).max(64),
  status: z.object({ privacyStatus: z.string().optional() }).optional(),
});

/** One step of the upload queue; returns true when it did any work. */
export async function youtubeUploadTick() {
  const claimed = claim();
  if (!claimed) return false;
  const { row, token } = claimed;
  // Keep the lease alive while bytes are moving.
  const heartbeat = setInterval(() => {
    run(
      "UPDATE youtube_uploads SET lease_until=? WHERE id=? AND lease_token=?",
      Date.now() + 15 * 60000,
      row.id,
      token,
    );
  }, 60000);
  try {
    await uploadOne(row, token);
  } catch (error) {
    const reason = error instanceof GoogleError ? error.reason : "";
    const transient =
      error instanceof GoogleError &&
      (error.status === 0 || error.status >= 500 || error.status === 429);
    const message =
      error instanceof Error ? error.message : "The upload failed.";
    if (transient && row.attempts + 1 < MAX_ATTEMPTS)
      finish(row.id, token, {
        state: "uploading",
        error: message,
        keepSession: true,
        retryIn: Math.min(30 * 60000, 2 ** row.attempts * 30000),
      });
    else if (row.session || transient)
      // Bytes may have reached YouTube; never start a second copy blindly.
      finish(row.id, token, {
        state: "uncertain",
        error: `${message} Check YouTube Studio before retrying.`,
      });
    else finish(row.id, token, { state: "failed", error: message });
    if (reason === "invalid_grant")
      run(
        "UPDATE youtube_connections SET credentials='',disconnected_at=? WHERE id=?",
        Date.now(),
        row.connection_id,
      );
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}

async function uploadOne(row: UploadRow, token: string) {
  const connection = one<ConnectionRow>(
    "SELECT id,workspace_id,channel_id,title,credentials,expires_at FROM youtube_connections WHERE id=? AND disconnected_at IS NULL",
    row.connection_id,
  );
  if (!connection)
    throw new AppError(
      409,
      "YouTube was disconnected. Reconnect and queue it again.",
    );
  const path = sourcePath(row);
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new AppError(404, "The video file is missing.");
  }
  if (size !== row.bytes)
    throw new AppError(
      409,
      "The file changed after it was queued. Queue it again.",
    );
  const bearer = await accessToken(connection);
  const auth = { Authorization: `Bearer ${bearer}` };
  let session = row.session ? openSession(row.id, row.session) : null;
  let offset = 0;
  if (session) {
    // Resume: ask YouTube how much it already has.
    const status = await google(session, {
      method: "PUT",
      headers: {
        ...auth,
        "Content-Range": `bytes */${size}`,
        "Content-Length": "0",
      },
    });
    if (status.status === 200 || status.status === 201)
      return complete(row, token, auth, await readJson(status));
    if (status.status === 404 || status.status === 410)
      throw new GoogleError(
        410,
        "sessionExpired",
        "The resumable upload session expired.",
      );
    if (status.status !== 308) {
      const body = await readJson(status);
      throw new GoogleError(
        status.status,
        errorReason(body, status.status),
        friendly(errorReason(body, status.status)),
      );
    }
    const range = status.headers.get("range")?.match(/bytes=0-(\d+)/);
    offset = range ? Number(range[1]) + 1 : 0;
  } else {
    const init = await google(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          ...auth,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(size),
          "X-Upload-Content-Type": "video/*",
        },
        body: JSON.stringify(videoResource(row)),
      },
    );
    if (!init.ok) {
      const body = await readJson(init);
      const reason = errorReason(body, init.status);
      // Nothing was created yet, so this is a plain failure.
      throw new AppError(init.status === 403 ? 403 : 502, friendly(reason));
    }
    const location = init.headers.get("location");
    if (!location || !location.startsWith("https://www.googleapis.com/upload/"))
      throw new AppError(502, "YouTube didn't return an upload session.");
    session = location;
    run(
      "UPDATE youtube_uploads SET session=?,uploaded_bytes=0 WHERE id=? AND lease_token=?",
      sealSession(row.id, session),
      row.id,
      token,
    );
    row.session = "set";
  }
  let sent = offset,
    lastSave = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      sent += chunk.length;
      if (Date.now() - lastSave > 2000) {
        lastSave = Date.now();
        run(
          "UPDATE youtube_uploads SET uploaded_bytes=? WHERE id=? AND lease_token=?",
          sent,
          row.id,
          token,
        );
      }
      done(null, chunk);
    },
  });
  const body = Readable.toWeb(
    createReadStream(path, { start: offset }).pipe(counter),
  ) as ReadableStream;
  const put = await google(session, {
    method: "PUT",
    headers: {
      ...auth,
      "Content-Type": "video/*",
      "Content-Length": String(size - offset),
      ...(offset
        ? { "Content-Range": `bytes ${offset}-${size - 1}/${size}` }
        : {}),
    },
    body,
    // @ts-expect-error Node's fetch needs half duplex to stream a request body.
    duplex: "half",
    timeout: Math.max(30 * 60000, (size / (256 * 1024)) * 1000),
  });
  if (put.status === 200 || put.status === 201)
    return complete(row, token, auth, await readJson(put));
  if (put.status === 308)
    throw new GoogleError(
      503,
      "incomplete",
      "The upload paused partway. It will resume.",
    );
  const failure = await readJson(put).catch(() => null);
  const reason = errorReason(failure, put.status);
  throw new GoogleError(put.status, reason, friendly(reason));
}

function videoResource(row: UploadRow) {
  const tags = JSON.parse(row.tags) as string[];
  return {
    snippet: {
      title: row.title,
      description: row.description,
      ...(tags.length ? { tags } : {}),
      categoryId: row.category_id,
    },
    status: {
      privacyStatus: row.privacy,
      ...(row.publish_at
        ? { publishAt: new Date(row.publish_at).toISOString() }
        : {}),
      selfDeclaredMadeForKids: row.made_for_kids === 1,
    },
  };
}

async function complete(
  row: UploadRow,
  token: string,
  auth: Record<string, string>,
  body: unknown,
) {
  const video = videoSchema.parse(body);
  const notes: string[] = [];
  if (video.status?.privacyStatus && video.status.privacyStatus !== row.privacy)
    notes.push(
      `YouTube set this video to ${video.status.privacyStatus}. Unaudited API projects can only upload private videos; change it in YouTube Studio.`,
    );
  if (row.thumbnail_asset_id) {
    try {
      const asset = getAsset(row.workspace_id, row.thumbnail_asset_id);
      const bytes = await readFile(resolve(dataDir, "assets", asset.filename));
      const response = await google(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(video.id)}&uploadType=media`,
        {
          method: "POST",
          headers: { ...auth, "Content-Type": asset.mime },
          body: bytes,
        },
      );
      if (!response.ok) {
        const reason = errorReason(await readJson(response), response.status);
        notes.push(
          `The thumbnail wasn't set (${reason}). Custom thumbnails need a phone-verified channel.`,
        );
      }
    } catch {
      notes.push("The thumbnail wasn't set. Add it in YouTube Studio.");
    }
  }
  // Show what YouTube actually applied, which may differ from the request.
  const applied = z
    .enum(["private", "unlisted", "public"])
    .safeParse(video.status?.privacyStatus);
  run(
    "UPDATE youtube_uploads SET uploaded_bytes=bytes,privacy=? WHERE id=?",
    applied.success ? applied.data : row.privacy,
    row.id,
  );
  finish(row.id, token, {
    state: "done",
    videoId: video.id,
    note: notes.join(" ") || null,
  });
}

// The session URI is a bearer capability for the upload, so it is sealed.
function sealSession(id: string, uri: string) {
  return sealCredentials(`yt-session:${id}`, { accessToken: uri });
}
function openSession(id: string, value: string) {
  return openCredentials(`yt-session:${id}`, value).accessToken;
}

/** Runs beside the social publisher so long uploads never block it. */
export async function runYouTubeUploads(stopping: () => boolean) {
  while (!stopping()) {
    let worked = false;
    try {
      worked = await youtubeUploadTick();
    } catch {
      console.error(
        JSON.stringify({
          event: "youtube.upload_loop_failed",
          message: "The YouTube upload queue could not be processed.",
        }),
      );
    }
    if (!worked) await new Promise((r) => setTimeout(r, 3000));
  }
}

const draftSchema = z.object({
  titles: z.array(z.string().trim().min(1).max(100)).min(1).max(6),
  description: z.string().trim().max(4500),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
});

/**
 * Drafts a title, description and tags in the owner's own style, using
 * their linked channel's recent uploads (from Creator insights) as examples
 * and its best performers as the strongest signal. Drafts are suggestions:
 * nothing is sent until the owner queues the upload.
 */
export async function draftUploadMetadata(workspace: string, raw: unknown) {
  const input = z
    .object({
      topic: z.string().trim().min(3).max(300),
      notes: z.string().trim().max(2000).default(""),
    })
    .strict()
    .parse(raw);
  const examples = all<{
    title: string;
    description: string;
    tags: string;
    views: number | null;
  }>(
    `SELECT v.title, v.description, v.tags,
       (SELECT s.views FROM youtube_snapshots s WHERE s.workspace_id=v.workspace_id AND s.video_id=v.video_id ORDER BY s.fetched_at DESC LIMIT 1) AS views
     FROM youtube_videos v JOIN youtube_channels c ON c.workspace_id=v.workspace_id AND c.channel_id=v.channel_id
     WHERE v.workspace_id=? AND c.role='own' ORDER BY v.published_at DESC LIMIT 40`,
    workspace,
  )
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .slice(0, 8);
  const { writeText } = await import("./text-router");
  const prompt = `You write YouTube metadata for a creator, matching their own style.
Return only JSON: {"titles": [4 title options, 30-70 characters, no < or >], "description": "a description under 2,500 characters, no < or >", "tags": [up to 12 tags]}.
Use the creator's patterns from their best-performing videos below (title format, capitalisation, brackets, description layout, links section) but never copy their links, timestamps or claims. Do not invent facts the notes don't support. Leave a "0:00" chapter list out unless the notes include timestamps.

Video topic: ${input.topic}
Creator's notes: ${input.notes || "(none)"}

${
  examples.length
    ? examples
        .map(
          (e, i) =>
            `Example ${i + 1} (${e.views ?? "?"} views)\nTitle: ${e.title}\nTags: ${(JSON.parse(e.tags) as string[]).slice(0, 10).join(", ")}\nDescription:\n${e.description.slice(0, 700)}`,
        )
        .join("\n\n")
    : "No past videos are linked yet; write in a clear, friendly tutorial style."
}`;
  const { text, provider } = await writeText(prompt);
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  let draft: z.infer<typeof draftSchema>;
  try {
    draft = draftSchema.parse(JSON.parse(json));
  } catch {
    throw new AppError(
      502,
      "The writer returned a draft in an unexpected shape. Try again.",
    );
  }
  const clean = (s: string) => s.replace(/[<>]/g, "");
  return {
    provider,
    examples: examples.length,
    titles: draft.titles.map(clean),
    description: clean(draft.description),
    tags: draft.tags.map(clean),
  };
}
