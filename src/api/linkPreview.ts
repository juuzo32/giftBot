export const EXTERNAL_MEDIA_PREFIX = 'ext:';

const PREVIEW_TIMEOUT_MS = 6500;
const MAX_HTML_BYTES = 262_144;
const MAX_PREVIEW_TITLE_LENGTH = 200;
const BOT_CHALLENGE_TITLE_PATTERNS: ReadonlyArray<RegExp> = [
  /^just a moment\b/i,
  /\battention required\b/i,
  /\baccess denied\b/i,
  /\b403 forbidden\b/i,
  /\b404 not found\b/i,
  /^page not found\b/i,
  /\brobot or human\b/i,
  /\bverify you are human\b/i,
  /\bddos-guard\b/i,
  /\bcloudflare\b/i,
];
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FALLBACK_BOT_USER_AGENT =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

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

function extractJsonLdProductNamesFromNode(
  node: unknown,
  productNames: string[],
): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      extractJsonLdProductNamesFromNode(item, productNames);
    }
    return;
  }
  if (typeof node !== 'object' || node === null) {
    return;
  }
  const obj = node as Record<string, unknown>;
  const rawType = obj['@type'];
  const types = Array.isArray(rawType) ? rawType : [rawType];
  const isProduct = types.some(
    (t) => typeof t === 'string' && t.toLowerCase() === 'product',
  );

  if (isProduct && typeof obj.name === 'string' && obj.name.trim().length > 0) {
    productNames.push(obj.name.trim());
  }
  if ('@graph' in obj) {
    extractJsonLdProductNamesFromNode(obj['@graph'], productNames);
  }
}

function normalizeHostToken(value: string): string {
  return value.toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9]/g, '');
}

function cleanPreviewTitle(raw: string, hostname: string): string | null {
  let cleaned = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) {
    return null;
  }
  if (BOT_CHALLENGE_TITLE_PATTERNS.some((pattern) => pattern.test(cleaned))) {
    return null;
  }

  const suffixMatch = /^(.*)(?:\s*[|–—]\s*|\s+-\s+)(.+)$/.exec(cleaned);
  if (suffixMatch !== null) {
    const prefix = suffixMatch[1].trim();
    const suffixToken = normalizeHostToken(suffixMatch[2]);
    const cleanHost = hostname.toLowerCase().replace(/^www\./, '');
    const hostToken = normalizeHostToken(cleanHost);
    const firstLabelToken = normalizeHostToken(cleanHost.split('.')[0] ?? '');

    const matchesHost =
      suffixToken.length >= 2 &&
      (suffixToken === hostToken ||
        (firstLabelToken.length >= 2 && suffixToken === firstLabelToken));

    if (matchesHost && prefix.length >= 2) {
      cleaned = prefix;
    }
  }

  if (cleaned.length > MAX_PREVIEW_TITLE_LENGTH) {
    return `${cleaned.slice(0, MAX_PREVIEW_TITLE_LENGTH - 1)}…`;
  }
  return cleaned;
}

function extractTitleCandidatesFromHtml(html: string): string[] {
  const ogTitles: string[] = [];
  const twitterTitles: string[] = [];
  const jsonLdProductNames: string[] = [];
  const docTitles: string[] = [];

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
    if (key === 'og:title') {
      ogTitles.push(content);
    } else if (key === 'twitter:title') {
      twitterTitles.push(content);
    }
  }

  const jsonLdRe =
    /<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  let jsonLdMatch: RegExpExecArray | null;
  while ((jsonLdMatch = jsonLdRe.exec(html)) !== null) {
    const rawJson = jsonLdMatch[1].trim();
    if (rawJson.length === 0) {
      continue;
    }
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      extractJsonLdProductNamesFromNode(parsed, jsonLdProductNames);
    } catch {
      // Ignore malformed JSON-LD blocks on third-party sites
    }
  }

  const titleRe = /<title\b[^>]*>([\s\S]*?)<\/title>/gi;
  let titleMatch: RegExpExecArray | null;
  while ((titleMatch = titleRe.exec(html)) !== null) {
    const text = titleMatch[1].trim();
    if (text.length > 0) {
      docTitles.push(text);
    }
  }

  return [
    ...ogTitles,
    ...twitterTitles,
    ...jsonLdProductNames,
    ...docTitles,
  ];
}

function extractTitleFromCandidates(
  candidates: ReadonlyArray<string>,
  hostname: string,
): string | null {
  for (const candidate of candidates) {
    const cleaned = cleanPreviewTitle(candidate, hostname);
    if (cleaned !== null) {
      return cleaned;
    }
  }
  return null;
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

/**
 * Fetches a public web page and extracts a clean page title from OpenGraph /
 * Twitter Card / JSON-LD Product / `<title>` metadata. Returns `null` when no
 * usable HTML title is found or when the remote fetch fails/times out.
 */
export async function extractLinkTitle(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const initialUrl = isPublicHttpUrl(rawUrl);
  if (initialUrl === null) {
    return null;
  }

  const doFetch = async (userAgent: string): Promise<Response> =>
    fetchFn(initialUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      headers: {
        'user-agent': userAgent,
        accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'ro-RO,ro;q=0.9,en-US;q=0.8,en;q=0.7,ru;q=0.6',
      },
    });

  let res: Response;
  try {
    res = await doFetch(BROWSER_USER_AGENT);
    if (res.status === 403 || res.status === 429) {
      await res.body?.cancel().catch(() => {});
      res = await doFetch(FALLBACK_BOT_USER_AGENT);
    }
  } catch (err) {
    console.warn(`[giftbot] Link title fetch failed for ${initialUrl.hostname}:`, err);
    return null;
  }

  if (!res.ok) {
    console.warn(
      `[giftbot] Link title fetch returned HTTP ${res.status} for ${initialUrl.hostname}`,
    );
    return null;
  }

  const finalRawUrl = res.url && res.url.length > 0 ? res.url : initialUrl.toString();
  const finalUrl = isPublicHttpUrl(finalRawUrl);
  if (finalUrl === null) {
    return null;
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
    return null;
  }

  let html: string;
  try {
    html = await readTextCapped(res, MAX_HTML_BYTES);
  } catch (err) {
    console.warn(`[giftbot] Link title body read failed for ${finalUrl.hostname}:`, err);
    return null;
  }

  const titleCandidates = extractTitleCandidatesFromHtml(html);
  return extractTitleFromCandidates(titleCandidates, finalUrl.hostname);
}
