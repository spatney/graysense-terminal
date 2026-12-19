export function Icon({ name, className = '', style }: { name: string; className?: string; style?: React.CSSProperties }) {
  return <i className={`codicon codicon-${name} ${className}`} style={style} aria-hidden />;
}

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} width="24" height="24" viewBox="0 0 24 24" stroke="var(--accent)" aria-hidden>
      <use href="/graysense.svg#mark" />
    </svg>
  );
}
