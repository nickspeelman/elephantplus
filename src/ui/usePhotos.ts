import { useEffect, useMemo, useRef, useState } from "react";
import { apiUrl } from "./api";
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

  useEffect(() => {
    if (!snapshot) return;
    const controller = new AbortController();
    const photoPath = (kind: "players" | "gifts", id: string, revision: number) => {
      // Skip cached responses from before the API served photos as binary JPEGs.
      const search = new URLSearchParams({ game: snapshot.id, role, rev: String(revision), wire: "2" });
      return `/api/photos/${kind}/${encodeURIComponent(id)}?${search}`;
    };
    const candidates = [
      ...snapshot.players
        .filter((player) => Boolean(player.photoRevision))
        .map((player) => ({ key: `player:${player.id}`, revision: player.photoRevision!, path: photoPath("players", player.id, player.photoRevision!) })),
      ...snapshot.gifts
        .filter((gift) => Boolean(gift.photoRevision))
        .map((gift) => ({ key: `gift:${gift.id}`, revision: gift.photoRevision!, path: photoPath("gifts", gift.id, gift.photoRevision!) })),
    ];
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
        if (!response.ok || response.headers.get("Content-Type") !== "image/jpeg") return;
        const value = await toDataUrl(await response.blob());
        if (controller.signal.aborted || !value.startsWith("data:image/jpeg;base64,/9j/")) return;
        loaded.current[photo.key] = photo.revision;
        setData((current) => ({ ...current, [photo.key]: value }));
      } catch (reason) {
        if (!(reason instanceof DOMException && reason.name === "AbortError")) {
          // A failed thumbnail must not disturb play; the next snapshot retries it.
          delete loaded.current[photo.key];
        }
      }
    }));
    return () => controller.abort();
  }, [role, snapshot?.id, snapshot?.version, snapshot?.poolRevision, snapshot?.players, snapshot?.gifts]);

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
