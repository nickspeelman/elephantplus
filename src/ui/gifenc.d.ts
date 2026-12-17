declare module "gifenc" {
  type RGBA = Uint8Array | Uint8ClampedArray;
  type Palette = number[][];

  export function quantize(rgba: RGBA, maxColors: number): Palette;
  export function applyPalette(rgba: RGBA, palette: Palette): Uint8Array;
  export function GIFEncoder(): {
    writeFrame(index: Uint8Array, width: number, height: number, options: {
      palette: Palette;
      delay: number;
      repeat: number;
    }): void;
    finish(): void;
    bytes(): Uint8Array;
    bytesView(): Uint8Array;
  };
}
