import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { ASSIST_SYSTEM } from "../domain/assist.js";
import type { WritingModel, WritingResult } from "../application/assist-service.js";

const Suggestions = z.object({ suggestions: z.array(z.string()) });

/**
 * Writing assist through Claude (Anthropic's Messages API). Only the author's text, the brand name and
 * the task are sent: never contacts or their data. Used only when AI_PROVIDER=anthropic.
 */
export class ClaudeWriter implements WritingModel {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(opts: { apiKey: string; model: string }) {
    this.client = new Anthropic({ apiKey: opts.apiKey, timeout: 30_000, maxRetries: 1 });
    this.model = opts.model;
  }

  async suggest(prompt: string): Promise<WritingResult> {
    try {
      const response = await this.client.messages.parse({
        model: this.model,
        max_tokens: 4000,
        output_config: { effort: "low", format: zodOutputFormat(Suggestions) },
        system: [{ type: "text", text: ASSIST_SYSTEM, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: prompt }],
      });
      if (response.stop_reason === "refusal") return { status: "declined" };
      if (!response.parsed_output) return { status: "failed" };
      return { status: "ok", suggestions: response.parsed_output.suggestions };
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) return { status: "busy" };
      if (err instanceof Anthropic.APIError) return { status: "failed" };
      throw err;
    }
  }
}
