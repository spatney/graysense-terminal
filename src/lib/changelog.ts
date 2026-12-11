/** A version's notes from CHANGELOG.md (its section, without the heading); the latest without `version`. */
export function notesIn(changelog: string, version?: string | null): { version: string; notes: string } | null {
  const sections = changelog.split(/^## /m).slice(1);
  for (const s of sections) {
    const head = s.slice(0, s.indexOf('\n'));
    const v = head.split(/\s+/)[0];
    if (!version || v === version) return { version: v, notes: s.slice(head.length).trim() };
  }
  return null;
}

/** CHANGELOG.md as built into this version (loaded when first asked for). */
export async function changelog(): Promise<string> {
  return (await import('../../CHANGELOG.md?raw')).default;
}
