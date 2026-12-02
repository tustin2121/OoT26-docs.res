#!/usr/bin/env node

import { mkdir, readdir, rename, unlink } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tweetUrl = process.argv[2];

if (!tweetUrl) {
  console.error("Usage: node scripts/dl-twitter.mjs <twitter/x.com tweet URL>");
  process.exit(1);
}

const match = tweetUrl.match(/(?:twitter\.com|x\.com)\/\w+\/status(?:es)?\/(\d+)/i);
if (!match) {
  console.error("Expected a Twitter/X tweet URL containing /status/<tweet-id>/");
  process.exit(1);
}

const tweetId = match[1];
const scriptDir = fileURLToPath(new URL(".", import.meta.url));
const outputDir = resolve(scriptDir, "..", "tw");

await mkdir(outputDir, { recursive: true });

function findYtDlp() {
  for (const command of ["yt-dlp", "yt-dlp.exe", "yt-dlp.cmd"]) {
    const result = spawnSync(command, ["--version"], { stdio: "ignore", shell: false });
    if (!result.error && result.status === 0) return { command, prefix: [] };
  }

  const pythonCommands = process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
  for (const command of pythonCommands) {
    const result = spawnSync(command, ["-m", "yt_dlp", "--version"], { stdio: "ignore", shell: false });
    if (!result.error && result.status === 0) return { command, prefix: ["-m", "yt_dlp"] };
  }
  return null;
}

const ytDlp = findYtDlp();
if (ytDlp) {
  const args = [
    ...ytDlp.prefix,
    "--no-warnings",
    "--write-thumbnail",
    "--convert-thumbnails", "jpg",
    "--format", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
    "--merge-output-format", "mp4",
    "--output", join(outputDir, `${tweetId}.%(ext)s`),
    tweetUrl,
  ];

  const result = spawnSync(ytDlp.command, args, { stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`yt-dlp exited with status ${result.status}`);

  const files = await readdir(outputDir);
  const downloaded = files.filter((file) => file.startsWith(`${tweetId}.`));
  if (downloaded.length === 0) throw new Error("yt-dlp did not create an output file.");
  console.log(`Downloaded resources:\n${downloaded.map((file) => join(outputDir, file)).join("\n")}`);
  process.exit(0);
}

const metadataUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&dnt=true`;
const metadataResponse = await fetch(metadataUrl, {
  headers: {
    accept: "application/json",
    "user-agent": "Mozilla/5.0 (compatible; OoT26-docs resource downloader)",
  },
});

if (!metadataResponse.ok) {
  throw new Error(`Could not retrieve tweet metadata (${metadataResponse.status} ${metadataResponse.statusText})`);
}

const metadata = await metadataResponse.json();

function findObjects(value, predicate, found = []) {
  if (!value || typeof value !== "object") return found;
  if (predicate(value)) found.push(value);
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) {
      for (const item of child) findObjects(item, predicate, found);
    } else {
      findObjects(child, predicate, found);
    }
  }
  return found;
}

const videoObjects = findObjects(metadata, (value) =>
  Array.isArray(value.video_info?.variants) ||
  Array.isArray(value.videoInfo?.variants)
);

let variants = [];
let posterUrl;
for (const video of videoObjects) {
  const info = video.video_info ?? video.videoInfo;
  for (const variant of info?.variants ?? []) variants.push(variant);
  posterUrl ??= video.media_url_https ?? video.media_url ?? video.poster ?? video.thumbnail_url;
}

if (!posterUrl) {
  posterUrl = findObjects(metadata, (value) =>
    typeof value.media_url_https === "string" &&
    (value.type === "video" || value.type === "photo")
  ).map((value) => value.media_url_https)[0];
}

const mp4Variants = variants
  .filter((variant) => typeof variant.url === "string")
  .map((variant) => ({
    url: variant.url,
    bitrate: Number(variant.bitrate ?? 0),
  }))
  .filter((variant) => variant.url.includes(".mp4") || variant.url.includes("video.twimg.com"))
  .sort((a, b) => b.bitrate - a.bitrate);

if (mp4Variants.length === 0) {
  throw new Error("No downloadable MP4 video was found in this tweet.");
}

if (!posterUrl) {
  throw new Error("No tweet thumbnail was found.");
}

function mediaStem(url) {
  const urlPath = new URL(url).pathname;
  const filename = basename(urlPath);
  const stem = filename.replace(extname(filename), "");
  return stem || tweetId;
}

function extensionFromUrl(url, fallback) {
  let ext = extname(new URL(url).pathname).toLowerCase();
  if (!/^\.[a-z0-9]+$/.test(ext)) ext = fallback;
  return ext;
}

const stem = mediaStem(posterUrl);
const posterExt = extensionFromUrl(posterUrl, ".jpg");
const videoPath = join(outputDir, `${stem}.mp4`);
const posterPath = join(outputDir, `${stem}${posterExt}`);

async function download(url, destination) {
  const response = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; OoT26-docs resource downloader)" },
  });
  if (!response.ok) {
    throw new Error(`Could not download ${url} (${response.status} ${response.statusText})`);
  }
  if (!response.body) throw new Error(`Download returned no data: ${url}`);

  const temporaryPath = `${destination}.part`;
  await unlink(temporaryPath).catch(() => {});
  const stream = createWriteStream(temporaryPath);

  await new Promise((resolveWrite, rejectWrite) => {
    stream.on("finish", resolveWrite);
    stream.on("error", rejectWrite);
    Readable.fromWeb(response.body).pipe(stream);
  });

  await rename(temporaryPath, destination);
}

await download(posterUrl, posterPath);
await download(mp4Variants[0].url, videoPath);

console.log(`Downloaded thumbnail: ${posterPath}`);
console.log(`Downloaded video: ${videoPath}`);
