const MAX_EDGE = 256;
const MAX_BYTES = 64 * 1024;
const CAMERA_CAPTURE_EDGE = 1024;

interface SquareCrop {
  left: number;
  top: number;
  edge: number;
}

export function readImageBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => reader.result instanceof ArrayBuffer
      ? resolve(reader.result)
      : reject(new Error("The selected photo could not be read."));
    reader.onerror = () => reject(new Error("The selected photo could not be read."));
    reader.readAsArrayBuffer(blob);
  });
}

export function isGifDataUrl(value?: string): boolean {
  return Boolean(value?.startsWith("data:image/gif;base64,R0lGODlh") || value?.startsWith("data:image/gif;base64,R0lGODdh"));
}

export function squareCrop(width: number, height: number, zoom: number, x: number, y: number): SquareCrop {
  const edge = Math.min(width, height) / zoom;
  return { left: ((width - edge) * (1 - x)) / 2, top: ((height - edge) * (1 - y)) / 2, edge };
}

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      const data = canvas.toDataURL("image/jpeg", quality);
      if (!data.startsWith("data:image/jpeg;base64,")) {
        reject(new Error("Your browser could not prepare a JPEG photo."));
        return;
      }
      const bytes = Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (char) => char.charCodeAt(0));
      resolve(new Blob([bytes], { type: "image/jpeg" }));
      return;
    }
    canvas.toBlob((blob) => {
      if (blob?.type === "image/jpeg") resolve(blob);
      else reject(new Error("Your browser could not prepare a JPEG photo."));
    }, "image/jpeg", quality);
  });
}

function whiteCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Photo tools are unavailable in this browser.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  return context;
}

export async function prepareCameraJpeg(video: HTMLVideoElement): Promise<Blob> {
  if (!video.videoWidth || !video.videoHeight) throw new Error("Wait for the camera preview and try again.");
  const scale = Math.min(1, CAMERA_CAPTURE_EDGE / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = document.createElement("canvas");
  const context = whiteCanvas(canvas, width, height);
  context.drawImage(video, 0, 0, width, height);
  return canvasBlob(canvas, 0.92);
}

export async function cropToJpeg(image: HTMLImageElement, crop: SquareCrop): Promise<Blob> {
  if (!image.naturalWidth || !image.naturalHeight || !Number.isFinite(crop.edge) || crop.edge <= 0) {
    throw new Error("That photo has no readable dimensions.");
  }
  let size = Math.max(1, Math.min(MAX_EDGE, Math.round(crop.edge)));
  let quality = 0.88;
  const canvas = document.createElement("canvas");
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const context = whiteCanvas(canvas, size, size);
    const radius = size / 2;
    context.beginPath();
    context.arc(radius, radius, radius, 0, 2 * Math.PI);
    context.clip();
    context.drawImage(image, crop.left, crop.top, crop.edge, crop.edge, 0, 0, size, size);
    const jpeg = await canvasBlob(canvas, quality);
    if (jpeg.size <= MAX_BYTES) return jpeg;
    if (quality > 0.42) quality -= 0.1;
    else size = Math.max(1, Math.round(size * 0.82));
  }
  throw new Error("The cropped photo is too large to save. Try another photo.");
}
