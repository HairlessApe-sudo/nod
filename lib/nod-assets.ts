// Local NOD imagery (never hotlinked). The manifest block is rewritten by scripts/fetch-nod-assets.mjs
// with source URL, retrieval date, SHA-256 and pixel size. Missing entries fall back to placeholders.
// Carlo owns final artwork: replace a file in public/images/nod/ and update its entry here.
export type NodAsset = { id: string; src: string; width: number; height: number; alt: string; sourceUrl: string; retrievedAt: string; sha256: string };
// BEGIN GENERATED MANIFEST
export const NOD_ASSET_MANIFEST: NodAsset[] = [];
// END GENERATED MANIFEST
const assets = NOD_ASSET_MANIFEST.filter(a => /^\/images\/nod\/[a-z0-9-]+\.(jpe?g|png|webp)$/.test(a.src) && a.width > 0 && a.height > 0);
export const nodAsset = (id: string): NodAsset | null => assets.find(a => a.id === id) ?? null;
