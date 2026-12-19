const keys = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl+C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['Enter', '\r']];

export function TerminalKeys({ send }: { send: (data: string) => void }) {
  return (
    <div className="remote-keys">
      {keys.map(([label, text]) => <button type="button" className="btn" key={label} onClick={() => send(text)}>{label}</button>)}
    </div>
  );
}
