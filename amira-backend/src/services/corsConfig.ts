const DEFAULT_ALLOWED_ORIGINS = [
  'https://amira-22213.web.app',
  'https://amira-22213.firebaseapp.com',
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://localhost:10000',
  'http://127.0.0.1:10000',
  'http://localhost:8081',
  'http://localhost:19006',
];

/**
 * Parses ALLOWED_ORIGINS safely (trimming comma-separated values) and defaults
 * to Firebase Hosting + local dev origins when unset.
 */
export function getAllowedOrigins(): string | string[] {
  const raw = process.env.ALLOWED_ORIGINS?.trim();
  if (!raw) return DEFAULT_ALLOWED_ORIGINS;
  if (raw === '*') return '*';

  const parsed = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}
