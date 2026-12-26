import React, { useEffect, useState } from 'react';
import { connectorStyles } from './large-diagram-styles';

type Line = {
  key: string;
  path: string;
  x: number;
  y: number;
  field?: string;
  previous: boolean;
};

export function DiagramLinkLines({
  canvasRef,
  centerRef,
  current,
  geometry,
  layout,
  highlighted,
}: {
  canvasRef: React.RefObject<HTMLDivElement>;
  centerRef: React.RefObject<HTMLDivElement>;
  current: string;
  geometry: object;
  layout: string;
  highlighted?: string;
}) {
  const [lines, setLines] = useState<Line[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const center = centerRef.current;
    if (!canvas || !center) return;
    let frame: number | undefined;
    const update = () => {
      const area = canvas.getBoundingClientRect();
      const middle = center.getBoundingClientRect();
      const fields = new Map(
        Array.from(
          center.querySelectorAll<HTMLElement>('[data-center-field]'),
          (row) => [row.dataset.centerField, row]
        )
      );
      const footer = center.querySelector<HTMLElement>(
        '[data-testid="diagram-more-fields"]'
      );
      const header = center.querySelector<HTMLElement>(
        '[data-testid="diagram-center-box"]'
      );
      const fieldArea = center
        .querySelector('[aria-label="Fields"]')
        ?.getBoundingClientRect();
      setLines(
        Array.from(
          canvas.querySelectorAll<HTMLElement>('[data-link-side]')
        ).flatMap((box) => {
          const key = box.dataset.linkKey;
          if (!key) return [];
          const left = box.dataset.linkSide === 'outgoing';
          const rect = box.getBoundingClientRect();
          const fromX = (left ? rect.right : rect.left) - area.left;
          const toX = (left ? middle.left : middle.right) - area.left;
          if (left ? fromX > toX : fromX < toX) return [];
          const row = fields.get(box.dataset.linkAnchor);
          const rowRect = row?.getBoundingClientRect();
          const target =
            rowRect ?? (footer ?? header ?? center).getBoundingClientRect();
          const fromY = rect.top + rect.height / 2 - area.top;
          const midpoint = target.top + target.height / 2;
          const toY =
            (rowRect && fieldArea
              ? Math.min(fieldArea.bottom, Math.max(fieldArea.top, midpoint))
              : midpoint) - area.top;
          const bend = (fromX + toX) / 2;
          return [
            {
              key,
              path: `M${fromX} ${fromY}C${bend} ${fromY} ${bend} ${toY} ${toX} ${toY}`,
              x: toX,
              y: toY,
              field: rowRect ? box.dataset.linkAnchor : undefined,
              previous: !!box.dataset.previous,
            },
          ];
        })
      );
    };
    const started = performance.now();
    const track = () => {
      update();
      if (performance.now() - started < 320)
        frame = requestAnimationFrame(track);
    };
    update();
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      frame = requestAnimationFrame(track);
    }
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    observer.observe(center);
    canvas.addEventListener('scroll', update, true);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('scroll', update, true);
    };
  }, [canvasRef, centerRef, current, geometry, layout]);

  return (
    <svg
      className={connectorStyles}
      aria-hidden="true"
      data-highlight={!!highlighted || undefined}
    >
      {lines.map((line) => (
        <g
          key={line.key}
          data-testid="diagram-link-line"
          data-link-key={line.key}
          data-anchor-field={line.field}
          data-previous={line.previous || undefined}
          data-active={highlighted === line.key || undefined}
        >
          <path d={line.path} />
          <circle cx={line.x} cy={line.y} r={2.5} />
        </g>
      ))}
    </svg>
  );
}
