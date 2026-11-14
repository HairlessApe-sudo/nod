# Event artwork

`event-placeholder.svg` is a lightweight neutral 1200×800 (3:2) missing/broken-image fallback used by event cards and details. It is not permanent branding.

Recommended delivery: 1200×800 WebP/AVIF/JPEG (PNG where transparency is needed). Keep essential information in editable event fields, not only inside images. Cards crop with object-fit cover; keep the subject in the center with safe margins.

For local artwork place files under `/events/` and set the existing event `featured_image_url` through a separately authorized content workflow. Code does not write hosted events. Public query-free HTTPS image URLs are also supported; credentials, query/fragment tokens, active schemes and private signed URLs are rejected. The browser loads remote images directly without a referrer; no privileged image proxy or headers are introduced.
