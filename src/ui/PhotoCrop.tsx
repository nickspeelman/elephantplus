import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { cropToJpeg, squareCrop } from "./images";
import "./photo-crop.css";

interface Position {
  x: number;
  y: number;
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  position: Position;
  scaleX: number;
  scaleY: number;
}

const CENTER: Position = { x: 0, y: 0 };

function clampPosition(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

export function PhotoCrop({ photo, onSave, onCancel, disabled = false, animated = false }: {
  photo: Blob;
  onSave: (image: Blob) => void | Promise<void>;
  onCancel: () => void;
  disabled?: boolean;
  animated?: boolean;
}) {
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const [url, setUrl] = useState("");
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [position, setPosition] = useState(CENTER);
  const [zoom, setZoom] = useState(1);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    // An image element retains camera orientation on WebKit.
    const source = URL.createObjectURL(photo);
    setDimensions(undefined);
    setPosition(CENTER);
    setZoom(1);
    setError("");
    setUrl(source);
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: "nearest" });
    return () => URL.revokeObjectURL(source);
  }, [photo]);

  const locked = disabled || preparing;
  const crop = dimensions && squareCrop(dimensions.width, dimensions.height, zoom, position.x, position.y);
  const travelX = dimensions && crop ? dimensions.width - crop.edge : 0;
  const travelY = dimensions && crop ? dimensions.height - crop.edge : 0;
  const draggable = !locked && Boolean(travelX || travelY);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!crop || !draggable || !event.isPrimary || event.button !== 0) return;
    const { width } = event.currentTarget.getBoundingClientRect();
    if (!width) return;
    const scale = (2 * crop.edge) / width;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      position,
      scaleX: travelX ? scale / travelX : 0,
      scaleY: travelY ? scale / travelY : 0,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || locked || active.pointerId !== event.pointerId) return;
    setPosition({
      x: clampPosition(active.position.x + (event.clientX - active.startX) * active.scaleX),
      y: clampPosition(active.position.y + (event.clientY - active.startY) * active.scaleY),
    });
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId === drag.current?.pointerId) drag.current = undefined;
  }

  async function save() {
    if (!image.current || !crop || locked) return;
    setPreparing(true);
    setError("");
    try {
      const cropped = animated
        ? await (await import("./animated-gif")).cropToAnimatedGif(photo, crop)
        : await cropToJpeg(image.current, crop);
      await onSave(cropped);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the cropped photo.");
    } finally {
      setPreparing(false);
    }
  }

  return (
    <section className="photo-crop" aria-labelledby={titleId}>
      <header className="photo-crop__heading">
        <h3 id={titleId} ref={title} tabIndex={-1}>Crop photo</h3>
        <p>{animated ? "Drag to position the GIF. The saved circle will keep moving." : "Drag to position the photo. Only the circle is saved."}</p>
      </header>
      <div
        className="photo-crop__preview"
        data-draggable={draggable}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        {url && (
          <img
            key={url}
            ref={image}
            src={url}
            alt=""
            draggable={false}
            hidden={!crop}
            onLoad={(event) => {
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
              if (width && height) setDimensions({ width, height });
              else setError("That photo has no readable dimensions.");
            }}
            onError={() => setError(animated ? "This GIF could not be opened. Try another GIF." : "This photo could not be opened. Try a JPEG, PNG, or screenshot.")}
            style={crop && dimensions ? {
              width: `${dimensions.width / crop.edge * 100}%`,
              height: `${dimensions.height / crop.edge * 100}%`,
              left: `${-crop.left / crop.edge * 100}%`,
              top: `${-crop.top / crop.edge * 100}%`,
            } : undefined}
          />
        )}
        {!crop && !error && <span className="photo-crop__loading" role="status">Opening photo…</span>}
      </div>
      <div className="photo-crop__controls">
        <label className="photo-crop__range">
          <span>Zoom <b aria-hidden="true">{Math.round(zoom * 100)}%</b></span>
          <input type="range" min="1" max="3" step="0.01" value={zoom} aria-valuetext={`${Math.round(zoom * 100)}%`} disabled={!crop || locked} onChange={(event) => setZoom(event.target.valueAsNumber)} />
        </label>
        {crop && (
          <details className="photo-crop__position">
            <summary>Position sliders</summary>
            <label className="photo-crop__range">
              <span>Move photo left or right</span>
              <input dir="ltr" type="range" min="-1" max="1" step="0.01" value={position.x} disabled={!travelX || locked} onChange={(event) => {
                const x = event.currentTarget.valueAsNumber;
                setPosition((current) => ({ ...current, x }));
              }} />
            </label>
            <label className="photo-crop__range">
              <span>Move photo up or down</span>
              <input dir="ltr" type="range" min="-1" max="1" step="0.01" value={position.y} disabled={!travelY || locked} onChange={(event) => {
                const y = event.currentTarget.valueAsNumber;
                setPosition((current) => ({ ...current, y }));
              }} />
            </label>
          </details>
        )}
        {error && <div className="notice notice--error" role="alert">{error}</div>}
        <div className="photo-crop__actions">
          <button className="button button--primary" type="button" onClick={save} disabled={!crop || locked}>{locked ? "Saving…" : "Save photo"}</button>
          <button className="button button--quiet" type="button" onClick={onCancel} disabled={locked}>Cancel</button>
        </div>
      </div>
    </section>
  );
}
