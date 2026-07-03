import "dotenv/config";
import express from "express";
import cors from "cors";
import { JobQueue } from "./queue.js";
import { runUiTest } from "./testRunner.js";
import { initializeDatabase, isDatabaseConfigured, loginUser } from "./db.js";
import { artifactRoot, saveUploadedApp, videoDir } from "./blobStorage.js";

const app = express();
const port = Number(process.env.PORT || 4000);

app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use("/api/artifacts", express.static(artifactRoot));
app.use("/api/artifacts/videos", express.static(videoDir));

const queue = new JobQueue({
  concurrency: 1,
  worker: runUiTest
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, databaseConfigured: isDatabaseConfigured(), queueSize: queue.list().length });
});

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body?.email || "").trim();
  const displayName = String(req.body?.displayName || "").trim();

  if (!email) {
    res.status(400).json({ error: "Email is required" });
    return;
  }

  if (!displayName) {
    res.status(400).json({ error: "Display name is required" });
    return;
  }

  try {
    const user = await loginUser({ email, displayName });
    res.json({ user });
  } catch (error) {
    res.status(503).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/jobs", (_req, res) => {
  res.json(queue.list());
});

app.get("/api/jobs/:id", (req, res) => {
  const job = queue.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json(job);
});

app.post("/api/jobs", (req, res) => {
  const validation = validateJob(req.body);
  if (validation.error) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const job = queue.add(validation.value);
  res.status(202).json(job);
});

app.post("/api/mobile-jobs", express.raw({ type: "multipart/form-data", limit: "500mb" }), async (req, res) => {
  try {
    const parsed = parseMultipartForm(req);
    const validation = validateMobileJob(parsed.fields, parsed.files.app);
    if (validation.error) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const appArtifact = await saveUploadedApp({
      clientId: validation.value.clientId,
      fileName: parsed.files.app.fileName,
      buffer: parsed.files.app.buffer
    });
    const job = queue.add({ ...validation.value, appArtifact });
    res.status(202).json(job);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (jobs) => {
    res.write(`data: ${JSON.stringify(jobs)}\n\n`);
  };

  const unsubscribe = queue.subscribe(send);
  req.on("close", unsubscribe);
});

initializeDatabase()
  .catch((error) => {
    console.warn("Database initialization skipped:", error instanceof Error ? error.message : String(error));
  })
  .finally(() => {
    app.listen(port, () => {
      console.log(`UI automation backend running on http://127.0.0.1:${port}`);
    });
  });

function validateJob(body) {
  const userId = String(body?.userId || "").trim();
  const clientId = String(body?.clientId || userId || "").trim();
  const title = String(body?.title || "").trim();
  const targetUrl = String(body?.targetUrl || "").trim();
  const prompt = String(body?.prompt || "").trim();

  if (!userId) return { error: "User ID is required" };
  if (!clientId) return { error: "Client ID is required" };
  if (!title) return { error: "Title is required" };
  if (!targetUrl) return { error: "Target URL is required" };
  if (!prompt) return { error: "Prompt is required" };

  try {
    const url = new URL(targetUrl);
    if (!["http:", "https:"].includes(url.protocol)) {
      return { error: "Target URL must start with http:// or https://" };
    }
  } catch {
    return { error: "Target URL is not valid" };
  }

  return { value: { userId, clientId, targetType: "web", title, targetUrl, prompt } };
}

function validateMobileJob(fields, appFile) {
  const userId = String(fields.userId || "").trim();
  const clientId = String(fields.clientId || userId || "").trim();
  const title = String(fields.title || "").trim();
  const targetPlatform = String(fields.targetPlatform || "").trim().toLowerCase();
  const prompt = String(fields.prompt || "").trim();

  if (!userId) return { error: "User ID is required" };
  if (!clientId) return { error: "Client ID is required" };
  if (!title) return { error: "Title is required" };
  if (!["ios", "android"].includes(targetPlatform)) return { error: "Target platform must be iOS or Android" };
  if (!prompt) return { error: "Prompt is required" };
  if (!appFile?.buffer?.length) return { error: "App upload is required" };

  const lowerName = appFile.fileName.toLowerCase();
  if (targetPlatform === "android" && !/\.(apk|aab)$/i.test(lowerName)) {
    return { error: "Android uploads must be .apk or .aab files" };
  }
  if (targetPlatform === "ios" && !/\.(ipa|app|zip)$/i.test(lowerName)) {
    return { error: "iOS uploads must be .ipa, .app, or .zip files" };
  }

  return {
    value: {
      userId,
      clientId,
      targetType: "mobile",
      targetPlatform,
      title,
      prompt
    }
  };
}

function parseMultipartForm(req) {
  const contentType = req.headers["content-type"] || "";
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) throw new Error("Missing multipart boundary");

  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const fields = {};
  const files = {};
  let cursor = 0;

  while (cursor < body.length) {
    const partStart = body.indexOf(boundary, cursor);
    if (partStart === -1) break;
    const nextStart = body.indexOf(boundary, partStart + boundary.length);
    if (nextStart === -1) break;

    let part = body.subarray(partStart + boundary.length, nextStart);
    if (part.subarray(0, 2).toString() === "\r\n") part = part.subarray(2);
    if (part.subarray(-2).toString() === "\r\n") part = part.subarray(0, -2);

    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd !== -1) {
      const rawHeaders = part.subarray(0, headerEnd).toString("utf8");
      const content = part.subarray(headerEnd + 4);
      const name = rawHeaders.match(/name="([^"]+)"/i)?.[1];
      const fileName = rawHeaders.match(/filename="([^"]*)"/i)?.[1];
      if (name && fileName) {
        files[name] = { fileName, buffer: content };
      } else if (name) {
        fields[name] = content.toString("utf8");
      }
    }

    cursor = nextStart;
  }

  return { fields, files };
}
