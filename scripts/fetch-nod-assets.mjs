#!/usr/bin/env node
// Downloads the owner-authorised NOD images from the existing public WordPress site into
// public/images/nod/ and records provenance in lib/nod-assets.json. Run on a normal network:
//   npm run assets:fetch
// Only the listed nerdsofdarts.nl URLs are fetched. No WordPress admin or unpublished media.
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SOURCES = [
  { id: "banner", file: "nod-banner.jpg", url: "https://nerdsofdarts.nl/wp-content/uploads/2025/05/cropped-NODbanner-scaled-1.jpg", alt: "A Nerds of Darts player aiming a foam blaster from behind a tree" },
  { id: "event-photo", file: "nod-event-photo.jpg", url: "https://nerdsofdarts.nl/wp-content/uploads/2025/03/DSC05735.jpg", fallback: "https://nerdsofdarts.nl/wp-content/uploads/2025/03/DSC05735-1024x683.jpg", alt: "Players in action at a Nerds of Darts foam-dart event" },
];

function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("not a JPEG");
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  throw new Error("no JPEG size marker");
}

async function download(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.hostname !== "nerdsofdarts.nl" || !u.pathname.startsWith("/wp-content/uploads/")) throw new Error(`refusing ${url}`);
  const r = await fetch(u, { redirect: "error" });
  if (!r.ok || !/^image\/jpe?g/.test(r.headers.get("content-type") ?? "")) throw new Error(`${url}: HTTP ${r.status} ${r.headers.get("content-type")}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error(`${url}: too large`);
  return buf;
}

const out = [];
for (const s of SOURCES) {
  let buf, used = s.url;
  try { buf = await download(s.url); } catch (e) { if (!s.fallback) throw e; console.warn(`${e.message}; trying ${s.fallback}`); buf = await download(s.fallback); used = s.fallback; }
  const { width, height } = jpegSize(buf);
  fs.writeFileSync(path.join(root, "public/images/nod", s.file), buf);
  out.push({ id: s.id, src: `/images/nod/${s.file}`, width, height, alt: s.alt, sourceUrl: used, retrievedAt: new Date().toISOString(), sha256: crypto.createHash("sha256").update(buf).digest("hex") });
  console.log(`${s.file}: ${width}x${height}, ${buf.length} bytes`);
}
const file = path.join(root, "lib/nod-assets.ts");
const src = fs.readFileSync(file, "utf8");
const block = `// BEGIN GENERATED MANIFEST\nexport const NOD_ASSET_MANIFEST: NodAsset[] = ${JSON.stringify(out, null, 2)};\n// END GENERATED MANIFEST`;
fs.writeFileSync(file, src.replace(/\/\/ BEGIN GENERATED MANIFEST[\s\S]*\/\/ END GENERATED MANIFEST/, block));
console.log("Updated lib/nod-assets.ts — review the images, then commit public/images/nod and the manifest.");
