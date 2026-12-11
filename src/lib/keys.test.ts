import { describe, expect, it } from 'vitest';
import { keyName } from './keys';

const press = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>>, key = code) => ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, key, code, ...mods });

describe('the summon key', () => {
  it('is written the way Windows hotkeys are, and needs a modifier', () => {
    expect(keyName(press('Space', { ctrlKey: true, altKey: true }, ' '))).toBe('Ctrl+Alt+Space');
    expect(keyName(press('KeyK', { ctrlKey: true, shiftKey: true }, 'K'))).toBe('Ctrl+Shift+K');
    expect(keyName(press('F12', { altKey: true }))).toBe('Alt+F12');
    expect(keyName(press('KeyK', {}, 'k'))).toBeNull();
    // A modifier on its own isn't a key yet.
    expect(keyName(press('ControlLeft', { ctrlKey: true }, 'Control'))).toBeNull();
  });
});
