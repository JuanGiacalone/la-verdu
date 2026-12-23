import { eq } from "drizzle-orm";
import type { WhatsAppChannel } from "../channels/whatsapp.js";
import type { Database } from "../db/client.js";
import * as schema from "../db/schema.js";
import { recordDiagnostic } from "../diagnostics.js";
import { type GeminiThinkingLevel, geminiTranscribe } from "../llm/gemini.js";

export const MAX_AUDIO_DURATION_SECONDS = 120;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const AUDIO_DOWNLOAD_TIMEOUT_MS = 15_000;

const SUPPORTED_MIME_TYPES = new Set([
  "audio/aac",
  "audio/amr",
  "audio/flac",
  "audio/mp3",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/opus",
  "audio/wav",
  "audio/wave",
  "audio/webm",
  "audio/x-m4a",
  "audio/x-wav",
]);

export interface WhatsAppAudioMetadata {
  readonly mimeType?: string;
  readonly durationSeconds?: number;
  readonly fileSizeBytes?: number;
}

export interface AudioTranscriptionDeps {
  readonly database: Database;
  readonly channel: WhatsAppChannel;
  readonly llmApiKey: string;
  readonly llmModel: string;
  readonly llmThinkingLevel?: GeminiThinkingLevel;
  readonly downloadTimeoutMs?: number;
}

export type AudioFailureReason =
  | "invalid_metadata"
  | "unsupported_mime"
  | "invalid_duration"
  | "duration_exceeded"
  | "invalid_file_size"
  | "audio_too_large"
  | "empty_audio"
  | "download_timeout"
  | "download_failed"
  | "transcription_failed"
  | "empty_transcript"
  | "persistence_failed";

export class AudioTranscriptionError extends Error {
  constructor(readonly reason: AudioFailureReason) {
    super(`WhatsApp audio transcription failed: ${reason}`);
    this.name = "AudioTranscriptionError";
  }
}

// app.ts already routes the stable wa_message_id to both handlers. Keeping the
// short-lived webhook metadata here lets those handlers validate the real audio
// without widening their public call signatures or persisting provider metadata.
const inboundAudioMetadata = new Map<string, WhatsAppAudioMetadata>();

export function registerWhatsAppAudioMetadata(
  waMessageId: string,
  metadata: WhatsAppAudioMetadata,
): void {
  inboundAudioMetadata.set(waMessageId, metadata);
}

export function releaseWhatsAppAudioMetadata(waMessageId: string): void {
  inboundAudioMetadata.delete(waMessageId);
}

function normalizeMimeType(mimeType: string | undefined): string {
  return (mimeType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

async function recordAudioDiagnostic(
  database: Database,
  waMessageId: string,
  action: "AI_AUDIO_TRANSCRIBED" | "AI_AUDIO_TRANSCRIPTION_ERROR",
  details: Record<string, unknown>,
): Promise<void> {
  try {
    await recordDiagnostic(database, {
      action,
      entity: "message",
      entityId: waMessageId,
      details: { source: "audio", ...details },
    });
  } catch {
    // Diagnostics must not turn a usable transcript into a failed customer message.
  }
}

/** Downloads, validates, transcribes, and persists one inbound WhatsApp audio. */
export async function transcribeWhatsAppAudio(
  deps: AudioTranscriptionDeps,
  input: { readonly waMessageId: string; readonly mediaId: string },
): Promise<string> {
  const metadata = inboundAudioMetadata.get(input.waMessageId);

  try {
    if (!metadata) throw new AudioTranscriptionError("invalid_metadata");

    const mimeType = normalizeMimeType(metadata.mimeType);
    if (!SUPPORTED_MIME_TYPES.has(mimeType)) {
      throw new AudioTranscriptionError("unsupported_mime");
    }
    if (
      typeof metadata.durationSeconds !== "number" ||
      !Number.isFinite(metadata.durationSeconds) ||
      metadata.durationSeconds < 0
    ) {
      throw new AudioTranscriptionError("invalid_duration");
    }
    if (metadata.durationSeconds > MAX_AUDIO_DURATION_SECONDS) {
      throw new AudioTranscriptionError("duration_exceeded");
    }
    if (
      metadata.fileSizeBytes !== undefined &&
      (!Number.isFinite(metadata.fileSizeBytes) || metadata.fileSizeBytes < 0)
    ) {
      throw new AudioTranscriptionError("invalid_file_size");
    }
    if (metadata.fileSizeBytes !== undefined && metadata.fileSizeBytes > MAX_AUDIO_BYTES) {
      throw new AudioTranscriptionError("audio_too_large");
    }

    const controller = new AbortController();
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let audio: Buffer;
    try {
      const download = deps.channel.downloadMedia(input.mediaId, {
        signal: controller.signal,
        maxBytes: MAX_AUDIO_BYTES,
        expectedMimeType: mimeType,
      });
      audio = await new Promise<Buffer>((resolve, reject) => {
        timeout = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new AudioTranscriptionError("download_timeout"));
        }, deps.downloadTimeoutMs ?? AUDIO_DOWNLOAD_TIMEOUT_MS);
        download.then(resolve, reject);
      });
    } catch (error) {
      if (error instanceof AudioTranscriptionError) throw error;
      throw new AudioTranscriptionError(
        timedOut || controller.signal.aborted ? "download_timeout" : "download_failed",
      );
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }

    if (audio.length === 0) throw new AudioTranscriptionError("empty_audio");
    if (audio.length > MAX_AUDIO_BYTES) throw new AudioTranscriptionError("audio_too_large");

    let transcript: string;
    try {
      transcript = (
        await geminiTranscribe(deps.llmApiKey, deps.llmModel, audio, mimeType, {
          thinkingLevel: deps.llmThinkingLevel,
        })
      ).trim();
    } catch {
      throw new AudioTranscriptionError("transcription_failed");
    }
    if (!transcript) throw new AudioTranscriptionError("empty_transcript");

    try {
      const persisted = await deps.database
        .update(schema.message)
        .set({ transcript })
        .where(eq(schema.message.waMessageId, input.waMessageId))
        .returning({ id: schema.message.id });
      if (persisted.length === 0) throw new AudioTranscriptionError("persistence_failed");
    } catch (error) {
      if (error instanceof AudioTranscriptionError) throw error;
      throw new AudioTranscriptionError("persistence_failed");
    }

    await recordAudioDiagnostic(deps.database, input.waMessageId, "AI_AUDIO_TRANSCRIBED", {
      mimeType,
      durationSeconds: metadata.durationSeconds,
      byteCount: audio.length,
    });
    return transcript;
  } catch (error) {
    const failure =
      error instanceof AudioTranscriptionError
        ? error
        : new AudioTranscriptionError("transcription_failed");
    await recordAudioDiagnostic(deps.database, input.waMessageId, "AI_AUDIO_TRANSCRIPTION_ERROR", {
      reason: failure.reason,
    });
    throw failure;
  }
}
