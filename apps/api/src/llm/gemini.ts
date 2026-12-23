import type { Buffer } from "node:buffer";

export type GeminiCallStage = "request" | "response" | "parse";

export class GeminiCallError extends Error {
  readonly stage: GeminiCallStage;

  constructor(stage: GeminiCallStage, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "GeminiCallError";
    this.stage = stage;
  }
}

export const GEMINI_THINKING_LEVELS = ["low", "medium", "high", "xhigh"] as const;

export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

export interface GeminiGenerateOptions {
  /** Reasoning effort for the model. Defaults to "high", the model's own default. */
  thinkingLevel?: GeminiThinkingLevel;
}

/**
 * Calls Google Gemini's native generateContent endpoint with optional inline
 * audio (base64). Used for the "single-API multimodal" approach where a
 * WhatsApp .ogg/.opus voice note is sent directly to Gemini instead of being
 * transcribed by a separate STT service.
 *
 * Returns the model's text output.
 */
export async function geminiGenerate(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userParts: Array<{ text?: string; audio?: { data: Buffer; mimeType: string } }>,
  options: GeminiGenerateOptions = {},
): Promise<string> {
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY (CHAT_API_KEY) is required for multimodal calls");
  }

  const parts: Array<Record<string, unknown>> = [];
  for (const p of userParts) {
    if (p.audio) {
      parts.push({
        inlineData: {
          mimeType: p.audio.mimeType,
          data: p.audio.data.toString("base64"),
        },
      });
    }
    if (p.text) {
      parts.push({ text: p.text });
    }
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts }],
        generationConfig: { temperature: 0, thinking_level: options.thinkingLevel ?? "high" },
      }),
    });
  } catch (cause) {
    throw new GeminiCallError("request", "Gemini request failed", { cause });
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new GeminiCallError(
      "response",
      `Gemini failed: ${response.status} ${body.slice(0, 300)}`.trim(),
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch (cause) {
    throw new GeminiCallError("response", "Gemini response body was not valid JSON", { cause });
  }

  if (!data || typeof data !== "object") {
    throw new GeminiCallError("parse", "Gemini returned an unexpected payload");
  }

  const candidates = (data as { candidates?: unknown }).candidates;
  const firstCandidate = Array.isArray(candidates) ? candidates[0] : undefined;
  const contentParts =
    firstCandidate && typeof firstCandidate === "object"
      ? (firstCandidate as { content?: { parts?: unknown } }).content?.parts
      : undefined;

  if (contentParts != null && !Array.isArray(contentParts)) {
    throw new GeminiCallError("parse", "Gemini returned malformed content parts");
  }

  return (contentParts ?? [])
    .map((part: unknown) => {
      const text = part && typeof part === "object" ? (part as { text?: unknown }).text : undefined;
      return text == null ? "" : String(text);
    })
    .join("");
}

/**
 * Convenience: transcribe an audio buffer to text using Gemini.
 */
export async function geminiTranscribe(
  apiKey: string,
  model: string,
  audio: Buffer,
  mimeType: string,
  options: GeminiGenerateOptions = {},
): Promise<string> {
  return geminiGenerate(
    apiKey,
    model,
    "Transcribí el audio a texto en español. Devolvé SOLO el texto transcrito, sin comentarios.",
    [{ audio: { data: audio, mimeType } }],
    options,
  );
}
