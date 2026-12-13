import type { NewGiftMediaInput } from '../types.ts';

export const EXTERNAL_MEDIA_PREFIX = 'ext:';

const PREVIEW_TIMEOUT_MS = 3500;
const MAX_HTML_BYTES = 262_144;
const PREVIEW_USER_AGENT =
  'Mozilla/5.0 (compatible; GiftBot/1.0; +https://core.telegram.org/bots/webapps)';

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateOrReservedIpv4(hostname: string): boolean {
  const match = IPV4_RE.exec(hostname);
  if (match === null) {
    return false;
  }
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) {
    return true;
  }
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1' || lower === '0:0:0:0:0:0:0:0') {
    return true;
  }
  // Unique local addresses (fc00::/7) and link-local addresses (fe80::/10)
  if (/^(?:fc|fd|fe[89ab])/i.test(lower)) {
    return true;
  }
  // IPv4-mapped IPv6 addresses (::ffff:...)
  if (lower.startsWith('::ffff:')) {
    return true;
  }
  return false;
}

/**
 * Validates that a URL uses http: or https: and targets a public host
 * (blocks localhost, private IPv4/IPv6 ranges, link-local, .local, .internal).
 */
export function isPublicHttpUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (rawHost.length === 0) {
    return null;
  }

  const unbracketed =
    rawHost.startsWith('[') && rawHost.endsWith(']')
      ? rawHost.slice(1, -1)
      : rawHost;

  if (
    unbracketed === 'localhost' ||
    unbracketed.endsWith('.localhost') ||
    unbracketed.endsWith('.local') ||
    unbracketed.endsWith('.internal')
  ) {
    return null;
  }

  if (isPrivateOrReservedIpv4(unbracketed)) {
    return null;
  }

  if (unbracketed.includes(':') && isPrivateOrReservedIpv6(unbracketed)) {
    return null;
  }

  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number(dec);
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function parseTagAttributes(tagContent: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tagContent)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(key, decodeHtmlEntities(rawVal).trim());
  }
  return attrs;
}

function extractCandidateImageUrlsFromHtml(html: string): string[] {
  const ogImages: string[] = [];
  const twitterImages: string[] = [];
  const linkImages: string[] = [];

  const metaRe = /<meta\b([^>]*?)\/?>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(metaMatch[1]);
    const content = attrs.get('content');
    if (content === undefined || content.length === 0) {
      continue;
    }
    const prop = attrs.get('property')?.toLowerCase();
    const name = attrs.get('name')?.toLowerCase();
    const key = prop ?? name;
    if (key === 'og:image' || key === 'og:image:secure_url') {
      ogImages.push(content);
    } else if (key === 'twitter:image' || key === 'twitter:image:src') {
      twitterImages.push(content);
    }
  }

  const linkRe = /<link\b([^>]*?)\/?>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(linkMatch[1]);
    const rel = attrs.get('rel')?.toLowerCase();
    const href = attrs.get('href');
    if (rel === 'image_src' && href !== undefined && href.length > 0) {
      linkImages.push(href);
    }
  }

  return [...ogImages, ...twitterImages, ...linkImages];
}

async function readTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (res.body === null) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value !== undefined) {
        const remaining = maxBytes - totalBytes;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        totalBytes += slice.byteLength;
        text += decoder.decode(slice, { stream: true });
      }
    }
    text += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text;
}

export function buildExternalMediaInput(imageUrl: string): NewGiftMediaInput {
  return {
    fileId: `${EXTERNAL_MEDIA_PREFIX}${imageUrl}`,
    fileUniqueId: `${EXTERNAL_MEDIA_PREFIX}${imageUrl.slice(0, 240)}`,
    mediaType: 'photo',
    position: 0,
  };
}

/**
 * Fetches a public web page and extracts a preview image URL from OpenGraph /
 * Twitter Card / `link[rel=image_src]` metadata (or uses the URL directly if it
 * responds with `image/*`). Returns `null` when no preview image is found or
 * when the remote fetch fails/times out.
 */
export async function extractLinkPreviewImage(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const initialUrl = isPublicHttpUrl(rawUrl);
  if (initialUrl === null) {
    return null;
  }

  let res: Response;
  try {
    res = await fetchFn(initialUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      headers: {
        'user-agent': PREVIEW_USER_AGENT,
        accept: 'text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5',
      },
    });
  } catch (err) {
    console.warn(`[giftbot] Link preview fetch failed for ${initialUrl.hostname}:`, err);
    return null;
  }

  if (!res.ok) {
    console.warn(
      `[giftbot] Link preview fetch returned HTTP ${res.status} for ${initialUrl.hostname}`,
    );
    return null;
  }

  const finalRawUrl = res.url && res.url.length > 0 ? res.url : initialUrl.toString();
  const finalUrl = isPublicHttpUrl(finalRawUrl);
  if (finalUrl === null) {
    return null;
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.startsWith('image/')) {
    return finalUrl.toString();
  }

  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
    return null;
  }

  let html: string;
  try {
    html = await readTextCapped(res, MAX_HTML_BYTES);
  } catch (err) {
    console.warn(`[giftbot] Link preview body read failed for ${finalUrl.hostname}:`, err);
    return null;
  }

  const candidates = extractCandidateImageUrlsFromHtml(html);
  for (const candidate of candidates) {
    try {
      const resolved = new URL(candidate, finalUrl).toString();
      const validated = isPublicHttpUrl(resolved);
      if (validated !== null) {
        return validated.toString();
      }
    } catch {
      // Ignore malformed candidate URL and try next metadata tag
    }
  }

  return null;
}
