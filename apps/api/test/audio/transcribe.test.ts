import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_DOWNLOAD_TIMEOUT_MS,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_DURATION_SECONDS,
  registerWhatsAppAudioMetadata,
  releaseWhatsAppAudioMetadata,
  transcribeWhatsAppAudio,
} from "../../src/audio/transcribe.js";
import type { WhatsAppChannel } from "../../src/channels/whatsapp.js";
import type { Database } from "../../src/db/client.js";
import { geminiTranscribe } from "../../src/llm/gemini.js";

vi.mock("../../src/llm/gemini.js", () => ({ geminiTranscribe: vi.fn() }));

interface AuditRow {
  readonly action: string;
  readonly entity: string;
  readonly entityId?: string;
  readonly afterJson: Record<string, unknown>;
}

function databaseDouble() {
  const transcripts: unknown[] = [];
  const audits: AuditRow[] = [];
  const database = {
    update: () => ({
      set: (values: unknown) => {
        transcripts.push(values);
        return {
          where: () => {
            const execute = async () => [{ id: "message-1" }];
            return Object.assign(execute(), { returning: execute });
          },
        };
      },
    }),
    insert: () => ({
      values: async (values: AuditRow) => {
        audits.push(values);
      },
    }),
  } as unknown as Database;
  return { database, transcripts, audits };
}

function channelDouble(bytes: Buffer = Buffer.from("opus-audio")) {
  const downloadMedia = vi.fn(async () => bytes);
  const channel = { downloadMedia } as unknown as WhatsAppChannel;
  return { channel, downloadMedia };
}

function deps(
  database: Database,
  channel: WhatsAppChannel,
  downloadTimeoutMs = AUDIO_DOWNLOAD_TIMEOUT_MS,
) {
  return {
    database,
    channel,
    llmApiKey: "secret-key",
    llmModel: "gemini-test",
    llmThinkingLevel: "high" as const,
    downloadTimeoutMs,
  };
}

function register(overrides: Record<string, unknown> = {}) {
  registerWhatsAppAudioMetadata("wa-audio-1", {
    mimeType: "audio/ogg; codecs=opus",
    durationSeconds: 2,
    fileSizeBytes: 10,
    ...overrides,
  });
}

const input = { waMessageId: "wa-audio-1", mediaId: "media-1" };

beforeEach(() => {
  vi.mocked(geminiTranscribe).mockResolvedValue("dos pepinos");
});

afterEach(() => {
  releaseWhatsAppAudioMetadata("wa-audio-1");
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("WhatsApp audio transcription", () => {
  it("downloads once, transcribes once with Gemini, and persists only the transcript", async () => {
    register({ durationSeconds: MAX_AUDIO_DURATION_SECONDS });
    const store = databaseDouble();
    const { channel, downloadMedia } = channelDouble();

    await expect(transcribeWhatsAppAudio(deps(store.database, channel), input)).resolves.toBe(
      "dos pepinos",
    );

    expect(downloadMedia).toHaveBeenCalledTimes(1);
    expect(downloadMedia).toHaveBeenCalledWith(
      "media-1",
      expect.objectContaining({
        maxBytes: MAX_AUDIO_BYTES,
        expectedMimeType: "audio/ogg",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(geminiTranscribe).toHaveBeenCalledTimes(1);
    expect(geminiTranscribe).toHaveBeenCalledWith(
      "secret-key",
      "gemini-test",
      Buffer.from("opus-audio"),
      "audio/ogg",
      { thinkingLevel: "high" },
    );
    expect(store.transcripts).toEqual([{ transcript: "dos pepinos" }]);
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({
      action: "AI_AUDIO_TRANSCRIBED",
      entity: "message",
      entityId: "wa-audio-1",
      afterJson: {
        source: "audio",
        mimeType: "audio/ogg",
        durationSeconds: MAX_AUDIO_DURATION_SECONDS,
        byteCount: 10,
      },
    });
    expect(JSON.stringify(store.audits)).not.toContain("dos pepinos");
    expect(JSON.stringify(store.audits)).not.toContain("opus-audio");
  });

  it.each(["audio/mpeg", "audio/mp4", "audio/wav", "audio/webm"])(
    "accepts the common Gemini audio type %s",
    async (mimeType) => {
      register({ mimeType });
      const store = databaseDouble();
      const { channel } = channelDouble();

      await transcribeWhatsAppAudio(deps(store.database, channel), input);

      expect(geminiTranscribe).toHaveBeenCalledWith(
        "secret-key",
        "gemini-test",
        expect.any(Buffer),
        mimeType,
        { thinkingLevel: "high" },
      );
    },
  );

  it.each([
    { metadata: { mimeType: "text/plain" }, reason: "unsupported_mime" },
    { metadata: { durationSeconds: 121 }, reason: "duration_exceeded" },
    { metadata: { durationSeconds: undefined }, reason: "invalid_duration" },
    { metadata: { fileSizeBytes: MAX_AUDIO_BYTES + 1 }, reason: "audio_too_large" },
  ])("rejects invalid metadata before downloading: $reason", async ({ metadata, reason }) => {
    register(metadata);
    const store = databaseDouble();
    const { channel, downloadMedia } = channelDouble();

    await expect(
      transcribeWhatsAppAudio(deps(store.database, channel), input),
    ).rejects.toMatchObject({ name: "AudioTranscriptionError", reason });

    expect(downloadMedia).not.toHaveBeenCalled();
    expect(geminiTranscribe).not.toHaveBeenCalled();
    expect(store.transcripts).toEqual([]);
    expect(store.audits[0]?.afterJson).toMatchObject({ source: "audio", reason });
  });

  it("rejects downloaded bytes over the cap without calling Gemini", async () => {
    register({ fileSizeBytes: undefined });
    const store = databaseDouble();
    const { channel } = channelDouble(Buffer.alloc(MAX_AUDIO_BYTES + 1, 1));

    await expect(
      transcribeWhatsAppAudio(deps(store.database, channel), input),
    ).rejects.toMatchObject({ reason: "audio_too_large" });

    expect(geminiTranscribe).not.toHaveBeenCalled();
    expect(store.transcripts).toEqual([]);
  });

  it("times out and aborts a stalled download without transcribing", async () => {
    vi.useFakeTimers();
    register();
    const store = databaseDouble();
    let signal: AbortSignal | undefined;
    const downloadMedia = vi.fn(async (_mediaId: string, options?: { signal?: AbortSignal }) => {
      signal = options?.signal;
      return new Promise<Buffer>(() => {});
    });
    const channel = { downloadMedia } as unknown as WhatsAppChannel;

    const result = transcribeWhatsAppAudio(deps(store.database, channel), input);
    const rejection = expect(result).rejects.toMatchObject({ reason: "download_timeout" });
    await vi.advanceTimersByTimeAsync(AUDIO_DOWNLOAD_TIMEOUT_MS);
    await rejection;

    expect(signal?.aborted).toBe(true);
    expect(geminiTranscribe).not.toHaveBeenCalled();
    expect(store.transcripts).toEqual([]);
  });

  it("sanitizes transcription failures and never persists the failed audio content", async () => {
    register();
    const store = databaseDouble();
    const { channel } = channelDouble(Buffer.from("private-audio-bytes"));
    vi.mocked(geminiTranscribe).mockRejectedValue(
      new Error("private-audio-bytes and private transcript must not be logged"),
    );

    await expect(
      transcribeWhatsAppAudio(deps(store.database, channel), input),
    ).rejects.toMatchObject({ reason: "transcription_failed" });

    expect(geminiTranscribe).toHaveBeenCalledTimes(1);
    expect(store.transcripts).toEqual([]);
    expect(store.audits[0]?.afterJson).toEqual({
      source: "audio",
      reason: "transcription_failed",
    });
    expect(JSON.stringify(store.audits)).not.toContain("private-audio-bytes");
    expect(JSON.stringify(store.audits)).not.toContain("private transcript");
  });
});
