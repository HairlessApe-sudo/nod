// Local NOD imagery (never hotlinked). The manifest block is rewritten by scripts/fetch-nod-assets.mjs
// with source URL, retrieval date, SHA-256 and pixel size. Missing entries fall back to placeholders.
// Carlo owns final artwork: replace a file in public/images/nod/ and update its entry here.
export type NodAsset = { id: string; src: string; width: number; height: number; alt: string; sourceUrl: string; retrievedAt: string; sha256: string };
// BEGIN GENERATED MANIFEST
export const NOD_ASSET_MANIFEST: NodAsset[] = [
  {
    "id": "banner",
    "src": "/images/nod/nod-banner.jpg",
    "width": 1000,
    "height": 249,
    "alt": "A Nerds of Darts player aiming a foam blaster from behind a tree",
    "sourceUrl": "https://nerdsofdarts.nl/wp-content/uploads/2025/05/cropped-NODbanner-scaled-1.jpg",
    "retrievedAt": "2026-12-03T08:28:33.638Z",
    "sha256": "b09a257802171a1d19dc31ae379876781bd11b5ecc89c25e417bfaef4a61cc4a"
  },
  {
    "id": "event-photo",
    "src": "/images/nod/nod-event-photo.jpg",
    "width": 1024,
    "height": 683,
    "alt": "Players in action at a Nerds of Darts foam-dart event",
    "sourceUrl": "https://nerdsofdarts.nl/wp-content/uploads/2025/03/DSC05735-1024x683.jpg",
    "retrievedAt": "2026-12-03T08:28:35.386Z",
    "sha256": "4fcf0c938fdbdb3c1c98c27e6b39d303e73c584a0edfff3402749f4c74b32332"
  }
];
// END GENERATED MANIFEST
const assets = NOD_ASSET_MANIFEST.filter(a => /^\/images\/nod\/[a-z0-9-]+\.(jpe?g|png|webp)$/.test(a.src) && a.width > 0 && a.height > 0);
export const nodAsset = (id: string): NodAsset | null => assets.find(a => a.id === id) ?? null;
