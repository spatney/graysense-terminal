import { describe, expect, it } from 'vitest';
import { going, said, terminal, user } from './fixtures';
import { type Graysense, open } from './graysense';

// What a shell with shell integration prints around its prompt.
const mark = (what: string) => `\x1b]133;${what}\x07`;
const PROMPT = `${mark('A')}PS C:\\code\\shop> ${mark('B')}`;
const shell = { terminal_spawn: { id: 'bay-2', shellId: 'pwsh', shellName: 'PowerShell', cwd: 'C:\\code\\shop', pid: 1, windowsBuild: 26100 } };

const fix = (g: Graysense) => g.page.getByRole('button', { name: /^Fix with Copilot/ });
const press = async (g: Graysense, key: string, sends: string) => {
  await g.page.locator('.xterm-helper-textarea').press(key);
  await expect.poll(g.typed).toContain(sends);
};

describe('a command that fails', () => {
  it('can be handed to an agent from the header, until you run something else', async () => {
    const g = await open({ bays: [terminal(2)], app: { focused: 2 }, answers: shell });
    await g.print(`${PROMPT}npm run build\r\n`);
    await g.shifts();
    await g.print(`error TS2304: Cannot find name 'cart'.\r\n${mark('D;1')}${PROMPT}`);
    await fix(g).waitFor();
    expect(await g.shifts()).toEqual([]);
    // Not over what the command printed.
    const [button, screen] = [await fix(g).boundingBox(), await g.box('.term')];
    expect(button!.y + button!.height).toBeLessThanOrEqual(screen.y);
    await fix(g).click();
    await g.page.getByRole('menuitem', { name: 'New agent here' }).waitFor();
    await g.page.keyboard.press('Escape');
    await press(g, 'Enter', '\r');
    await expect.poll(() => fix(g).count()).toBe(0);
  });

  it("goes to the session whose terminal it's in", async () => {
    const g = await open({ bays: [going(1), { ...terminal(2), owner: 1 }], answers: shell });
    await g.page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await g.page.locator('.drawer-head').getByText('PowerShell').waitFor();
    await g.print(`${PROMPT}npm run build\r\nerror TS2304\r\n${mark('D;2')}${PROMPT}`);
    await fix(g).click();
    await expect.poll(() => g.page.locator('.composer textarea').inputValue()).toMatch(/^`npm run build` failed in C:\\code\\shop \(exit code 2\)[^]+error TS2304/);
  });

  it('gives way to a command run from the conversation', async () => {
    const g = await open({
      bays: [going(1), { ...terminal(2), owner: 1 }], answers: { ...shell, run_command: { bay: 2, own: true } },
      transcripts: { 1: [user('How do I start it?'), said('```powershell\nnpm run dev\n```')] },
    });
    await g.page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await g.page.locator('.drawer-head').getByText('PowerShell').waitFor();
    await g.print(`${PROMPT}npm run build\r\nerror TS2304\r\n${mark('D;2')}${PROMPT}`);
    await fix(g).waitFor();
    await g.page.getByRole('button', { name: 'Run in terminal' }).click();
    await expect.poll(() => fix(g).count()).toBe(0);
    await g.print(`npm run dev\r\nready\r\n`);
    await g.still();
    expect(await g.page.locator('.term-exited').count()).toBe(0);
  });
});

it("doesn't call a command failed that you stopped, and still does the next", async () => {
  const g = await open({ bays: [terminal(2)], app: { focused: 2 }, answers: shell });
  await g.print(`${PROMPT}npm run dev\r\nready\r\n`);
  await press(g, 'Control+c', '\x03');
  // A program that reads the keys itself ends as it likes: the shell takes it for a failure.
  await g.print(`${mark('D;130')}${PROMPT}`);
  await g.still();
  expect(await fix(g).count()).toBe(0);
  await g.print(`npm run build\r\nerror\r\n${mark('D;1')}${PROMPT}`);
  await fix(g).waitFor();
});
