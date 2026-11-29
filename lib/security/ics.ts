/**
 * Escape text values per RFC 5545 section 3.3.11 (TEXT) and strip carriage returns
 * so user-supplied fields cannot inject additional iCalendar properties.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

export function sanitizeDownloadFilename(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}
