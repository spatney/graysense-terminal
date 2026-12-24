import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { build } from 'vite';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Where the built pages are. */
    site: string;
  }
}

/** Build the page as it ships, and Remote's screen for a phone on a page of its own (it's behind a sign-in). */
export default async function setup({ provide }: TestProject) {
  const site = mkdtempSync(join(tmpdir(), 'graysense-site-'));
  const { NODE_ENV } = process.env;
  process.env.NODE_ENV = 'production';
  try {
    await build({ logLevel: 'warn', build: { outDir: site, emptyOutDir: true } });
    await build({ logLevel: 'warn', mode: 'remote', base: '/phone/', build: { outDir: join(site, 'phone'), emptyOutDir: true, rolldownOptions: { input: 'tests/browser/phone.html' } } });
  } finally {
    process.env.NODE_ENV = NODE_ENV;
  }
  provide('site', site);
  return () => rmSync(site, { recursive: true, force: true });
}
