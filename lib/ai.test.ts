import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiCostLabel } from "@/components/AiInsightCard";
import { aiSettingsView, buildAiSummary, getAiConfig, latestAiInsight, requestAiInsight, saveAiSettings, type AiClient } from "./ai";
import { isEncrypted } from "./auth/crypto";
import { adjustBalance, createAccount } from "./data/accounts";
import { loadFinanceData } from "./data/load";
import { createTransaction } from "./data/transactions";
import { createDb, type Db } from "./db";
import { migrateDb } from "./db/migrate";
import { settings } from "./db/schema";
import { seedDefaults } from "./db/seed";
import { computeSnapshot } from "./finance";

let db: Db;

const goodText = JSON.stringify({
  ringkasan: "Pengeluaran bulan ini terkendali.",
  saran: [{ judul: "Tambah dana darurat", detail: "Sisihkan Rp 500.000 ke Darurat.", prioritas: "tinggi" }],
});
const reply = (over: Record<string, unknown> = {}) => ({
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  content: [{ type: "text", text: goodText }],
  usage: { input_tokens: 900, output_tokens: 300 },
  ...over,
});
const fakeClient = (impl: () => Promise<unknown>) => {
  const create = vi.fn((_params: Record<string, unknown>) => impl());
  return { client: { beta: { messages: { create } } } as unknown as AiClient, create };
};

beforeEach(() => {
  db = createDb(":memory:");
  migrateDb(db);
  seedDefaults(db);
  const bca = createAccount(db, { name: "BCA Utama", kind: "spending", openingBalance: 5_000_000 });
  const makan = loadFinanceData(db).categories.find((c) => c.name === "Makan")!.id;
  createTransaction(db, { occurredOn: "2026-11-10", type: "expense", amount: 200_000, accountId: bca, categoryId: makan, note: "catatan-rahasia" });
  adjustBalance(db, bca, 4_800_000);
});
afterEach(() => vi.unstubAllEnvs());

describe("AI settings", () => {
  it("prefers settings saved in the app over .env, and never returns the key in the public view", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    expect(getAiConfig(db)).toBeNull();
    saveAiSettings(db, { apiKey: "sk-ant-api03-abcdefghijklmnop1234", model: "claude-haiku-5-5" });
    expect(getAiConfig(db)).toEqual({ apiKey: "sk-ant-api03-abcdefghijklmnop1234", model: "claude-haiku-5-5", baseUrl: null });
    expect(aiSettingsView(db)).toEqual({ keySource: "app", keyHint: "1234", keyUnreadable: false, model: "claude-haiku-5-5", baseUrl: null });
    // Empty key field = keep the saved key; model still changes.
    saveAiSettings(db, { apiKey: "", model: "claude-opus-5-5" });
    expect(getAiConfig(db)?.apiKey).toBe("sk-ant-api03-abcdefghijklmnop1234");
    saveAiSettings(db, { apiKey: null, model: "claude-opus-5-5" });
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-from-env-0000000000009999");
    expect(getAiConfig(db)).toEqual({ apiKey: "sk-ant-from-env-0000000000009999", model: "claude-opus-5-5", baseUrl: null });
    expect(aiSettingsView(db).keySource).toBe("env");
  });

  it("accepts Anthropic-compatible keys, endpoints and model names, but rejects ones that cannot work", () => {
    saveAiSettings(db, { apiKey: "sk-provider-0123456789abcdef", model: "claude-sonnet-4.5", baseUrl: "https://api.example.com/" });
    expect(getAiConfig(db)).toEqual({ apiKey: "sk-provider-0123456789abcdef", model: "claude-sonnet-4.5", baseUrl: "https://api.example.com" });
    expect(() => saveAiSettings(db, { apiKey: "pendek", model: "claude-opus-5-5" })).toThrow("API key tidak valid");
    expect(() => saveAiSettings(db, { apiKey: "", model: "claude-opus-5-5", baseUrl: "http://api.example.com" })).toThrow("Endpoint harus alamat https://");
    expect(() => saveAiSettings(db, { apiKey: "", model: "model dengan spasi" })).toThrow("Nama model tidak valid");
    // Clearing the endpoint goes back to Anthropic.
    saveAiSettings(db, { apiKey: "", model: "claude-opus-5-5", baseUrl: "" });
    expect(getAiConfig(db)?.baseUrl).toBeNull();
  });

  it("sends a compatible endpoint a plain request and reads JSON wrapped in prose", async () => {
    saveAiSettings(db, { apiKey: "sk-provider-0123456789abcdef", model: "claude-sonnet-4.5", baseUrl: "https://api.example.com" });
    const { client, create } = fakeClient(async () => reply({ content: [{ type: "text", text: "Berikut sarannya:\n```json\n" + goodText + "\n```" }] }));
    expect(await requestAiInsight(db, "2026-11", "2026-11-27", client)).toMatchObject({ ok: true });
    const params = create.mock.calls[0][0];
    expect(params).not.toHaveProperty("output_config");
    expect(params).not.toHaveProperty("betas");
    expect(String(params.system)).toContain("HANYA dengan satu objek JSON");
  });

  it("encrypts aiApiKey at rest when SESSION_SECRET is set and still reads legacy plaintext keys", () => {
    vi.stubEnv("SESSION_SECRET", "0123456789abcdef0123456789abcdef");
    saveAiSettings(db, { apiKey: "sk-ant-api03-encrypted-key-9876", model: "claude-sonnet-5-5" });
    const raw = db.select({ key: settings.aiApiKey }).from(settings).where(eq(settings.id, 1)).get()?.key;
    expect(raw).toBeTruthy();
    expect(isEncrypted(raw!)).toBe(true);
    expect(raw).not.toContain("sk-ant-api03-encrypted-key-9876");
    expect(getAiConfig(db)?.apiKey).toBe("sk-ant-api03-encrypted-key-9876");
    expect(aiSettingsView(db).keyHint).toBe("9876");

    // Rotating SESSION_SECRET flags the stored key as unreadable instead of hiding the issue.
    vi.stubEnv("SESSION_SECRET", "fedcba9876543210fedcba9876543210");
    expect(aiSettingsView(db)).toMatchObject({ keySource: null, keyUnreadable: true });

    // Legacy plaintext row stored before encryption was introduced still works.
    db.update(settings).set({ aiApiKey: "sk-ant-legacy-plaintext-4321" }).where(eq(settings.id, 1)).run();
    expect(getAiConfig(db)?.apiKey).toBe("sk-ant-legacy-plaintext-4321");
    expect(aiSettingsView(db)).toMatchObject({ keyHint: "4321", keyUnreadable: false });
  });

  it("derives approximate cost labels from the active model and endpoint", () => {
    expect(aiCostLabel("claude-opus-5-5")).toBe("≈ Rp1.000 per permintaan");
    expect(aiCostLabel("claude-sonnet-5-5")).toBe("≈ Rp500 per permintaan");
    expect(aiCostLabel("claude-haiku-5-5")).toBe("≈ Rp25 per permintaan");
    expect(aiCostLabel("claude-opus-5-5", true)).toBe("claude-opus-5-5");
    expect(aiCostLabel("custom-model-v1")).toBe("custom-model-v1");
  });
});

describe("buildAiSummary", () => {
  it("sends numbers and category names, never notes or account names", () => {
    const json = JSON.stringify(buildAiSummary(computeSnapshot(loadFinanceData(db), "2026-11", "2026-11-27"), []));
    expect(json).not.toContain("catatan-rahasia");
    expect(json).not.toContain("BCA Utama");
    expect(json).toContain("Makan");
    expect(json).toContain("200000");
  });
});

describe("requestAiInsight", () => {
  it("stores and returns a valid answer", async () => {
    const { client } = fakeClient(async () => reply());
    const res = await requestAiInsight(db, "2026-11", "2026-11-27", client);
    expect(res).toMatchObject({ ok: true, insight: { ringkasan: "Pengeluaran bulan ini terkendali.", model: "claude-opus-5-5" } });
    expect(latestAiInsight(db, "2026-11")?.saran).toHaveLength(1);
    expect(latestAiInsight(db, "2026-10")).toBeNull();
  });

  it("explains a refusal", async () => {
    const { client } = fakeClient(async () => reply({ stop_reason: "refusal", content: [] }));
    expect(await requestAiInsight(db, "2026-11", "2026-11-27", client)).toEqual({ ok: false, error: "AI tidak bisa memberi saran untuk data ini." });
  });

  it("rejects an answer that does not match the schema", async () => {
    const { client } = fakeClient(async () => reply({ content: [{ type: "text", text: "{\"halo\":1}" }] }));
    expect(await requestAiInsight(db, "2026-11", "2026-11-27", client)).toEqual({ ok: false, error: "Jawaban AI tidak terbaca, coba lagi." });
  });

  it("reports a failed request without crashing", async () => {
    const { client } = fakeClient(async () => {
      throw new Error("network down");
    });
    expect(await requestAiInsight(db, "2026-11", "2026-11-27", client)).toEqual({ ok: false, error: "Gagal menghubungi AI, coba lagi nanti." });
    expect(latestAiInsight(db, "2026-11")).toBeNull();
  });

  it("asks for server-side fallbacks on Opus but not on Haiku", async () => {
    vi.stubEnv("AI_MODEL", "claude-opus-5-5");
    const opus = fakeClient(async () => reply());
    await requestAiInsight(db, "2026-11", "2026-11-27", opus.client);
    expect(opus.create.mock.calls[0][0]).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });

    vi.stubEnv("AI_MODEL", "claude-haiku-5-5");
    const haiku = fakeClient(async () => reply({ model: "claude-haiku-5-5" }));
    await requestAiInsight(db, "2026-11", "2026-11-27", haiku.client);
    const params = haiku.create.mock.calls[0][0];
    expect(params.model).toBe("claude-haiku-5-5");
    expect(params).not.toHaveProperty("fallbacks");
  });
});
