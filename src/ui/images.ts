const MAX_EDGE = 256;
const MAX_BYTES = 64 * 1024;

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Your browser could not prepare this photo."));
    }, "image/jpeg", quality);
  });
}

async function loadImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if ("createImageBitmap" in globalThis) return createImageBitmap(file, { imageOrientation: "from-image" });
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("That image could not be opened."));
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareJpeg(file: File): Promise<Blob> {
  const image = await loadImage(file);
  const originalWidth = "naturalWidth" in image ? image.naturalWidth : image.width;
  const originalHeight = "naturalHeight" in image ? image.naturalHeight : image.height;
  if (!originalWidth || !originalHeight) throw new Error("That image has no readable dimensions.");
  const scale = Math.min(1, MAX_EDGE / Math.max(originalWidth, originalHeight));
  let width = Math.max(1, Math.round(originalWidth * scale));
  let height = Math.max(1, Math.round(originalHeight * scale));
  let quality = 0.88;
  let blob: Blob | undefined;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Photo tools are unavailable in this browser.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    blob = await canvasBlob(canvas, quality);
    if (blob.size <= MAX_BYTES) break;
    if (quality > 0.42) quality -= 0.1;
    else {
      width = Math.max(64, Math.round(width * 0.82));
      height = Math.max(64, Math.round(height * 0.82));
    }
  }
  if ("close" in image && typeof image.close === "function") image.close();
  if (!blob || blob.size > MAX_BYTES) throw new Error("The photo is still too large after resizing. Try another photo.");
  return blob;
}
