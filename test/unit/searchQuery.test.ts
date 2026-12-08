import { describe, expect, it } from 'vitest';
import { isFiltered, parseSearchQuery } from '../../src/core/searchQuery';

describe('parseSearchQuery', () => {
  it('returns no filter for an empty or blank text', () => {
    expect(parseSearchQuery('')).toEqual({});
    expect(parseSearchQuery('   ')).toEqual({});
    expect(isFiltered(parseSearchQuery(''))).toBe(false);
  });

  it('searches the message by default', () => {
    expect(parseSearchQuery('  fix parser ')).toEqual({ grep: 'fix parser' });
  });

  it('searches the author with the author: prefix, case-insensitive', () => {
    expect(parseSearchQuery('author: Ada Lovelace')).toEqual({ author: 'Ada Lovelace' });
    expect(parseSearchQuery('AUTHOR:ada')).toEqual({ author: 'ada' });
  });

  it('returns no filter for an author prefix without a name', () => {
    expect(parseSearchQuery('author:')).toEqual({});
    expect(parseSearchQuery('author:   ')).toEqual({});
  });

  it('additionally reports a hash prefix as revision, lower-cased', () => {
    expect(parseSearchQuery('ABCD12')).toEqual({ grep: 'ABCD12', revision: 'abcd12' });
    expect(parseSearchQuery('a'.repeat(40))).toEqual({
      grep: 'a'.repeat(40),
      revision: 'a'.repeat(40),
    });
  });

  it('does not treat shorter or longer hex text or non-hex text as a revision', () => {
    expect(parseSearchQuery('abc')).toEqual({ grep: 'abc' });
    expect(parseSearchQuery('a'.repeat(41))).toEqual({ grep: 'a'.repeat(41) });
    expect(parseSearchQuery('deadbeefx')).toEqual({ grep: 'deadbeefx' });
  });

  it('never sets grep and author together', () => {
    const spec = parseSearchQuery('author:ada');
    expect(spec.grep).toBeUndefined();
    expect(spec.author).toBe('ada');
  });

  it('reports a filter for any set term', () => {
    expect(isFiltered({ grep: 'x' })).toBe(true);
    expect(isFiltered({ author: 'x' })).toBe(true);
    expect(isFiltered({ revision: 'abcd' })).toBe(true);
  });
});
