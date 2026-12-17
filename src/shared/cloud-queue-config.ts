/**
 * Public E2EE Configuration for Zero-Token 24/7 iPhone Cloud Rendering (ECDH P-256 + AES-256-GCM)
 * Only the public P-256 key is stored here; the matching private key lives exclusively in
 * GitHub Actions Repository Secrets (CLOUD_QUEUE_PRIVATE_KEY_JWK).
 */
export const CLOUD_QUEUE_PUBLIC_KEY_B64 = "BH1vDTfMqPrrSMw9ZmO49r1q02QR9BRWIuEOHI8XYFrBoT2wq3B9un7DsNnrxHKMaJg03H51JN2SbUoDvyDGofA=";
export const CLOUD_QUEUE_NTFY_TOPIC = "isauto_60fps_q_11004864d8574fceafc64737";
export const CLOUD_QUEUE_TEXTDB_KEY = "isauto-60fps-e2ee-q-11004864d8574fceafc64737";
export const CLOUD_QUEUE_MEDIA_TOPIC_PREFIX = "isauto_m60_11004864d8_";
export const CLOUD_QUEUE_CHUNK_PLAIN_BYTES = 1_750_000; // 1.75 MB plaintext -> ntfy.sh fallback limit
export const CLOUD_QUEUE_RELAY_CHUNK_PLAIN_BYTES = 16 * 1024 * 1024; // 16 MB plaintext -> AES-256-GCM encrypted chunks for Zero-Token 500 MB E2EE relays
