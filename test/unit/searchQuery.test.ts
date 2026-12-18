import { describe, expect, it } from 'vitest';
import {
  isFiltered,
  parseLogSearch,
  parseSearchQuery,
  splitTerms,
} from '../../src/core/searchQuery';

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

describe('splitTerms', () => {
  it('splits at white space and keeps quoted words together', () => {
    expect(splitTerms('fix  the\tparser')).toEqual(['fix', 'the', 'parser']);
    expect(splitTerms('fix "the parser" now')).toEqual(['fix', 'the parser', 'now']);
    expect(splitTerms('a"b c"d')).toEqual(['ab cd']);
  });

  it('runs an unclosed quote to the end and drops empty terms', () => {
    expect(splitTerms('fix "the parser')).toEqual(['fix', 'the parser']);
    expect(splitTerms('"" a')).toEqual(['a']);
    expect(splitTerms('   ')).toEqual([]);
  });
});

describe('parseLogSearch', () => {
  const input = (text: string, extra: object = {}) => ({
    text,
    field: 'message' as const,
    regex: false,
    matchCase: false,
    ...extra,
  });

  it('returns nothing for no or an empty search', () => {
    expect(parseLogSearch(undefined)).toBeUndefined();
    expect(parseLogSearch(input('  '))).toBeUndefined();
    expect(parseLogSearch(input('author:'))).toBeUndefined();
    expect(parseLogSearch(input('""'))).toBeUndefined();
  });

  it('splits message words, all of which must occur', () => {
    expect(parseLogSearch(input('fix "two words" x'))?.terms).toEqual(['fix', 'two words', 'x']);
  });

  it('keeps the whole text with regex, author and committer', () => {
    expect(parseLogSearch(input('a "b" c', { regex: true }))?.terms).toEqual(['a "b" c']);
    expect(parseLogSearch(input('Ada  Lovelace', { field: 'author' }))?.terms).toEqual([
      'Ada  Lovelace',
    ]);
    expect(parseLogSearch(input('Bot', { field: 'committer', matchCase: true }))).toEqual({
      field: 'committer',
      terms: ['Bot'],
      regex: false,
      matchCase: true,
    });
  });

  it('switches the message field to author with the author: prefix', () => {
    expect(parseLogSearch(input('AUTHOR: Ada L'))).toMatchObject({
      field: 'author',
      terms: ['Ada L'],
    });
  });

  it('reports a hash prefix as revision only for a plain message search', () => {
    expect(parseLogSearch(input('ABCD12'))?.revision).toBe('abcd12');
    expect(parseLogSearch(input('abcd12', { regex: true }))?.revision).toBeUndefined();
    expect(parseLogSearch(input('abcd12', { field: 'author' }))?.revision).toBeUndefined();
    expect(parseLogSearch(input('abc def'))?.revision).toBeUndefined();
  });
});
