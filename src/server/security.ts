import dns from "dns/promises";
import net from "net";
import path from "path";

const SAFE_ID_TOKEN_RX = /^[a-zA-Z0-9_-]+$/;
const SAFE_MEDIA_EXT_RX = /^\.[a-zA-Z0-9]{1,8}$/;

/**
 * Validates that an externally supplied identifier (`jobId`, `slot`, etc.) contains ONLY
 * safe path-segment & FFmpeg-safe characters (`[a-zA-Z0-9_-]`), rejecting traversal (`..`, `/`, `\`),
 * null bytes, quotes, colons, and filtergraph metacharacters.
 */
export function assertSafeIdToken(raw: unknown, label = "id", maxLen = 120): string {
  const val = String(raw ?? "").trim();
  if (!val || val.length > maxLen || !SAFE_ID_TOKEN_RX.test(val)) {
    throw new Error(`Невалиден идентификатор (${label}).`);
  }
  return val;
}

/**
 * Sanitizes an arbitrary string into a safe path-segment token for derived filenames.
 */
export function sanitizeIdToken(raw: unknown, fallback = "item", maxLen = 64): string {
  const cleaned = String(raw ?? "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLen);
  return cleaned || fallback;
}

/**
 * Validates a media file extension (e.g. `.mp4`, `.mov`, `.m4a`) so untrusted metadata
 * cannot inject path separators or traversal sequences.
 */
export function assertSafeMediaExt(raw: unknown, fallback = ".mp4"): string {
  const trimmed = String(raw ?? "").trim().toLowerCase();
  if (!trimmed) return fallback;
  const normalized = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
  if (!SAFE_MEDIA_EXT_RX.test(normalized)) {
    throw new Error(`Невалидно файлово разширение: ${trimmed.slice(0, 24)}`);
  }
  return normalized;
}

/**
 * Returns true if `candidatePath` resolves strictly inside `baseDir` (or equals `baseDir` when `allowEqual` is true).
 */
export function isPathInsideDir(
  baseDir: string,
  candidatePath: string,
  opts?: { allowEqual?: boolean },
): boolean {
  if (!candidatePath || candidatePath.includes("\0")) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel) return Boolean(opts?.allowEqual);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolves `segments` under `baseDir` and throws if the resulting path escapes `baseDir`.
 */
export function resolvePathInsideDir(baseDir: string, ...segments: string[]): string {
  for (const seg of segments) {
    if (typeof seg !== "string" || seg.includes("\0")) {
      throw new Error("Невалиден файлов път.");
    }
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Достъпът извън разрешената директория е отказан.");
  }
  return resolvedTarget;
}

/**
 * Escapes a filesystem path for use inside single-quoted FFmpeg filtergraph option values.
 */
export function escapeFfmpegFilterPathValue(filePath: string): string {
  if (filePath.includes("\0") || /[\r\n]/.test(filePath)) {
    throw new Error("Невалиден път за FFmpeg филтър.");
  }
  return filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\\\'")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local & cloud IMDS (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function extractMappedIpv4FromIpv6(ipLower: string): string | null {
  // Dotted form: ::ffff:127.0.0.1
  const dotted = ipLower.match(/^(?:0:){0,5}:?ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted?.[1]) return dotted[1];

  // Canonical hex form produced by WHATWG URL parser: ::ffff:7f00:1 or 0:0:0:0:0:ffff:7f00:1
  const hexPair = ipLower.match(/^(?:(?:0{1,4}:){0,5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexPair) {
    const hi = parseInt(hexPair[1], 16);
    const lo = parseInt(hexPair[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const stripped = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const ver = net.isIP(stripped);
  if (ver === 4) return isPrivateOrReservedIpv4(stripped);
  if (ver === 6) {
    if (stripped === "::" || stripped === "::1" || /^0+(?::0+){7}$/.test(stripped)) return true;
    if (/^0+(?::0+){6}:0*1$/.test(stripped)) return true;
    const mappedV4 = extractMappedIpv4FromIpv6(stripped);
    if (mappedV4) return isPrivateOrReservedIpv4(mappedV4);
    if (/^f[cd][0-9a-f]{2}:/.test(stripped)) return true; // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]:/.test(stripped)) return true; // fe80::/10 link-local
    if (/^ff[0-9a-f]{2}:/.test(stripped)) return true; // ff00::/8 multicast
    if (/^100::/.test(stripped)) return true; // discard prefix
    return false;
  }
  return true;
}

const BLOCKED_HOSTNAME_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".localdomain"];
const BLOCKED_EXACT_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

/**
 * Synchronously validates an external HTTP(S) URL against SSRF to loopback, private networks,
 * link-local / cloud metadata endpoints, and non-HTTP protocols.
 */
export function assertSafeExternalHttpUrl(
  rawUrl: string,
  opts?: { label?: string; allowCredentials?: boolean },
): URL {
  const label = opts?.label || "URL";
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Невалиден ${label}.`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Непозволен протокол за ${label}: ${parsed.protocol}`);
  }
  if (!opts?.allowCredentials && (parsed.username || parsed.password)) {
    throw new Error(`Непозволени данни за вход в ${label}.`);
  }

  const hostBare = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!hostBare) {
    throw new Error(`Липсва хост в ${label}.`);
  }
  if (
    BLOCKED_EXACT_HOSTNAMES.has(hostBare) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((s) => hostBare.endsWith(s))
  ) {
    throw new Error(`Забранен вътрешен адрес за ${label}: ${hostBare}`);
  }
  if (net.isIP(hostBare) !== 0 && isPrivateOrReservedIp(hostBare)) {
    throw new Error(`Забранен частен/локален IP адрес за ${label}: ${hostBare}`);
  }

  return parsed;
}

/**
 * Validates an external HTTP(S) URL and resolves DNS to block SSRF via hostnames
 * that resolve to loopback, RFC 1918 private networks, or cloud metadata IPs.
 */
export async function assertSafeExternalHttpUrlWithDns(
  rawUrl: string,
  opts?: { label?: string; allowCredentials?: boolean },
): Promise<URL> {
  const parsed = assertSafeExternalHttpUrl(rawUrl, opts);
  const hostBare = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();

  if (net.isIP(hostBare) === 0) {
    let records: Array<{ address: string }> = [];
    try {
      records = await dns.lookup(hostBare, { all: true, verbatim: true });
    } catch {
      // Allow downstream fetch to report normal network/DNS error if offline or unresolvable
      return parsed;
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(
          `Забранен вътрешен IP адрес (${rec.address}) за ${opts?.label || "URL"} (${hostBare}).`,
        );
      }
    }
  }

  return parsed;
}
