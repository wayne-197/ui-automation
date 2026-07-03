import { createHmac, createHash } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

export const artifactRoot = path.resolve("artifacts");
export const videoDir = path.resolve("artifacts", "videos");
export const clientArtifactRoot = path.join(artifactRoot, "clients");

export async function ensureClientWorkspace(clientId) {
  const clientFolderName = sanitizePathSegment(clientId || "default-client");
  const clientRoot = path.join(clientArtifactRoot, clientFolderName);
  const appsDir = path.join(clientRoot, "apps");
  const contextDir = path.join(clientRoot, "context");
  const videosDir = path.join(clientRoot, "videos");
  const reportsDir = path.join(clientRoot, "reports");
  await mkdir(appsDir, { recursive: true });
  await mkdir(contextDir, { recursive: true });
  await mkdir(videosDir, { recursive: true });
  await mkdir(reportsDir, { recursive: true });

  return {
    clientFolderName,
    clientRoot,
    appsDir,
    contextDir,
    videosDir,
    reportsDir
  };
}

export async function saveUploadedApp({ clientId, fileName, buffer }) {
  const workspace = await ensureClientWorkspace(clientId);
  const safeFileName = sanitizeUploadFileName(fileName);
  const targetPath = path.join(workspace.appsDir, safeFileName);
  await import("node:fs/promises").then(({ writeFile }) => writeFile(targetPath, buffer));

  return {
    provider: "local",
    key: `${workspace.clientFolderName}/apps/${safeFileName}`,
    url: `/api/artifacts/clients/${encodeURIComponent(workspace.clientFolderName)}/apps/${encodeURIComponent(safeFileName)}`,
    contentType: getAppContentType(safeFileName),
    localPath: targetPath,
    localContextFolder: workspace.contextDir,
    localArtifactFolder: workspace.clientRoot
  };
}

export function isS3Configured() {
  return Boolean(
    process.env.S3_BUCKET &&
    process.env.S3_REGION &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY
  );
}

export async function saveVideoBlob({ sourcePath, fileName, clientId }) {
  await mkdir(videoDir, { recursive: true });
  const workspace = await ensureClientWorkspace(clientId);

  if (isS3Configured()) {
    const key = `${trimSlashes(process.env.S3_PREFIX || "ui-runs/videos")}/${workspace.clientFolderName}/${fileName}`;
    const url = await uploadToS3({ sourcePath, key, contentType: "video/webm" });
    return {
      provider: "s3",
      key,
      url,
      contentType: "video/webm",
      localContextFolder: workspace.contextDir
    };
  }

  const targetPath = path.join(workspace.videosDir, fileName);
  await copyFile(sourcePath, targetPath);
  return {
    provider: "local",
    key: `${workspace.clientFolderName}/videos/${fileName}`,
    url: `/api/artifacts/clients/${encodeURIComponent(workspace.clientFolderName)}/videos/${encodeURIComponent(fileName)}`,
    contentType: "video/webm",
    localPath: targetPath,
    localContextFolder: workspace.contextDir,
    localArtifactFolder: workspace.clientRoot
  };
}

async function uploadToS3({ sourcePath, key, contentType }) {
  const { readFile } = await import("node:fs/promises");
  const body = await readFile(sourcePath);
  const region = process.env.S3_REGION;
  const bucket = process.env.S3_BUCKET;
  const endpoint = process.env.S3_ENDPOINT || `https://${bucket}.s3.${region}.amazonaws.com`;
  const baseUrl = endpoint.replace(/\/+$/g, "");
  const objectUrl = `${baseUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const now = new Date();
  const amzDate = toAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = hashHex(body);
  const host = new URL(objectUrl).host;
  const headers = {
    host,
    "content-type": contentType,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((name) => `${name}:${headers[name]}\n`)
    .join("");
  const canonicalRequest = [
    "PUT",
    `/${key.split("/").map(encodeURIComponent).join("/")}`,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join("\n");
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    hashHex(canonicalRequest)
  ].join("\n");
  const signingKey = getSignatureKey(process.env.S3_SECRET_ACCESS_KEY, dateStamp, region, "s3");
  const signature = hmacHex(signingKey, stringToSign);
  const authorization = `AWS4-HMAC-SHA256 Credential=${process.env.S3_ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const response = await fetch(objectUrl, {
    method: "PUT",
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization
    },
    body
  });

  if (!response.ok) {
    throw new Error(`S3 upload failed with ${response.status}: ${await response.text()}`);
  }

  return process.env.S3_PUBLIC_BASE_URL
    ? `${process.env.S3_PUBLIC_BASE_URL.replace(/\/+$/g, "")}/${key}`
    : objectUrl;
}

function trimSlashes(value) {
  return String(value).replace(/^\/+|\/+$/g, "");
}

export function sanitizePathSegment(value) {
  return String(value || "default-client")
    .trim()
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .toLowerCase() || "default-client";
}

function sanitizeUploadFileName(value) {
  const original = String(value || "mobile-app.bin").trim();
  const extension = path.extname(original).toLowerCase();
  const base = path.basename(original, extension)
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .toLowerCase() || "mobile-app";
  const allowedExtension = [".apk", ".aab", ".ipa", ".app", ".zip"].includes(extension) ? extension : ".bin";
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${base}-${timestamp}${allowedExtension}`;
}

function getAppContentType(fileName) {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === ".apk" || extension === ".aab") return "application/vnd.android.package-archive";
  if (extension === ".ipa" || extension === ".app" || extension === ".zip") return "application/zip";
  return "application/octet-stream";
}

function toAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function hashHex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key, value) {
  return createHmac("sha256", key).update(value).digest();
}

function hmacHex(key, value) {
  return createHmac("sha256", key).update(value).digest("hex");
}

function getSignatureKey(secret, dateStamp, regionName, serviceName) {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, regionName);
  const kService = hmac(kRegion, serviceName);
  return hmac(kService, "aws4_request");
}
