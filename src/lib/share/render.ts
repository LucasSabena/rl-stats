import { drawBreakdownCard } from "./cards/breakdown";
import { drawConfigCard } from "./cards/config";
import { drawMatchCard } from "./cards/match";
import { drawRecapCard } from "./cards/recap";
import { SHARE_FORMATS, type ShareCard, type ShareOptions } from "./model";
import { loadFonts, Painter, PALETTE } from "./painter";

export async function renderShareCard(
  card: ShareCard,
  options: ShareOptions,
): Promise<HTMLCanvasElement> {
  const { width, height } = SHARE_FORMATS[options.format];
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available");

  await loadFonts();
  const painter = new Painter(ctx, width, height);
  painter.rect(0, 0, width, height, PALETTE.canvas);

  switch (card.kind) {
    case "match":
      await drawMatchCard(painter, card, options);
      break;
    case "recap":
      await drawRecapCard(painter, card, options);
      break;
    case "breakdown":
      await drawBreakdownCard(painter, card, options);
      break;
    case "config":
      await drawConfigCard(painter, card, options);
      break;
    case "year": {
      // Brings its own font and cover: nobody else has to pay for them.
      const { drawYearCard } = await import("./cards/year");
      await drawYearCard(painter, card, options);
      break;
    }
  }
  return canvas;
}

export function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the image"))),
      "image/png",
    );
  });
}
