import { execFile, type ExecFileOptions } from "child_process";
import crypto from "crypto";
import dns from "dns/promises";
import net from "net";
import path from "path";
import { promisify } from "util";

const rawExecFileAsync = promisify(execFile);

const SAFE_ID_TOKEN_RX = /^[a-zA-Z0-9_-]+$/;
const SAFE_MEDIA_EXT_RX = /^\.[a-zA-Z0-9]{1,8}$/;

export const ALLOWED_UPLOAD_MEDIA_EXTS = new Set([
  ".mp4",
  ".mov",
  ".m4v",
  ".webm",
  ".mkv",
  ".avi",
  ".ts",
  ".m4a",
  ".mp3",
  ".wav",
  ".aac",
  ".ogg",
  ".flac",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
]);

export const SAFE_FFMPEG_PROTOCOL_ARGS = ["-protocol_whitelist", "file"] as const;
export const SAFE_FFMPEG_PIPE_PROTOCOL_ARGS = ["-protocol_whitelist", "file,pipe"] as const;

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
 * Validates a media file extension (e.g. `.mp4`, `.mov`, `.m4a`) against a strict allowlist of
 * binary video/audio/image containers so untrusted uploads cannot trigger playlist/manifest demuxers
 * (such as `.m3u8`, `.mpd`, `.pls`, `.txt`) or inject path separators / traversal sequences.
 */
export function assertSafeMediaExt(raw: unknown, fallback = ".mp4"): string {
  const trimmed = String(raw ?? "").trim().toLowerCase();
  if (!trimmed) return fallback;
  const normalized = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
  if (!SAFE_MEDIA_EXT_RX.test(normalized) || !ALLOWED_UPLOAD_MEDIA_EXTS.has(normalized)) {
    throw new Error(`Невалидно или неподдържано файлово разширение: ${trimmed.slice(0, 24)}`);
  }
  return normalized;
}

/**
 * Validates leading bytes of an uploaded media file to reject plaintext playlists/manifests
 * (`#EXTM3U`, MPEG-DASH `<MPD`, `ffconcat`, `[playlist]`, HTML/XML, URL lists) before FFmpeg opens it.
 */
export function assertSafeMediaFileMagic(bytes: Uint8Array, label = "медиен файл"): void {
  if (!bytes || bytes.byteLength < 8) {
    throw new Error(`Празен или повреден ${label}.`);
  }
  const head = Buffer.from(bytes.subarray(0, Math.min(256, bytes.byteLength)))
    .toString("latin1")
    .replace(/^\uFEFF/, "")
    .trimStart();
  const headLower = head.toLowerCase();
  if (
    headLower.startsWith("#extm3u") ||
    headLower.startsWith("ffconcat") ||
    headLower.startsWith("<?xml") ||
    headLower.startsWith("<mpd") ||
    headLower.startsWith("<!doctype") ||
    headLower.startsWith("<html") ||
    headLower.startsWith("[playlist]") ||
    headLower.startsWith("http://") ||
    headLower.startsWith("https://") ||
    headLower.startsWith("file://")
  ) {
    throw new Error(`Отхвърлен текстов/манифест файл вместо валиден ${label}.`);
  }
}

/**
 * Redacts embedded credentials from a proxy URL (e.g. `http://user:pass@host:8080` -> `http://user:••••@host:8080`)
 * so `/api/bootstrap` never leaks proxy passwords to browser clients.
 */
export function redactProxyUrlCredentials(rawUrl: string | undefined): string {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      const userPart = parsed.username ? `${decodeURIComponent(parsed.username)}:` : "";
      const portPart = parsed.port ? `:${parsed.port}` : "";
      return `${parsed.protocol}//${userPart}••••••••@${parsed.hostname}${portPart}${parsed.pathname === "/" ? "" : parsed.pathname}`;
    }
    return trimmed;
  } catch {
    return trimmed.includes("@") ? "••••••••" : trimmed;
  }
}

/**
 * Constant-time string comparison for bearer/HMAC tokens.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf-8");
  const bBuf = Buffer.from(b, "utf-8");
  if (aBuf.length !== bBuf.length) {
    // Still perform a dummy comparison to avoid leaking length-timing in trivial cases
    crypto.timingSafeEqual(aBuf, aBuf);
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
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
    .replace(/'/g, "'\\\\\\''")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function isPrivateOrReservedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (
    !Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) || !Number.isInteger(d) ||
    a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255
  ) {
    return true;
  }
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local & cloud IMDS (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4) return true;
  return isPrivateOrReservedIpv4Octets(parts[0], parts[1], parts[2], parts[3]);
}

function expandIpv6ToHextets(ipLower: string): number[] | null {
  let working = ipLower;
  // Convert trailing embedded dotted-quad IPv4 (e.g. ::ffff:127.0.0.1 or 64:ff9b::10.0.0.1) into 2 hex groups
  const lastColon = working.lastIndexOf(":");
  if (lastColon >= 0 && working.slice(lastColon + 1).includes(".")) {
    const v4Str = working.slice(lastColon + 1);
    if (net.isIP(v4Str) !== 4) return null;
    const oct = v4Str.split(".").map((x) => Number(x));
    const hi = ((oct[0] << 8) | oct[1]).toString(16);
    const lo = ((oct[2] << 8) | oct[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = working.split("::");
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 1 && missing !== 0) return null;
  if (parts.length === 2 && missing < 1) return null;

  const fullStr = [...left, ...Array.from({ length: Math.max(0, missing) }, () => "0"), ...right];
  if (fullStr.length !== 8) return null;
  const out: number[] = [];
  for (const h of fullStr) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    out.push(parseInt(h, 16));
  }
  return out;
}

function isPrivateHextetPairIpv4(hi: number, lo: number): boolean {
  return isPrivateOrReservedIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const stripped = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const ver = net.isIP(stripped);
  if (ver === 4) return isPrivateOrReservedIpv4(stripped);
  if (ver === 6) {
    const h = expandIpv6ToHextets(stripped);
    if (!h) return true;
    const [h0, h1, h2, h3, h4, h5, h6, h7] = h;
    // Unspecified :: and loopback ::1
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      if (h6 === 0 && (h7 === 0 || h7 === 1)) return true;
      // IPv4-compatible IPv6 ::a.b.c.d
      return isPrivateHextetPairIpv4(h6, h7);
    }
    // IPv4-mapped IPv6 ::ffff:0:0/96 (including full expanded 0000:0000:...:ffff:...)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      return isPrivateHextetPairIpv4(h6, h7);
    }
    // IPv4-translated SIIT ::ffff:0:0:0/96
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
      return isPrivateHextetPairIpv4(h6, h7);
    }
    // NAT64 Well-Known Prefix 64:ff9b::/96
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return isPrivateHextetPairIpv4(h6, h7);
    }
    // NAT64 Local-Use Prefix 64:ff9b:1::/48
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) return true;
    // 6to4 2002::/16 (embeds IPv4 in h1..h2)
    if (h0 === 0x2002) {
      return isPrivateHextetPairIpv4(h1, h2);
    }
    // Teredo 2001:0000::/32 (tunneling; embedded client IPv4 is bitwise-inverted in h6..h7)
    if (h0 === 0x2001 && h1 === 0x0000) return true;
    // Documentation 2001:db8::/32
    if (h0 === 0x2001 && h1 === 0x0db8) return true;
    // ULA fc00::/7
    if ((h0 & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10 & deprecated site-local fec0::/10
    if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((h0 & 0xff00) === 0xff00) return true;
    // Discard prefix 100::/64
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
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
 * Validates an external HTTP(S) URL and resolves DNS (failing closed if resolution fails or yields
 * any private/loopback/metadata IP) to block SSRF via hostnames.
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
    } catch (err: any) {
      throw new Error(
        `DNS проверката за ${opts?.label || "URL"} (${hostBare}) се провали: ${err?.code || err?.message || "lookup failed"}`,
      );
    }
    if (!records || records.length === 0) {
      throw new Error(`DNS не върна валиден IP адрес за ${opts?.label || "URL"} (${hostBare}).`);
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

/**
 * Reads a Fetch API `Response` body with a strict upper byte cap so an untrusted or misbehaving
 * remote endpoint cannot exhaust Node.js memory.
 */
export async function readBoundedResponseBuffer(
  res: Response,
  maxBytes: number,
  label = "отговор",
): Promise<Buffer> {
  const declaredLen = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    try {
      await res.body?.cancel();
    } catch {}
    throw new Error(
      `Размерът на ${label} (${Math.round(declaredLen / (1024 * 1024))} MB) надвишава лимита от ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    );
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Размерът на ${label} надвишава лимита.`);
    }
    return Buffer.from(ab);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw new Error(
          `Размерът на ${label} надвишава лимита от ${Math.round(maxBytes / (1024 * 1024))} MB.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/**
 * Automatically hardens `ffmpeg` / `ffprobe` argument lists with `-nostdin` and per-input
 * `-protocol_whitelist file` (or `file,pipe` for `pipe:` inputs) so untrusted media files can
 * never trigger HTTP/TCP/concat/subfile SSRF or arbitrary local file reads via playlist demuxers.
 */
export function hardenMediaArgs(bin: string, args: readonly string[]): string[] {
  const base = path.basename(bin).toLowerCase();
  if (base === "ffmpeg") {
    if (!args.includes("-i")) return [...args];
    const readsStdin = args.some(
      (a, idx) => a === "-i" && idx + 1 < args.length && (args[idx + 1] === "pipe:0" || args[idx + 1] === "-"),
    );
    const out: string[] = [];
    if (!readsStdin && !args.includes("-nostdin")) {
      out.push("-nostdin");
    }
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "-i" && i + 1 < args.length) {
        const alreadySet =
          out.length >= 2 && out[out.length - 2] === "-protocol_whitelist";
        if (!alreadySet) {
          const inputTarget = args[i + 1];
          const isPipe = inputTarget.startsWith("pipe:") || inputTarget === "-";
          out.push("-protocol_whitelist", isPipe ? "file,pipe" : "file");
        }
      }
      out.push(args[i]);
    }
    return out;
  }
  if (base === "ffprobe") {
    if (
      args.includes("-version") ||
      args.includes("-help") ||
      args.includes("-protocol_whitelist")
    ) {
      return [...args];
    }
    return ["-protocol_whitelist", "file", ...args];
  }
  return [...args];
}

/**
 * Drop-in hardened replacement for `promisify(execFile)` on media binaries (`ffmpeg`, `ffprobe`,
 * `python3`, etc.) that automatically applies `-protocol_whitelist`, `-nostdin`, bounded `maxBuffer`,
 * and finite `timeout` defaults so hung subprocesses never leak worker slots.
 */
export async function execSafeMediaFile(
  bin: string,
  args: readonly string[],
  options?: ExecFileOptions,
): Promise<{ stdout: string; stderr: string }> {
  const base = path.basename(bin).toLowerCase();
  const safeArgs = hardenMediaArgs(bin, args);
  const defaultTimeout =
    base === "ffprobe" ? 60_000 : base === "ffmpeg" ? 300_000 : 180_000;
  const mergedOpts: ExecFileOptions = {
    maxBuffer: 16 * 1024 * 1024,
    timeout: defaultTimeout,
    ...options,
  };
  const res = await rawExecFileAsync(bin, safeArgs, mergedOpts);
  return {
    stdout: typeof res.stdout === "string" ? res.stdout : res.stdout.toString("utf-8"),
    stderr: typeof res.stderr === "string" ? res.stderr : res.stderr.toString("utf-8"),
  };
}
