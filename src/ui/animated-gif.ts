import { applyPalette, GIFEncoder, quantize } from "gifenc";
import { GifReader, type Frame } from "omggif";
import {
  MAX_PROFILE_GIF_BYTES,
  MAX_PROFILE_GIF_EDGE,
  MAX_PROFILE_GIF_FRAMES,
  MAX_PROFILE_GIF_SOURCE_BYTES,
  PROFILE_GIF_MIME,
  hasGifHeader,
} from "../shared/profile-gif";
import { readImageBytes } from "./images";

const MAX_SOURCE_EDGE = 1536;
const MAX_DECODED_PIXELS = 48_000_000;
const MAX_DURATION_MS = 6_000;
const SECOND_FRAME_RESERVE_MS = 100;

interface Crop {
  left: number;
  top: number;
  edge: number;
}

interface FrameSample {
  frameIndex: number;
  delay: number;
}

function getCanvas(width: number, height: number, alpha = true): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha });
  if (!context) throw new Error("Photo tools are unavailable in this browser.");
  return context;
}

export function planProfileGifFrames(reader: GifReader): FrameSample[] {
  const samples: FrameSample[] = [];
  let elapsed = 0;
  let decodedPixels = 0;
  const frameCount = Math.min(reader.numFrames(), MAX_PROFILE_GIF_FRAMES);
  for (let frameIndex = 0; frameIndex < frameCount && elapsed <= MAX_DURATION_MS - 20; frameIndex += 1) {
    const frame = reader.frameInfo(frameIndex);
    if (!frame.width || !frame.height || frame.x + frame.width > reader.width || frame.y + frame.height > reader.height) {
      throw new Error("This GIF has an invalid frame.");
    }
    decodedPixels += frame.width * frame.height;
    if (decodedPixels > MAX_DECODED_PIXELS) break;
    // Leave room for frame two if a long first hold would otherwise consume the clip.
    const reserve = frameIndex === 0 && frameCount > 1 ? SECOND_FRAME_RESERVE_MS : 0;
    // Browsers generally treat unspecified and one-centisecond delays as 100 ms.
    const delay = Math.min(frame.delay > 1 ? frame.delay * 10 : 100, MAX_DURATION_MS - elapsed - reserve);
    samples.push({ frameIndex, delay });
    elapsed += delay;
  }
  // Keep neighboring frames. Sampling on a fixed interval can flatten a fast alternating GIF.
  return samples;
}

function restoreBackground(pixels: Uint8ClampedArray, width: number, frame: Frame) {
  for (let y = frame.y; y < frame.y + frame.height; y += 1) {
    const from = (y * width + frame.x) * 4;
    pixels.fill(0, from, from + frame.width * 4);
  }
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function cropFrames(reader: GifReader, crop: Crop, frames: FrameSample[], edge: number): Promise<ImageData[]> {
  const source = getCanvas(reader.width, reader.height);
  const rendered = source.createImageData(reader.width, reader.height);
  const pixels = rendered.data;
  let previous: Uint8ClampedArray | undefined;
  const output = getCanvas(edge, edge, false);
  const cropped: ImageData[] = [];
  let sampleIndex = 0;
  for (let index = 0; sampleIndex < frames.length; index += 1) {
    const frame = reader.frameInfo(index);
    if (frame.disposal === 3) {
      previous ??= new Uint8ClampedArray(pixels.length);
      previous.set(pixels);
    }
    reader.decodeAndBlitFrameRGBA(index, pixels);
    if (frames[sampleIndex]?.frameIndex === index) {
      source.putImageData(rendered, 0, 0);
      output.fillStyle = "#fff";
      output.fillRect(0, 0, edge, edge);
      output.save();
      output.beginPath();
      output.arc(edge / 2, edge / 2, edge / 2, 0, 2 * Math.PI);
      output.clip();
      output.drawImage(source.canvas, crop.left, crop.top, crop.edge, crop.edge, 0, 0, edge, edge);
      output.restore();
      cropped.push(output.getImageData(0, 0, edge, edge));
      sampleIndex += 1;
    }
    if (frame.disposal === 2) restoreBackground(pixels, reader.width, frame);
    if (frame.disposal === 3 && previous) pixels.set(previous);
    if (index % 8 === 7) await yieldToBrowser();
  }
  return cropped;
}

async function encodeFrames(frames: ImageData[], samples: FrameSample[], repeat: number, edge: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const originalEdge = frames[0]!.width;
  const source = edge !== originalEdge ? getCanvas(originalEdge, originalEdge, false) : undefined;
  const output = source ? getCanvas(edge, edge, false) : undefined;
  const encoder = GIFEncoder();
  for (const [index, frame] of frames.entries()) {
    let rgba = frame.data;
    if (source && output) {
      source.putImageData(frame, 0, 0);
      output.drawImage(source.canvas, 0, 0, edge, edge);
      rgba = output.getImageData(0, 0, edge, edge).data;
    }
    const palette = quantize(rgba, edge < 96 ? 64 : 128);
    encoder.writeFrame(applyPalette(rgba, palette), edge, edge, { palette, delay: samples[index]!.delay, repeat });
    if (encoder.bytesView().length >= MAX_PROFILE_GIF_BYTES) return undefined;
    if (index % 8 === 7) await yieldToBrowser();
  }
  encoder.finish();
  return new Uint8Array(encoder.bytes());
}

async function openProfileGif(photo: Blob): Promise<{ reader: GifReader; samples: FrameSample[] }> {
  if (photo.size > MAX_PROFILE_GIF_SOURCE_BYTES) throw new Error("Choose a GIF under 8 MB.");
  const buffer = await readImageBytes(photo);
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 14 || !hasGifHeader(bytes)) throw new Error("This GIF could not be opened. Try another GIF.");
  const header = new DataView(buffer);
  const width = header.getUint16(6, true);
  const height = header.getUint16(8, true);
  if (width > MAX_SOURCE_EDGE || height > MAX_SOURCE_EDGE) {
    throw new Error("Choose a GIF no larger than 1536 pixels on either side.");
  }
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch {
    throw new Error("This GIF could not be opened. Try another GIF.");
  }
  if (!width || !height || !reader.numFrames()) throw new Error("This GIF has no readable dimensions.");
  return { reader, samples: planProfileGifFrames(reader) };
}

export async function validateProfileGifSource(photo: Blob): Promise<void> {
  await openProfileGif(photo);
}

export async function cropToAnimatedGif(photo: Blob, crop: Crop): Promise<Blob> {
  const { reader, samples } = await openProfileGif(photo);
  if (!Number.isFinite(crop.left) || !Number.isFinite(crop.top) || !Number.isFinite(crop.edge) || crop.edge <= 0
    || crop.left < 0 || crop.top < 0 || crop.left + crop.edge > reader.width + 0.01 || crop.top + crop.edge > reader.height + 0.01) {
    throw new Error("This GIF has no readable crop dimensions.");
  }
  const edge = Math.max(1, Math.min(MAX_PROFILE_GIF_EDGE, Math.round(crop.edge)));
  const frames = await cropFrames(reader, crop, samples, edge);
  const repeat = reader.loopCount() ?? -1;
  for (const target of new Set([edge, Math.min(edge, 128), Math.min(edge, 96), Math.min(edge, 64)])) {
    const encoded = await encodeFrames(frames, samples, repeat, target);
    if (encoded) return new Blob([encoded], { type: PROFILE_GIF_MIME });
  }
  throw new Error("The cropped GIF is too large to save. Try a shorter GIF.");
}
