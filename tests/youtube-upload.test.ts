import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "clipvero-ytup-"));
process.env.YOUTUBE_UPLOAD_DIR = join(process.env.DATA_DIR, "uploads");
process.env.APP_URL = "http://localhost:3000";
process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough-123";
process.env.YOUTUBE_CLIENT_ID = "client-id";
process.env.YOUTUBE_CLIENT_SECRET = "client-secret";
delete process.env.PILOT_OWNER_EMAIL;
mkdirSync(process.env.YOUTUBE_UPLOAD_DIR);
writeFileSync(
  join(process.env.YOUTUBE_UPLOAD_DIR, "dot-product.mp4"),
  "0123456789",
);
writeFileSync(join(process.env.YOUTUBE_UPLOAD_DIR, "notes.txt"), "x");

const { db, one, run } = await import("../src/server/db");
const yt = await import("../src/server/youtube-upload");

after(() => {
  db.close();
  rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
});
for (const w of ["w", "w2"]) {
  run(`INSERT INTO users VALUES ('u${w}','${w}@example.test','U','x',0)`);
  run(
    `INSERT INTO workspaces(id,owner_id,name,credits,created_at) VALUES ('${w}','u${w}','W',0,0)`,
  );
}
const me = (w: string) =>
  ({
    userId: `u${w}`,
    workspaceId: w,
    email: `${w}@example.test`,
    name: "U",
    workspaceName: "W",
    credits: 0,
    plan: "trial",
    subscriptionStatus: "none",
  }) as const;

type Call = { method: string; url: string; headers: Headers; body: string };
let calls: Call[] = [];
let handler: (c: Call) => Response | Promise<Response> = () =>
  new Response("{}", { status: 500 });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  let body = "";
  if (init.body instanceof URLSearchParams) body = init.body.toString();
  else if (typeof init.body === "string") body = init.body;
  else if (init.body instanceof ReadableStream)
    body = await new Response(init.body).text();
  else if (init.body) body = Buffer.from(init.body as Uint8Array).toString();
  const call = {
    method: init.method ?? "GET",
    url: String(input),
    headers: new Headers(init.headers),
    body,
  };
  calls.push(call);
  return handler(call);
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});
const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const SESSION =
  "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc";
const base = {
  title: "Dot Product in Luau (Roblox Scripting Guide)",
  description: "How the dot product works.",
  tags: ["roblox", "luau"],
  privacy: "public",
  madeForKids: false,
  consent: true,
} as const;

async function connect(w: string) {
  const { url } = yt.beginYouTubeConnection(me(w));
  const auth = new URL(url);
  handler = (c) =>
    c.url.startsWith("https://oauth2.googleapis.com/token")
      ? json({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
          scope:
            "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
        })
      : json({ items: [{ id: "UCsoyer", snippet: { title: "Soyer Nova" } }] });
  await yt.completeYouTubeConnection(
    me(w),
    auth.searchParams.get("state")!,
    "code",
  );
  return auth;
}

test("Google sign-in asks for offline upload access and stores tokens encrypted", async () => {
  const auth = await connect("w");
  assert.equal(auth.hostname, "accounts.google.com");
  assert.equal(auth.searchParams.get("access_type"), "offline");
  assert.match(auth.searchParams.get("scope")!, /youtube\.upload/);
  assert.equal(
    auth.searchParams.get("redirect_uri"),
    "http://localhost:3000/api/youtube/callback",
  );
  const row = one<{ credentials: string; title: string }>(
    "SELECT credentials,title FROM youtube_connections WHERE workspace_id='w' AND disconnected_at IS NULL",
  )!;
  assert.equal(row.title, "Soyer Nova");
  assert.ok(!row.credentials.includes("refresh-1"));
  // A reused state is refused.
  await assert.rejects(
    () =>
      yt.completeYouTubeConnection(
        me("w"),
        auth.searchParams.get("state")!,
        "code",
      ),
    /expired or was already used/,
  );
});

test("queueing validates the source, metadata and consent", () => {
  const status = yt.youtubeUploadStatus("w");
  assert.deepEqual(
    status.files.map((f) => f.name),
    ["dot-product.mp4"],
  );
  const file = { kind: "file", name: "dot-product.mp4" };
  assert.throws(() =>
    yt.queueYouTubeUpload("w", {
      ...base,
      source: { kind: "file", name: "../clipvero.db" },
    }),
  );
  assert.throws(() =>
    yt.queueYouTubeUpload("w", {
      ...base,
      source: { kind: "file", name: "notes.txt" },
    }),
  );
  assert.throws(() =>
    yt.queueYouTubeUpload("w", { ...base, source: file, consent: false }),
  );
  assert.throws(() =>
    yt.queueYouTubeUpload("w", { ...base, source: file, title: "a <b>" }),
  );
  assert.throws(
    () => yt.queueYouTubeUpload("w2", { ...base, source: file }),
    /Connect your YouTube/,
  );
  const scheduled = yt.queueYouTubeUpload("w", {
    ...base,
    source: file,
    publishAt: Date.now() + 86400000,
  });
  assert.equal(
    one<{ privacy: string }>(
      "SELECT privacy FROM youtube_uploads WHERE id=?",
      scheduled.id,
    )!.privacy,
    "private",
  );
  yt.cancelYouTubeUpload("w", scheduled.id);
});

test("an upload sends metadata, streams the bytes and records the video", async () => {
  const { id } = yt.queueYouTubeUpload("w", {
    ...base,
    source: { kind: "file", name: "dot-product.mp4" },
  });
  calls = [];
  handler = (c) =>
    c.method === "POST"
      ? new Response(null, { status: 200, headers: { Location: SESSION } })
      : json({ id: "vid123", status: { privacyStatus: "private" } });
  assert.equal(await yt.youtubeUploadTick(), true);
  const [init, put] = calls;
  assert.match(init.url, /uploadType=resumable/);
  assert.equal(init.headers.get("x-upload-content-length"), "10");
  assert.equal(init.headers.get("authorization"), "Bearer access-1");
  const meta = JSON.parse(init.body);
  assert.equal(meta.snippet.title, base.title);
  assert.equal(meta.status.privacyStatus, "public");
  assert.equal(meta.status.selfDeclaredMadeForKids, false);
  assert.equal(put.method, "PUT");
  assert.equal(put.body, "0123456789");
  const row = one<{
    state: string;
    video_id: string;
    note: string;
    session: string | null;
  }>("SELECT state,video_id,note,session FROM youtube_uploads WHERE id=?", id)!;
  assert.equal(row.state, "done");
  assert.equal(row.video_id, "vid123");
  assert.equal(row.session, null);
  // YouTube kept it private (an unaudited project); the owner is told.
  assert.match(row.note, /private/);
  assert.equal(
    yt.youtubeUploadStatus("w").uploads.find((u) => u.id === id)!.privacy,
    "private",
  );
});

test("an interrupted upload resumes from the byte YouTube confirmed", async () => {
  const { id } = yt.queueYouTubeUpload("w", {
    ...base,
    source: { kind: "file", name: "dot-product.mp4" },
  });
  handler = (c) =>
    c.method === "POST"
      ? new Response(null, { status: 200, headers: { Location: SESSION } })
      : new Response("busy", { status: 503 });
  await yt.youtubeUploadTick();
  let row = one<{ state: string; session: string | null }>(
    "SELECT state,session FROM youtube_uploads WHERE id=?",
    id,
  )!;
  assert.equal(row.state, "uploading");
  assert.ok(row.session && !row.session.includes("upload_id"));
  run("UPDATE youtube_uploads SET next_try=0 WHERE id=?", id);
  calls = [];
  handler = (c) =>
    c.headers.get("content-range") === "bytes */10"
      ? new Response(null, { status: 308, headers: { Range: "bytes=0-4" } })
      : json({ id: "vid456", status: { privacyStatus: "public" } });
  await yt.youtubeUploadTick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers.get("content-range"), "bytes 5-9/10");
  assert.equal(calls[1].body, "56789");
  row = one("SELECT state,session FROM youtube_uploads WHERE id=?", id)!;
  assert.equal(row.state, "done");
});

test("an expired session is never re-sent blindly", async () => {
  const { id } = yt.queueYouTubeUpload("w", {
    ...base,
    source: { kind: "file", name: "dot-product.mp4" },
  });
  handler = (c) =>
    c.method === "POST"
      ? new Response(null, { status: 200, headers: { Location: SESSION } })
      : new Response("busy", { status: 502 });
  await yt.youtubeUploadTick();
  run("UPDATE youtube_uploads SET next_try=0 WHERE id=?", id);
  handler = () => new Response("gone", { status: 404 });
  await yt.youtubeUploadTick();
  assert.equal(
    one<{ state: string }>("SELECT state FROM youtube_uploads WHERE id=?", id)!
      .state,
    "uncertain",
  );
  assert.throws(() => yt.retryYouTubeUpload("w", id, false), /YouTube Studio/);
  assert.throws(() => yt.retryYouTubeUpload("w2", id, true));
  yt.retryYouTubeUpload("w", id, true);
  assert.equal(
    one<{ state: string; session: string | null }>(
      "SELECT state,session FROM youtube_uploads WHERE id=?",
      id,
    )!.state,
    "queued",
  );
  yt.cancelYouTubeUpload("w", id);
});

test("a refused start fails cleanly, and revoked access disconnects", async () => {
  const quota = yt.queueYouTubeUpload("w", {
    ...base,
    source: { kind: "file", name: "dot-product.mp4" },
  });
  handler = () =>
    json({ error: { errors: [{ reason: "quotaExceeded" }] } }, 403);
  await yt.youtubeUploadTick();
  const q = one<{ state: string; error: string }>(
    "SELECT state,error FROM youtube_uploads WHERE id=?",
    quota.id,
  )!;
  assert.equal(q.state, "failed");
  assert.match(q.error, /quota/);
  yt.cancelYouTubeUpload("w", quota.id);

  const revoked = yt.queueYouTubeUpload("w", {
    ...base,
    source: { kind: "file", name: "dot-product.mp4" },
  });
  run("UPDATE youtube_connections SET expires_at=0 WHERE workspace_id='w'");
  handler = () => json({ error: "invalid_grant" }, 400);
  await yt.youtubeUploadTick();
  assert.equal(
    one<{ state: string }>(
      "SELECT state FROM youtube_uploads WHERE id=?",
      revoked.id,
    )!.state,
    "failed",
  );
  assert.equal(yt.youtubeUploadStatus("w").connection, null);
  assert.equal(yt.youtubeUploadStatus("w2").uploads.length, 0);
});
