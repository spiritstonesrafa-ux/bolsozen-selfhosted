import { createOpenAICompatible, type OpenAICompatibleProvider } from "@ai-sdk/openai-compatible";

const configuredTimeout = Number(process.env["OLLAMA_TIMEOUT_MS"] ?? "30000");
const OLLAMA_TIMEOUT_MS = Number.isFinite(configuredTimeout)
  ? Math.max(5_000, configuredTimeout)
  : 30_000;

async function ollamaFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal;
  try {
    return await fetch(input, { ...init, signal });
  } finally {
    clearTimeout(timer);
  }
}

export type AiProviderName = "lovable" | "ollama";
export type AiProviderMode = "disabled" | AiProviderName;

function getConfiguredMode(): AiProviderMode {
  const value = process.env["AI_PROVIDER"]?.trim().toLowerCase() || "disabled";
  if (value === "disabled") return "disabled";
  if (value !== "lovable" && value !== "ollama") {
    throw new Error("AI_PROVIDER inválido. Use disabled, lovable ou ollama.");
  }
  return value;
}

export function isAiDisabled(): boolean {
  return getConfiguredMode() === "disabled";
}

export type AiProviderConfig = {
  name: AiProviderName;
  model: string;
  provider: OpenAICompatibleProvider;
};

function getProviderName(): AiProviderName {
  const mode = getConfiguredMode();
  if (mode === "disabled") {
    throw new Error("O provider de IA está desativado.");
  }
  return mode;
}

export function createAiProvider(): AiProviderConfig {
  const name = getProviderName();

  if (name === "lovable") {
    const apiKey = process.env["LOVABLE_API_KEY"];
    if (!apiKey) {
      throw new Error("LOVABLE_API_KEY é obrigatória quando AI_PROVIDER=lovable.");
    }

    return {
      name,
      model: "google/gemini-3.6-flash",
      provider: createOpenAICompatible({
        name: "lovable",
        baseURL: "https://ai.gateway.lovable.dev/v1",
        headers: { "Lovable-API-Key": apiKey },
      }),
    };
  }

  const baseURL = (process.env["OLLAMA_BASE_URL"]?.trim() || "http://ollama:11434/v1").replace(
    /\/+$/,
    "",
  );

  try {
    new URL(baseURL);
  } catch {
    throw new Error("OLLAMA_BASE_URL inválida.");
  }

  return {
    name,
    model: process.env["OLLAMA_MODEL"]?.trim() || "qwen2.5:7b-instruct",
    provider: createOpenAICompatible({
      name: "ollama",
      baseURL,
      apiKey: "ollama",
      fetch: ollamaFetch,
    }),
  };
}
