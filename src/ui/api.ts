import { asRecord, pick, text, type JsonRecord } from "./model";

const configuredBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
const csrfKeys = { host: "elephant-host-csrf", player: "elephant-player-csrf" } as const;

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function apiUrl(path: string): string {
  return `${configuredBase}${path}`;
}

function rememberCsrf(role: "host" | "player", response: Response, body: unknown): void {
  const record = asRecord(body);
  const token = response.headers.get("X-CSRF-Token") ?? text(pick(record, "csrfToken", "csrf"));
  if (token) localStorage.setItem(csrfKeys[role], token);
}

export async function apiRequest<T = JsonRecord>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    role?: "host" | "player";
    signal?: AbortSignal;
    headers?: HeadersInit;
  } = {},
): Promise<T> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const role = options.role;
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !(options.body instanceof Blob) && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (role && method !== "GET" && method !== "HEAD") {
    const csrf = localStorage.getItem(csrfKeys[role]);
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }
  const response = await fetch(apiUrl(path), {
    method,
    credentials: "include",
    headers,
    signal: options.signal,
    body:
      options.body === undefined
        ? undefined
        : options.body instanceof Blob || options.body instanceof FormData
          ? options.body
          : JSON.stringify(options.body),
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body = response.status === 204
    ? undefined
    : contentType.includes("application/json")
      ? await response.json()
      : await response.text();
  if (role) rememberCsrf(role, response, body);
  if (!response.ok) {
    const problem = asRecord(body);
    throw new ApiError(
      text(pick(problem, "message", "error", "detail"), `Request failed (${response.status})`),
      response.status,
      text(pick(problem, "code")) || undefined,
    );
  }
  return body as T;
}

export function commandId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure browser randomness is unavailable.");
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

export function clearCsrf(role: "host" | "player"): void {
  localStorage.removeItem(csrfKeys[role]);
}

export function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
