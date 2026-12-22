/** Mirrors the app's dark palette. Canvas cannot resolve CSS variables. */
export const PALETTE = {
  canvas: "#0c0e13",
  panel: "#14171f",
  text: "#f7f8fa",
  soft: "#b4bac7",
  muted: "#868e9e",
  line: "rgba(255,255,255,0.1)",
  track: "rgba(255,255,255,0.08)",
  accent: "#8b7bf7",
  blue: "#4b94ff",
  orange: "#ff9440",
  win: "#3ecf8e",
  loss: "#f2685f",
} as const;

export const teamColor = (team: 0 | 1) => (team === 0 ? PALETTE.blue : PALETTE.orange);

const SANS = '"Geist Variable", system-ui, sans-serif';
/** The lettering of the yearly recap. Its card loads it before drawing. */
const DISPLAY = '"Archivo Variable", "Geist Variable", sans-serif';

export interface TextStyle {
  size: number;
  weight?: number;
  /** Wide black italics instead of the usual face. */
  display?: boolean;
  color?: string;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  /** Letter spacing in em. */
  tracking?: number;
  /** Shrinks down to `minSize`, then truncates with an ellipsis. */
  maxWidth?: number;
  minSize?: number;
}

export function alpha(hex: string, opacity: number): string {
  const channel = (at: number) => parseInt(hex.slice(at, at + 2), 16);
  return `rgba(${channel(1)},${channel(3)},${channel(5)},${opacity})`;
}

const images = new Map<string, Promise<HTMLImageElement | null>>();

/** Resolves to null instead of failing: a missing picture never blocks a card. */
export function loadImage(src: string): Promise<HTMLImageElement | null> {
  const cached = images.get(src);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
  images.set(src, promise);
  return promise;
}

/**
 * Canvas draws with whatever fonts are already loaded, so a card rendered
 * before the webfont resolves would fall back to the system face.
 */
export async function loadFonts(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  try {
    await Promise.all(
      [500, 600, 800].map((weight) => document.fonts.load(`${weight} 48px "Geist Variable"`)),
    );
  } catch {
    // The fallback face is acceptable; never block sharing on fonts.
  }
}

/** Thin layer over the 2D context with the few primitives the cards use. */
export class Painter {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly width: number,
    readonly height: number,
  ) {}

  private applyFont(style: TextStyle, size: number) {
    this.ctx.font = style.display
      ? `italic 900 ${size}px ${DISPLAY}`
      : `${style.weight ?? 500} ${size}px ${SANS}`;
    this.ctx.fontStretch = style.display ? "expanded" : "normal";
    this.ctx.letterSpacing = `${(style.tracking ?? 0) * size}px`;
  }

  measure(text: string, style: TextStyle): number {
    this.ctx.save();
    this.applyFont(style, style.size);
    const width = this.ctx.measureText(text).width;
    this.ctx.restore();
    return width;
  }

  /** Draws one line and returns the width it took. */
  text(value: string, x: number, y: number, style: TextStyle): number {
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = style.color ?? PALETTE.text;
    ctx.textAlign = style.align ?? "left";
    ctx.textBaseline = style.baseline ?? "alphabetic";
    let size = style.size;
    let content = value;
    this.applyFont(style, size);
    if (style.maxWidth) {
      const minSize = style.minSize ?? size;
      while (size > minSize && ctx.measureText(content).width > style.maxWidth) {
        size -= 1;
        this.applyFont(style, size);
      }
      while (content.length > 1 && ctx.measureText(content).width > style.maxWidth) {
        content = `${content.replace(/…$/, "").slice(0, -1).trimEnd()}…`;
      }
    }
    const width = ctx.measureText(content).width;
    ctx.fillText(content, x, y);
    ctx.restore();
    return width;
  }

  /** Splits `value` into at most `maxLines` lines that fit `maxWidth`. */
  wrap(value: string, style: TextStyle, maxWidth: number, maxLines: number): string[] {
    const lines: string[] = [];
    let line = "";
    for (const word of value.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && this.measure(next, style) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines) return lines;
    return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")];
  }

  rect(x: number, y: number, w: number, h: number, fill: string | CanvasGradient, radius = 0) {
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, Math.max(w, 0), Math.max(h, 0), radius);
    ctx.fill();
    ctx.restore();
  }

  circle(x: number, y: number, radius: number, fill: string, stroke?: string, lineWidth = 0) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Draws the image covering the box, cropping what does not fit. */
  cover(image: HTMLImageElement, x: number, y: number, w: number, h: number) {
    const { ctx } = this;
    const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, x + (w - width) / 2, y + (h - height) / 2, width, height);
    ctx.restore();
  }

  verticalGradient(y0: number, y1: number, stops: [number, string][]): CanvasGradient {
    const gradient = this.ctx.createLinearGradient(0, y0, 0, y1);
    for (const [offset, color] of stops) gradient.addColorStop(offset, color);
    return gradient;
  }

  glow(x: number, y: number, radius: number, color: string, opacity: number) {
    const gradient = this.ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, alpha(color, opacity));
    gradient.addColorStop(1, alpha(color, 0));
    this.rect(x - radius, y - radius, radius * 2, radius * 2, gradient);
  }
}
