import { describe, expect, it } from 'vitest';
import { isValidAbn, normalizeAbn } from '@/lib/abn';

describe('ABN validation', () => {
  it('accepts valid ABNs with or without formatting', () => {
    expect(isValidAbn('51824753556')).toBe(true);
    expect(isValidAbn('51 824 753 556')).toBe(true);
    expect(normalizeAbn('51 824 753 556')).toBe('51824753556');
  });

  it('rejects invalid ABNs', () => {
    expect(isValidAbn('51824753555')).toBe(false);
    expect(isValidAbn('12345678901')).toBe(false);
    expect(isValidAbn('51 824 753')).toBe(false);
  });
});
