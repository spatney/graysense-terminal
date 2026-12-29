/**
 * A live label: a light sweeps across its text. The light is a window over the same text in another
 * colour (CSS writes it, so it's never read, found or copied twice). The window moves one way and
 * its text the other, which the browser does without the page: an agent can work for hours, and a
 * moving background is painted again at every frame for as long.
 */
export function Shimmer({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className ? `shimmer ${className}` : 'shimmer'}>
      {text}
      <span className="shimmer-light" data-text={text} aria-hidden="true" />
    </span>
  );
}
