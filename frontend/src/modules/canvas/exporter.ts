/**
 * Canvas export helpers (Phase 3).
 *
 * `downloadCanvasJson` serialises the canvas document; `downloadCanvasPng`
 * paints the visible nodes onto an offscreen `<canvas>` and downloads a PNG.
 *
 * PNG rendering is intentionally dependency-free: connectors, shapes, text and
 * images are drawn directly with the 2D context so the canvas document remains
 * the single source of truth and no server round-trip is required.
 */
import { noteColorValue, type Canvas, type CanvasNode } from "./model";

const EXPORT_PADDING = 48;
const MAX_EXPORT_DIMENSION = 2600;
const EXPORT_SCALE = 2;
const FONT_STACK =
  'Inter, "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';

type Box = { x: number; y: number; width: number; height: number };

function slugify(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "canvas";
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download the full canvas document as pretty-printed JSON. */
export function downloadCanvasJson(canvas: Canvas): void {
  const payload = {
    format: "asquii-canvas-v1",
    exportedAt: new Date().toISOString(),
    canvas,
  };
  triggerDownload(
    new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    `${slugify(canvas.name)}.json`,
  );
}

function nodeCenter(node: CanvasNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

/** Point where the ray from `from`'s centre toward `to`'s centre leaves the box. */
function edgeAnchor(from: CanvasNode, to: CanvasNode): { x: number; y: number } {
  const c = nodeCenter(from);
  const t = nodeCenter(to);
  const dx = t.x - c.x;
  const dy = t.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const halfW = Math.max(from.width, 1) / 2;
  const halfH = Math.max(from.height, 1) / 2;
  const scaleX = dx !== 0 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = dy !== 0 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleX, scaleY);
  return { x: c.x + dx * scale, y: c.y + dy * scale };
}

function contentBounds(nodes: CanvasNode[]): Box | null {
  const visible = nodes.filter(n => n.type !== "connector" && n.visible !== false);
  if (visible.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of visible) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  return { x: minX, y: minY, width: Math.max(maxX - minX, 1), height: Math.max(maxY - minY, 1) };
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph === "") {
      lines.push("");
      continue;
    }
    const words = paragraph.split(/\s+/);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

type TextOptions = {
  fontSize: number;
  fontWeight?: number;
  color?: string;
  align?: "left" | "center";
  verticalAlign?: "top" | "middle";
};

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  box: Box,
  options: TextOptions,
): void {
  if (!text.trim()) return;
  const { fontSize, fontWeight = 400, color = "#1e293b", align = "left", verticalAlign = "top" } = options;
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = `${fontWeight} ${fontSize}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  const lineHeight = fontSize * 1.4;
  const lines = wrapText(ctx, text, Math.max(box.width, 1));
  const totalHeight = lines.length * lineHeight;
  let y = verticalAlign === "middle" ? box.y + Math.max((box.height - totalHeight) / 2, 0) : box.y;
  for (const line of lines) {
    if (align === "center") {
      ctx.textAlign = "center";
      ctx.fillText(line, box.x + box.width / 2, y);
    } else {
      ctx.textAlign = "left";
      ctx.fillText(line, box.x, y);
    }
    y += lineHeight;
  }
  ctx.restore();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    if (!src) {
      resolve(null);
      return;
    }
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  size: number,
): void {
  const angle = Math.atan2(toY - fromY, toX - fromX);
  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(toX - size * Math.cos(angle - Math.PI / 7), toY - size * Math.sin(angle - Math.PI / 7));
  ctx.lineTo(toX - size * Math.cos(angle + Math.PI / 7), toY - size * Math.sin(angle + Math.PI / 7));
  ctx.closePath();
  ctx.fill();
}

function drawConnectors(ctx: CanvasRenderingContext2D, nodes: CanvasNode[]): void {
  ctx.save();
  ctx.strokeStyle = "#475569";
  ctx.fillStyle = "#475569";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  for (const connector of nodes) {
    if (connector.type !== "connector" || connector.visible === false) continue;
    const fromId = typeof connector.data.from === "string" ? connector.data.from : null;
    const toId = typeof connector.data.to === "string" ? connector.data.to : null;
    if (!fromId || !toId) continue;
    const from = nodes.find(n => n.id === fromId);
    const to = nodes.find(n => n.id === toId);
    if (!from || !to || from.visible === false || to.visible === false) continue;
    const start = edgeAnchor(from, to);
    const end = edgeAnchor(to, from);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    drawArrowHead(ctx, start.x, start.y, end.x, end.y, 11);
  }
  ctx.restore();
}

function drawShapePath(ctx: CanvasRenderingContext2D, node: CanvasNode): void {
  const { x, y, width, height } = node;
  switch (node.type) {
    case "circle":
      ctx.beginPath();
      ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      break;
    case "diamond":
      ctx.beginPath();
      ctx.moveTo(x + width / 2, y);
      ctx.lineTo(x + width, y + height / 2);
      ctx.lineTo(x + width / 2, y + height);
      ctx.lineTo(x, y + height / 2);
      ctx.closePath();
      break;
    case "triangle":
      ctx.beginPath();
      ctx.moveTo(x + width / 2, y);
      ctx.lineTo(x + width, y + height);
      ctx.lineTo(x, y + height);
      ctx.closePath();
      break;
    default:
      roundedRectPath(ctx, x, y, width, height, 8);
      break;
  }
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  box: Box,
): void {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (!iw || !ih) return;
  const targetRatio = box.width / Math.max(box.height, 1);
  const sourceRatio = iw / ih;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (sourceRatio > targetRatio) {
    sw = ih * targetRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / targetRatio;
    sy = (ih - sh) / 2;
  }
  ctx.save();
  roundedRectPath(ctx, box.x, box.y, box.width, box.height, 8);
  ctx.clip();
  ctx.drawImage(image, sx, sy, sw, sh, box.x, box.y, box.width, box.height);
  ctx.restore();
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  node: CanvasNode,
  images: Map<string, HTMLImageElement | null>,
): void {
  const { x, y, width, height } = node;
  ctx.save();
  if (node.rotation) {
    const cx = x + width / 2;
    const cy = y + height / 2;
    ctx.translate(cx, cy);
    ctx.rotate((node.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  switch (node.type) {
    case "connector":
      ctx.restore();
      return;
    case "image": {
      const image = images.get(node.id) ?? null;
      if (image) {
        drawImageCover(ctx, image, { x, y, width, height });
      } else {
        ctx.fillStyle = "#f1f5f9";
        roundedRectPath(ctx, x, y, width, height, 8);
        ctx.fill();
        ctx.strokeStyle = "rgba(15, 23, 42, 0.16)";
        ctx.lineWidth = 1;
        ctx.stroke();
        drawText(
          ctx,
          node.text || "Image",
          { x: x + 12, y: y + height / 2 - 7, width: width - 24, height: 20 },
          { fontSize: 13, align: "center", verticalAlign: "top", color: "#94a3b8" },
        );
      }
      break;
    }
    case "frame": {
      ctx.fillStyle = "rgba(148, 163, 184, 0.08)";
      roundedRectPath(ctx, x, y, width, height, 6);
      ctx.fill();
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = "rgba(100, 116, 139, 0.7)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
      drawText(
        ctx,
        node.text || "Frame",
        { x: x + 8, y: y + 8, width: width - 16, height: 24 },
        { fontSize: 12, fontWeight: 600, color: "#475569" },
      );
      break;
    }
    case "line": {
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x, y + height / 2);
      ctx.lineTo(x + width, y + height / 2);
      ctx.stroke();
      break;
    }
    case "text": {
      drawText(
        ctx,
        node.text,
        { x: x + 4, y: y + 4, width: width - 8, height: height - 8 },
        { fontSize: 15, fontWeight: 500, color: "#1e293b" },
      );
      break;
    }
    case "note": {
      ctx.fillStyle = noteColorValue(node.color);
      roundedRectPath(ctx, x, y, width, height, 10);
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.14)";
      ctx.lineWidth = 1;
      ctx.stroke();
      drawText(
        ctx,
        node.text,
        { x: x + 12, y: y + 12, width: width - 24, height: height - 24 },
        { fontSize: 13, color: "#1e293b" },
      );
      break;
    }
    case "rectangle":
    case "circle":
    case "diamond":
    case "triangle": {
      ctx.fillStyle = noteColorValue(node.color);
      drawShapePath(ctx, node);
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.30)";
      ctx.lineWidth = 1;
      ctx.stroke();
      const insetX = node.type === "rectangle" ? 12 : width * 0.18;
      const insetY = node.type === "rectangle" ? 12 : height * 0.18;
      drawText(
        ctx,
        node.text,
        { x: x + insetX, y: y + insetY, width: width - insetX * 2, height: height - insetY * 2 },
        { fontSize: 13, align: "center", verticalAlign: "middle", color: "#1e293b" },
      );
      break;
    }
  }

  ctx.restore();
}

/**
 * Paint the visible canvas contents to a PNG and trigger a browser download.
 * Images that cannot be loaded (missing URL or CORS-blocked) are drawn as
 * placeholders rather than aborting the export.
 */
export async function downloadCanvasPng(canvas: Canvas): Promise<void> {
  const nodes = canvas.nodes.filter(n => n.visible !== false);
  const bounds = contentBounds(nodes) ?? { x: 0, y: 0, width: 960, height: 600 };
  const bx = bounds.x - EXPORT_PADDING;
  const by = bounds.y - EXPORT_PADDING;
  const bw = Math.max(bounds.width + EXPORT_PADDING * 2, 320);
  const bh = Math.max(bounds.height + EXPORT_PADDING * 2, 240);
  const scale = Math.min(EXPORT_SCALE, MAX_EXPORT_DIMENSION / Math.max(bw, bh));

  const surface = document.createElement("canvas");
  surface.width = Math.max(1, Math.round(bw * scale));
  surface.height = Math.max(1, Math.round(bh * scale));
  const ctx = surface.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, surface.width, surface.height);

  // Preload image nodes so drawing is synchronous and z-order is preserved.
  const images = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    nodes
      .filter(n => n.type === "image")
      .map(async node => {
        const src = typeof node.data.src === "string" ? node.data.src : "";
        images.set(node.id, await loadImage(src));
      }),
  );

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-bx, -by);

  drawConnectors(ctx, nodes);
  const ordered = [...nodes].sort((a, b) => a.z_index - b.z_index);
  for (const node of ordered) drawNode(ctx, node, images);

  ctx.restore();

  const blob = await new Promise<Blob | null>(resolve => surface.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not encode the canvas as PNG");
  triggerDownload(blob, `${slugify(canvas.name)}.png`);
}
