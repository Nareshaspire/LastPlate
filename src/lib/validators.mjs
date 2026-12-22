export const CLIENT_ID_PATTERN = /^[a-zA-Z0-9_-]{12,128}$/;

export function isValidClientId(value) {
  return typeof value === 'string' && CLIENT_ID_PATTERN.test(value.trim());
}

export function slugify(value, maxLength = 48) {
  return String(value || 'shop')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength) || 'shop';
}
