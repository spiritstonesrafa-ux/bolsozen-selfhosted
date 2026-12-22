export const MAX_MESSAGES = 50;
export const MAX_MESSAGE_CHARS = 10_000;
export const MAX_TOTAL_MESSAGE_CHARS = 50_000;
export const RATE_LIMIT_MAX_REQUESTS = 30;
export const RATE_LIMIT_WINDOW_MS = 60_000;

export type ChatMessageInput = {
  id?: string;
  role: "user" | "assistant";
  parts: Array<{ type?: unknown; text?: unknown }>;
  metadata?: unknown;
};
export type ChatValidationResult =
  { ok: true; messages: ChatMessageInput[] } | { ok: false; reason: string; status: 400 | 413 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateChatBody(body: unknown): ChatValidationResult {
  const rawMessages = isRecord(body) ? body["messages"] : undefined;
  if (!Array.isArray(rawMessages))
    return { ok: false, reason: "Mensagens inválidas.", status: 400 };
  if (rawMessages.length === 0)
    return { ok: false, reason: "Envie pelo menos uma mensagem.", status: 400 };
  if (rawMessages.length > MAX_MESSAGES)
    return { ok: false, reason: "Quantidade de mensagens excede o limite.", status: 413 };
  let totalChars = 0;
  const messages: ChatMessageInput[] = [];
  for (const message of rawMessages) {
    if (!isRecord(message) || (message["role"] !== "user" && message["role"] !== "assistant"))
      return { ok: false, reason: "Mensagem inválida.", status: 400 };
    const rawParts = message["parts"];
    if (!Array.isArray(rawParts) || rawParts.length === 0)
      return { ok: false, reason: "Partes da mensagem inválidas.", status: 400 };
    const parts = rawParts as Array<{ type?: unknown; text?: unknown }>;
    let messageChars = 0;
    for (const part of parts) {
      if (!isRecord(part)) return { ok: false, reason: "Parte da mensagem inválida.", status: 400 };
      if (part["type"] === "text") {
        if (typeof part["text"] !== "string")
          return { ok: false, reason: "Conteúdo da mensagem inválido.", status: 400 };
        messageChars += part["text"].length;
      }
    }
    if (messageChars > MAX_MESSAGE_CHARS)
      return { ok: false, reason: "Mensagem excede o limite de tamanho.", status: 413 };
    totalChars += messageChars;
    const id = message["id"];
    if (id !== undefined && (typeof id !== "string" || !id.trim() || id.length > 160))
      return { ok: false, reason: "Identificador de mensagem inválido.", status: 400 };
    messages.push({
      ...(typeof id === "string" ? { id } : {}),
      role: message["role"] as "user" | "assistant",
      parts,
      metadata: message["metadata"],
    });
  }
  if (totalChars > MAX_TOTAL_MESSAGE_CHARS)
    return { ok: false, reason: "Conteúdo total excede o limite.", status: 413 };
  const hasUsefulText = messages.some((message) =>
    message.parts.some(
      (part) => part.type === "text" && typeof part.text === "string" && part.text.trim(),
    ),
  );
  if (!hasUsefulText) return { ok: false, reason: "Envie uma mensagem com conteúdo.", status: 400 };
  return { ok: true, messages };
}

type RateState = { windowStart: number; count: number };
export class ChatRateLimiter {
  private readonly states = new Map<string, RateState>();
  constructor(
    private readonly maxRequests = RATE_LIMIT_MAX_REQUESTS,
    private readonly windowMs = RATE_LIMIT_WINDOW_MS,
  ) {}
  check(userId: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    for (const [key, state] of this.states) {
      if (now - state.windowStart >= this.windowMs) this.states.delete(key);
    }
    const current = this.states.get(userId);
    if (!current || now - current.windowStart >= this.windowMs) {
      this.states.set(userId, { windowStart: now, count: 1 });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (current.count >= this.maxRequests)
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((current.windowStart + this.windowMs - now) / 1000),
        ),
      };
    current.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }
  size(): number {
    return this.states.size;
  }
}
// Process-local, single-instance limiter; replicas do not share this state.
export const chatRateLimiter = new ChatRateLimiter();
