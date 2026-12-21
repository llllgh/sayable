import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('reading navigation', () => {
  it('launches the bookshelf and omits former destinations', () => {
    const html = readFileSync('index.html', 'utf8');
    const main = readFileSync('js/main.js', 'utf8');
    expect(html).toContain('精读书架');
    expect(html).not.toContain('global-capture');
    expect(html).not.toContain('表达库');
    expect(main).not.toContain('onboardingSheet');
    expect(main).toContain('return bookshelf(');
  });
});
