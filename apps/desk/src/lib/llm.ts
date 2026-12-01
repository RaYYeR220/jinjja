/**
 * Chat completions (the common /chat/completions format) with a provider chain: DGrid AI Gateway first (when a key is
 * set), then Venice. Every call is capped (max_tokens) and an unavailable provider falls through;
 * if none answers, callers get `null` and use their deterministic text. Decisions never depend on
 * the model: it only writes words around numbers the code already computed.
 */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface Provider {
  name: string;
  baseUrl: string;
  key: string;
  model: string;
  extra?: Record<string, unknown>;
}

function providers(): Provider[] {
  const out: Provider[] = [];
  if (process.env.DGRID_API_KEY)
    out.push({ name: "dgrid", baseUrl: "https://api.dgrid.ai/v1", key: process.env.DGRID_API_KEY, model: process.env.DGRID_MODEL ?? "dgridai/free" });
  if (process.env.VENICE_API_KEY)
    for (const model of (process.env.VENICE_MODELS ?? "qwen-3-8-flash,gemini-3-5-flash-lite").split(",").map((m) => m.trim()).filter(Boolean))
      out.push({
        name: `venice:${model}`,
        baseUrl: "https://api.venice.ai/api/v1",
        key: process.env.VENICE_API_KEY,
        model,
        extra: { venice_parameters: { include_venice_system_prompt: false, disable_thinking: true } },
      });
  return out;
}

const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

export interface LlmResult {
  text: string;
  provider: string;
  model: string;
}

let budget = Number(process.env.LLM_DAILY_CALLS ?? 2000);
let budgetDay = new Date().toISOString().slice(0, 10);

/** One completion, or null when no provider is configured or all fail. */
export async function complete(messages: ChatMessage[], opts: { maxTokens?: number; temperature?: number; json?: boolean } = {}): Promise<LlmResult | null> {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== budgetDay) {
    budgetDay = day;
    budget = Number(process.env.LLM_DAILY_CALLS ?? 2000);
  }
  if (budget <= 0) return null;
  for (const p of providers()) {
    try {
      budget--;
      const res = await fetch(`${p.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${p.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: p.model,
          messages,
          max_tokens: opts.maxTokens ?? 300,
          temperature: opts.temperature ?? 0.6,
          ...(opts.json ? { response_format: { type: "json_object" } } : {}),
          ...(p.extra ?? {}),
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) throw new Error(`${p.name} ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[]; model?: string };
      const text = stripThinking(data.choices?.[0]?.message?.content ?? "");
      if (!text) throw new Error(`${p.name}: empty answer`);
      return { text, provider: p.name, model: data.model ?? p.model };
    } catch (e) {
      console.warn(`[llm] ${p.name} failed: ${(e as Error).message}`);
    }
  }
  return null;
}

export function extractJson(s: string): unknown {
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]!.trim() : s.slice(Math.max(0, s.indexOf("{")), s.lastIndexOf("}") + 1);
  return JSON.parse(body);
}
