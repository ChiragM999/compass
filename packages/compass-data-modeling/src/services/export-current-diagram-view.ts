import { palette, rafraf } from '@mongodb-js/compass-components';
import type {
  DiagramInstance,
  NodeProps,
} from '@mongodb-js/compass-components';
import { abortable } from '@mongodb-js/compass-events';
import { downloadFile } from './export-diagram';

export const MAX_OVERVIEW_PNG_CARDS = 400;
const MAX_FOLLOW_PNG_FIELDS = 50;
const PADDING = 20;
const TITLE_HEIGHT = 60;
const PNG_SCALE = 2;

type OverviewCard = { label: string; detail: string };
type FollowCard = {
  name: string;
  field?: string;
  extra: number;
  anchor: string;
  previous: boolean;
};

export type FollowLinksPngView = {
  kind: 'Follow links';
  name: string;
  fields: { id: string; label: string; type: string; linked: boolean }[];
  fieldCount: number;
  linkCount: number;
  selfLinks: number;
  outgoing: { cards: FollowCard[]; total: number; start: number };
  incoming: { cards: FollowCard[]; total: number; start: number };
};

export type OverviewPngView = {
  kind: 'Overview';
  name?: string;
  sections: { heading: string; cards: OverviewCard[]; total: number }[];
};

export type FullMapPngView = {
  kind: 'Full map';
  width: number;
  height: number;
  viewport: { x: number; y: number; zoom: number };
  nodes: NodeProps[];
  paths: string[];
};

export type CurrentDiagramPngView =
  FollowLinksPngView | OverviewPngView | FullMapPngView;

export function readFullMapPngView(
  preview: HTMLElement | null,
  diagram: Pick<DiagramInstance, 'getNode' | 'getViewport'>
): FullMapPngView | undefined {
  if (!preview?.clientWidth || !preview.clientHeight) return undefined;
  const viewport = preview.querySelector('.react-flow__viewport');
  if (!viewport) return undefined;
  const nodes = Array.from(
    viewport.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')
  ).flatMap((element) => {
    const id = element.dataset.id;
    const node = id && diagram.getNode(id);
    return node ? [node] : [];
  });
  const paths = Array.from(
    viewport.querySelectorAll('.react-flow__edge-path[d]')
  ).flatMap((path) => {
    const data = path.getAttribute('d');
    return data ? [data] : [];
  });
  return {
    kind: 'Full map',
    width: preview.clientWidth,
    height: preview.clientHeight,
    viewport: diagram.getViewport(),
    nodes,
    paths,
  };
}

function colors(dark: boolean) {
  return {
    background: dark ? palette.black : palette.white,
    surface: dark ? palette.gray.dark4 : palette.gray.light3,
    border: dark ? palette.gray.dark2 : palette.gray.light2,
    text: dark ? palette.gray.light3 : palette.black,
    muted: dark ? palette.gray.light1 : palette.gray.dark1,
    link: dark ? palette.green.light1 : palette.green.dark2,
    line: dark ? palette.green.dark1 : palette.green.dark2,
    previous: dark ? palette.yellow.base : palette.yellow.dark2,
    marker: dark ? palette.blue.light1 : palette.blue.base,
  };
}

type Colors = ReturnType<typeof colors>;
type DrawingContext = Pick<
  CanvasRenderingContext2D,
  | 'arc'
  | 'beginPath'
  | 'bezierCurveTo'
  | 'clip'
  | 'fill'
  | 'fillRect'
  | 'fillStyle'
  | 'fillText'
  | 'font'
  | 'lineWidth'
  | 'moveTo'
  | 'rect'
  | 'restore'
  | 'roundRect'
  | 'save'
  | 'scale'
  | 'stroke'
  | 'strokeStyle'
  | 'translate'
> & { measureText: (value: string) => Pick<TextMetrics, 'width'> };

type ImageLayout = {
  width: number;
  height: number;
  paint: (context: DrawingContext, theme: Colors) => void;
};

function text(
  context: DrawingContext,
  value: string,
  x: number,
  y: number,
  width: number,
  color: string,
  font = '13px system-ui, sans-serif'
) {
  context.font = font;
  context.fillStyle = color;
  const label = value.length > 512 ? value.slice(0, 511) + '…' : value;
  if (context.measureText(label).width <= width) {
    context.fillText(label, x, y);
    return;
  }
  let start = 0;
  let end = label.length;
  while (start < end) {
    const next = Math.ceil((start + end) / 2);
    if (context.measureText(label.slice(0, next) + '…').width <= width) {
      start = next;
    } else {
      end = next - 1;
    }
  }
  context.fillText(label.slice(0, start) + '…', x, y);
}

function card(
  context: DrawingContext,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  border: string
) {
  context.beginPath();
  context.roundRect(x, y, width, height, 8);
  context.lineWidth = 1;
  context.fillStyle = fill;
  context.strokeStyle = border;
  context.fill();
  context.stroke();
}

function curve(
  context: DrawingContext,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  color: string
) {
  const middle = (fromX + toX) / 2;
  context.beginPath();
  context.moveTo(fromX, fromY);
  context.bezierCurveTo(middle, fromY, middle, toY, toX, toY);
  context.strokeStyle = color;
  context.lineWidth = 1.5;
  context.stroke();
}

function followLinksLayout(view: FollowLinksPngView): ImageLayout {
  const sideWidth = 170;
  const centerWidth = 240;
  const gap = 42;
  const cardHeight = 46;
  const cardStep = 56;
  const fieldHeight = 21;
  const fields = view.fields.slice(0, MAX_FOLLOW_PNG_FIELDS);
  const more = view.fieldCount - fields.length;
  const middleHeight =
    56 +
    fieldHeight *
      (fields.length + Number(view.selfLinks > 0) + Number(more > 0));
  const bodyHeight = Math.max(
    middleHeight,
    cardStep * Math.max(view.outgoing.cards.length, view.incoming.cards.length)
  );
  const middleX = PADDING + sideWidth + gap;
  const bodyTop = TITLE_HEIGHT + 30;
  const middleY = bodyTop + (bodyHeight - middleHeight) / 2;
  const anchors = new Map(
    fields.map((field, i) => [field.id, middleY + 65 + i * fieldHeight])
  );
  return {
    width: PADDING * 2 + sideWidth * 2 + centerWidth + gap * 2,
    height: bodyTop + bodyHeight + 46,
    paint(context, theme) {
      function side(
        label: string,
        x: number,
        side: FollowLinksPngView['outgoing'],
        left: boolean
      ) {
        text(
          context,
          `${label} ${side.total}`,
          x,
          bodyTop - 13,
          sideWidth,
          theme.muted
        );
        const top = bodyTop + (bodyHeight - side.cards.length * cardStep) / 2;
        side.cards.forEach((item, i) => {
          const y = top + i * cardStep;
          const color = item.previous ? theme.previous : theme.line;
          const edge = left ? middleX : middleX + centerWidth;
          const anchor =
            anchors.get(item.anchor) ??
            (more ? middleY + middleHeight - 12 : middleY + 38);
          curve(
            context,
            left ? x + sideWidth : x,
            y + cardHeight / 2,
            edge,
            anchor,
            color
          );
          context.fillStyle = color;
          context.beginPath();
          context.arc(edge, anchor, 2.5, 0, Math.PI * 2);
          context.fill();
          card(
            context,
            x,
            y,
            sideWidth,
            cardHeight,
            theme.surface,
            item.previous ? color : theme.border
          );
          text(
            context,
            item.name,
            x + 10,
            y + 17,
            sideWidth - 20,
            theme.text,
            '600 13px system-ui, sans-serif'
          );
          const field = [item.field, item.extra ? `+${item.extra}` : undefined]
            .filter(Boolean)
            .join(' ');
          text(
            context,
            field,
            x + 10,
            y + 35,
            sideWidth - 20,
            item.previous ? color : theme.link,
            '12px monospace'
          );
        });
        if (side.total > side.cards.length) {
          text(
            context,
            `${side.start + 1}-${side.start + side.cards.length} of ${side.total}`,
            x,
            bodyTop + bodyHeight + 23,
            sideWidth,
            theme.muted
          );
        }
      }
      side('Links to', PADDING, view.outgoing, true);
      side('Linked from', middleX + centerWidth + gap, view.incoming, false);
      card(
        context,
        middleX,
        middleY,
        centerWidth,
        middleHeight,
        theme.surface,
        theme.line
      );
      text(
        context,
        view.name,
        middleX + 12,
        middleY + 19,
        centerWidth - 24,
        theme.text,
        '600 15px system-ui, sans-serif'
      );
      text(
        context,
        `${view.fieldCount} fields, ${view.linkCount} links`,
        middleX + 12,
        middleY + 39,
        centerWidth - 24,
        theme.muted
      );
      fields.forEach((field, i) => {
        const y = middleY + 69 + i * fieldHeight;
        text(
          context,
          field.label,
          middleX + 12,
          y,
          140,
          field.linked ? theme.link : theme.text,
          '12px monospace'
        );
        text(
          context,
          field.type,
          middleX + 157,
          y,
          centerWidth - 169,
          theme.muted,
          '11px monospace'
        );
      });
      if (view.selfLinks) {
        text(
          context,
          'Links to itself',
          middleX + 12,
          middleY + 69 + fields.length * fieldHeight,
          centerWidth - 24,
          theme.link
        );
      }
      if (more) {
        text(
          context,
          `${more} more fields`,
          middleX + 12,
          middleY + middleHeight - 8,
          centerWidth - 24,
          theme.muted
        );
      }
    },
  };
}

function overviewLayout(view: OverviewPngView): ImageLayout {
  const cardWidth = 164;
  const cardHeight = 46;
  const gap = 8;
  let remaining = MAX_OVERVIEW_PNG_CARDS;
  let top = TITLE_HEIGHT;
  const columns = Math.min(
    10,
    Math.max(
      4,
      Math.ceil(
        Math.sqrt(
          Math.max(
            ...view.sections.map(({ total }) =>
              Math.min(MAX_OVERVIEW_PNG_CARDS, total)
            ),
            0
          )
        )
      )
    )
  );
  const sections = view.sections.map(({ heading, cards, total }) => {
    const shown = cards.slice(0, remaining);
    remaining -= shown.length;
    const y = top;
    top +=
      28 +
      Math.ceil(shown.length / columns) * (cardHeight + gap) +
      (shown.length < total ? 22 : 0) +
      10;
    return { heading, shown, total, y };
  });
  const width = PADDING * 2 + columns * cardWidth + (columns - 1) * gap;
  return {
    width,
    height: top + PADDING,
    paint(context, theme) {
      for (const { heading, shown, total, y } of sections) {
        text(
          context,
          heading,
          PADDING,
          y + 12,
          width - PADDING * 2,
          theme.text,
          '600 14px system-ui, sans-serif'
        );
        shown.forEach((item, i) => {
          const x = PADDING + (i % columns) * (cardWidth + gap);
          const top = y + 27 + Math.floor(i / columns) * (cardHeight + gap);
          card(
            context,
            x,
            top,
            cardWidth,
            cardHeight,
            theme.surface,
            theme.border
          );
          text(
            context,
            item.label,
            x + 10,
            top + 17,
            cardWidth - 20,
            theme.text,
            '600 13px system-ui, sans-serif'
          );
          text(
            context,
            item.detail,
            x + 10,
            top + 35,
            cardWidth - 20,
            theme.muted,
            '12px system-ui, sans-serif'
          );
        });
        if (shown.length < total) {
          const bottom =
            y + 28 + Math.ceil(shown.length / columns) * (cardHeight + gap);
          text(
            context,
            `Showing ${shown.length} of ${total}`,
            PADDING,
            bottom + 14,
            width - PADDING * 2,
            theme.muted
          );
        }
      }
    },
  };
}

function fullMapLayout(view: FullMapPngView): ImageLayout {
  const factor = Math.min(1, 1600 / view.width, 1200 / view.height);
  const width = Math.max(1, Math.round(view.width * factor));
  const height = Math.max(1, Math.round(view.height * factor));
  const { x, y, zoom } = view.viewport;
  return {
    width,
    height: height + TITLE_HEIGHT,
    paint(context, theme) {
      context.save();
      context.beginPath();
      context.rect(0, TITLE_HEIGHT, width, height);
      context.clip();
      context.translate(x * factor, TITLE_HEIGHT + y * factor);
      context.scale(zoom * factor, zoom * factor);
      context.strokeStyle = theme.line;
      context.lineWidth = 1.5;
      for (const path of view.paths) {
        context.stroke(new Path2D(path));
      }
      for (const node of view.nodes) {
        const { x: left, y: top } = node.position;
        const w = node.measured?.width ?? 244;
        const h =
          node.measured?.height ?? Math.max(64, 48 + 18 * node.fields.length);
        if (
          node.hidden ||
          (left + w) * zoom + x < 0 ||
          (top + h) * zoom + y < 0 ||
          left * zoom + x > view.width ||
          top * zoom + y > view.height
        )
          continue;
        card(
          context,
          left,
          top,
          w,
          h,
          theme.surface,
          node.selected || node.borderVariant === 'preview'
            ? theme.marker
            : theme.border
        );
        if (zoom * factor < 0.35) continue;
        text(
          context,
          node.title,
          left + 10,
          top + 20,
          w - 20,
          theme.text,
          '600 14px system-ui, sans-serif'
        );
        let fieldY = top + 44;
        let collapsedDepth = Infinity;
        for (const field of node.fields) {
          const depth = field.depth ?? 0;
          if (depth > collapsedDepth) continue;
          collapsedDepth = field.expanded === false ? depth : Infinity;
          if (fieldY >= top + h) break;
          if (fieldY * zoom + y >= 0 && fieldY * zoom + y < view.height) {
            const indent = Math.min(depth, 8) * 10;
            text(
              context,
              field.name,
              left + 10 + indent,
              fieldY,
              w - 20 - indent,
              theme.text,
              '12px monospace'
            );
          }
          fieldY += 18;
        }
      }
      context.restore();
    },
  };
}

export function getCurrentViewPngName(
  diagramName: string,
  view: CurrentDiagramPngView
) {
  const name = view.kind === 'Full map' ? undefined : view.name;
  return (
    [diagramName, view.kind, ...(name ? [name] : [])]
      .join(' - ')
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
      .slice(0, 180) + '.png'
  );
}

export async function exportCurrentViewToPng(
  diagramName: string,
  view: CurrentDiagramPngView,
  dark: boolean,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  let cancelFrame: (() => void) | undefined;
  const canvas = document.createElement('canvas');
  try {
    await abortable(
      new Promise<void>((resolve) => {
        cancelFrame = rafraf(() => resolve());
      }),
      { signal }
    );
    signal.throwIfAborted();
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare the image');
    drawCurrentDiagramPng(canvas, context, diagramName, view, dark);
    const image = await abortable(
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Could not encode the image'));
        }, 'image/png');
      }),
      { signal }
    );
    signal.throwIfAborted();
    const { URL } = window;
    const url = URL.createObjectURL(image);
    downloadFile(url, getCurrentViewPngName(diagramName, view), () =>
      URL.revokeObjectURL(url)
    );
  } finally {
    cancelFrame?.();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function drawCurrentDiagramPng(
  canvas: Pick<HTMLCanvasElement, 'width' | 'height'>,
  context: DrawingContext,
  diagramName: string,
  view: CurrentDiagramPngView,
  dark: boolean
) {
  const layout =
    view.kind === 'Follow links'
      ? followLinksLayout(view)
      : view.kind === 'Overview'
        ? overviewLayout(view)
        : fullMapLayout(view);
  const theme = colors(dark);
  canvas.width = layout.width * PNG_SCALE;
  canvas.height = layout.height * PNG_SCALE;
  context.scale(PNG_SCALE, PNG_SCALE);
  context.fillStyle = theme.background;
  context.fillRect(0, 0, layout.width, layout.height);
  const name = view.kind === 'Full map' ? undefined : view.name;
  text(
    context,
    diagramName,
    PADDING,
    25,
    layout.width - PADDING * 2,
    theme.text,
    '600 17px system-ui, sans-serif'
  );
  text(
    context,
    name ? `${view.kind} · ${name}` : view.kind,
    PADDING,
    44,
    layout.width - PADDING * 2,
    theme.muted
  );
  layout.paint(context, theme);
}
