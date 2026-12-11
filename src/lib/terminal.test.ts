import { describe, expect, it } from 'vitest';
import { fenced, findPaths, fixMessage, resolvePath } from './terminal';

describe('files named in terminal output', () => {
  it('are found with their line and column, in the usual forms', () => {
    const line = 'src\\app.ts:12:5 - error TS2304; see C:\\code\\lib\\main.rs:10 and Program.cs(7,3), README.md';
    expect(findPaths(line).map(({ path, line, col }) => ({ path, line, col }))).toEqual([
      { path: 'src\\app.ts', line: 12, col: 5 },
      { path: 'C:\\code\\lib\\main.rs', line: 10, col: undefined },
      { path: 'Program.cs', line: 7, col: 3 },
      { path: 'README.md', line: undefined, col: undefined },
    ]);
  });

  it('leave out URLs and version numbers', () => {
    expect(findPaths('fetched https://example.com/a/b.js in 1.2.3')).toEqual([]);
  });

  it('resolve against the folder the shell is in', () => {
    expect(resolvePath('src\\app.ts', 'C:\\code\\web')).toBe('C:\\code\\web\\src\\app.ts');
    expect(resolvePath('../lib/x.py', 'C:\\code\\web\\')).toBe('C:\\code\\lib\\x.py');
    expect(resolvePath('~/notes.md', 'C:\\x', 'C:\\Users\\me')).toBe('C:\\Users\\me\\notes.md');
    expect(resolvePath('D:\\a\\.\\b.txt', 'C:\\x')).toBe('D:\\a\\b.txt');
  });
});

describe('a failed command, for an agent', () => {
  it('quotes the command and the end of its output in a fence its backticks cannot close', () => {
    const msg = fixMessage('npm test', 'FAIL src/x.test.ts\n```oops```', 1, 'C:\\code\\web');
    expect(msg).toBe('`npm test` failed in C:\\code\\web (exit code 1). Here\'s the end of what it printed:\n\n````console\nFAIL src/x.test.ts\n```oops```\n````\n\nFind out why and fix it.');
    expect(fenced('plain')).toBe('```console\nplain\n```');
  });
});
