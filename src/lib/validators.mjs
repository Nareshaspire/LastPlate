import { ValidationError } from './errors.mjs';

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

export function parsePagination(query = {}, { defaultLimit = 50, maxLimit = 100 } = {}) {
  const rawLimit = query.limit;
  const rawOffset = query.offset;

  let limit = defaultLimit;
  if (rawLimit !== undefined && rawLimit !== '') {
    const parsedLimit = Number(rawLimit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > maxLimit) {
      throw new ValidationError(`limit must be an integer between 1 and ${maxLimit}.`);
    }
    limit = parsedLimit;
  }

  let offset = 0;
  if (rawOffset !== undefined && rawOffset !== '') {
    const parsedOffset = Number(rawOffset);
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > 100_000) {
      throw new ValidationError('offset must be a non-negative integer.');
    }
    offset = parsedOffset;
  }

  return { limit, offset };
}
