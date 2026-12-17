import { useEffect, useMemo, useRef, useState } from "react";
import { PROFILE_GIF_MIME } from "../shared/profile-gif";
import { apiUrl } from "./api";
import { isGifDataUrl } from "./images";
import type { NormalizedSnapshot } from "./model";

export type PhotoData = Record<string, string>;

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Photo could not be read."));
    reader.readAsDataURL(blob);
  });
}

export function usePhotoData(snapshot: NormalizedSnapshot | undefined, role: "host" | "player"): PhotoData {
  const [data, setData] = useState<PhotoData>({});
  const loaded = useRef<Record<string, number>>({});
  const gameId = snapshot?.id;
  const photoSignature = JSON.stringify([
    ...(snapshot?.players ?? []).filter((player) => player.photoRevision).map((player) => ["players", player.id, player.photoRevision]),
    ...(snapshot?.gifts ?? []).filter((gift) => gift.photoRevision).map((gift) => ["gifts", gift.id, gift.photoRevision]),
  ]);

  useEffect(() => {
    if (!gameId) return;
    const controller = new AbortController();
    const revisions = JSON.parse(photoSignature) as ["players" | "gifts", string, number][];
    const candidates = revisions.map(([kind, id, revision]) => {
      // Skip cached responses from before the API served photos as binary JPEGs.
      const search = new URLSearchParams({ game: gameId, role, rev: String(revision), wire: "2" });
      return { key: `${kind === "players" ? "player" : "gift"}:${id}`, revision, path: `/api/photos/${kind}/${encodeURIComponent(id)}?${search}` };
    });
    const activeKeys = new Set(candidates.map((photo) => photo.key));
    for (const key of Object.keys(loaded.current)) {
      if (!activeKeys.has(key)) delete loaded.current[key];
    }
    setData((current) => {
      if (Object.keys(current).every((key) => activeKeys.has(key))) return current;
      return Object.fromEntries(Object.entries(current).filter(([key]) => activeKeys.has(key)));
    });
    const requested = candidates.filter((photo) => loaded.current[photo.key] !== photo.revision);
    if (!requested.length) return () => controller.abort();
    void Promise.all(requested.map(async (photo) => {
      try {
        const response = await fetch(apiUrl(photo.path), { credentials: "include", signal: controller.signal });
        if (response.status === 404) {
          loaded.current[photo.key] = photo.revision;
          setData((current) => {
            const next = { ...current };
            delete next[photo.key];
            return next;
          });
          return;
        }
        const type = response.headers.get("Content-Type");
        const gif = type === PROFILE_GIF_MIME && photo.key.startsWith("player:");
        if (!response.ok || (type !== "image/jpeg" && !gif)) return;
        const value = await toDataUrl(await response.blob());
        if (controller.signal.aborted || !(gif ? isGifDataUrl(value) : value.startsWith("data:image/jpeg;base64,/9j/"))) return;
        loaded.current[photo.key] = photo.revision;
        setData((current) => ({ ...current, [photo.key]: value }));
      } catch (reason) {
        if (!(reason instanceof DOMException && reason.name === "AbortError")) {
          // A failed thumbnail must not disturb play.
          delete loaded.current[photo.key];
        }
      }
    }));
    return () => controller.abort();
  }, [role, gameId, photoSignature]);

  return data;
}

export function useSnapshotWithPhotos(snapshot: NormalizedSnapshot | undefined, photoData: PhotoData): NormalizedSnapshot | undefined {
  return useMemo(() => {
    if (!snapshot) return undefined;
    return {
      ...snapshot,
      players: snapshot.players.map((player) => ({
        ...player,
        photoUrl: photoData[`player:${player.id}`] ?? player.photoUrl,
        giftPhotoUrl: player.giftId ? photoData[`gift:${player.giftId}`] ?? player.giftPhotoUrl : player.giftPhotoUrl,
      })),
      gifts: snapshot.gifts.map((gift) => ({ ...gift, photoUrl: photoData[`gift:${gift.id}`] ?? gift.photoUrl })),
    };
  }, [snapshot, photoData]);
}
