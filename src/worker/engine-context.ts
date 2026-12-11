import type { EngineContext } from "../shared/domain";
import { createHmac } from "node:crypto";
import { fromBase64Url } from "./crypto";

export async function engineContext(
  seed: string,
  commandId: string,
  now: string,
): Promise<EngineContext> {
  const key = fromBase64Url(seed);
  let randomIndex = 0;
  let idIndex = 0;
  return {
    clock: { now: () => now },
    random: {
      next: () => {
        const digest = createHmac("sha256", key)
          .update(`${commandId}:${randomIndex}`)
          .digest();
        randomIndex += 1;
        let integer = 0;
        for (let offset = 0; offset < 6; offset += 1) integer = integer * 256 + digest[offset]!;
        return integer / 281_474_976_710_656;
      },
    },
    ids: {
      next: (label: string) => {
        idIndex += 1;
        const safeLabel = label.replace(/[^a-z0-9_-]/giu, "-");
        const opaque = createHmac("sha256", key)
          .update(`${commandId}:id:${idIndex}:${label}`)
          .digest("base64url")
          .slice(0, 24);
        return `${safeLabel}_${opaque}`;
      },
    },
  };
}
