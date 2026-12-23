import { useLayoutEffect, useRef } from 'react';
import { appDistance } from '../remote/viewport';

interface Props {
  className: string;
  label: string;
  edge: 'left' | 'right' | 'top';
  target: string;
  property: string;
  size: number;
  min: number;
  max: number | ((target: HTMLElement) => number);
  reset: number;
  save: (value: number) => void;
}

interface Drag {
  id: number;
  handle: HTMLElement;
  element: HTMLElement;
  start: number;
  size: number;
  limit: number;
  next: number;
  frame: number;
}

/** Preview one size per frame. Only a completed drag goes to React, storage and the remote peer. */
export function PanelResize({ className, label, edge, target, property, size, min, max, reset, save }: Props) {
  const drag = useRef<Drag | null>(null);
  const vertical = edge !== 'top';
  const sign = edge === 'right' ? 1 : -1;
  const coordinate = (e: React.PointerEvent) => vertical ? e.clientX : e.clientY;
  const limit = (el: HTMLElement) => typeof max === 'number' ? max : max(el);
  const clamp = (n: number, upper: number) => Math.round(Math.max(min, Math.min(upper, n)));
  const finish = (cancel: boolean, pointer?: number) => {
    const d = drag.current;
    if (!d || (pointer != null && d.id !== pointer)) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    d.handle.classList.remove('dragging');
    d.element.style.setProperty(property, `${cancel ? d.size : d.next}px`);
    if (!cancel && d.next !== size) save(d.next);
  };
  useLayoutEffect(() => () => finish(true), []);

  return (
    <div
      className={className}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={min}
      aria-valuemax={typeof max === 'number' ? max : undefined}
      aria-valuenow={size}
      aria-valuetext={`${size} pixels`}
      onPointerDown={(e) => {
        const element = e.currentTarget.closest<HTMLElement>(target);
        if (!element || drag.current || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.classList.add('dragging');
        drag.current = { id: e.pointerId, handle: e.currentTarget, element, start: coordinate(e), size, limit: limit(element), next: size, frame: 0 };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        d.next = clamp(d.size + sign * appDistance(coordinate(e) - d.start), d.limit);
        if (!d.frame) d.frame = requestAnimationFrame(() => {
          d.frame = 0;
          d.element.style.setProperty(property, `${d.next}px`);
        });
      }}
      onPointerUp={(e) => finish(false, e.pointerId)}
      onPointerCancel={(e) => finish(true, e.pointerId)}
      onLostPointerCapture={(e) => finish(true, e.pointerId)}
      onDoubleClick={(e) => {
        const el = e.currentTarget.closest<HTMLElement>(target);
        if (el) save(clamp(reset, limit(el)));
      }}
      onKeyDown={(e) => {
        const el = e.currentTarget.closest<HTMLElement>(target);
        if (!el) return;
        const step = e.key === (vertical ? 'ArrowRight' : 'ArrowDown') ? 1 : e.key === (vertical ? 'ArrowLeft' : 'ArrowUp') ? -1 : 0;
        if (!step && e.key !== 'Home') return;
        e.preventDefault();
        save(clamp(step ? size + sign * step * 10 : reset, limit(el)));
      }}
    />
  );
}
