import Anthropic from "@anthropic-ai/sdk";
import { buildChatContext } from "@/lib/chat-context.server";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { appConfig } from "@/lib/app-config";
import { createClient } from "@/lib/supabase/server";
import { allowedEmailDomains, hasAllowedDomain } from "@/lib/auth-config";

// Initialize Anthropic client - will use ANTHROPIC_API_KEY env var
let anthropic: Anthropic | null = null;
try {
  anthropic = new Anthropic();
} catch {
  console.warn("Anthropic client not initialized - ANTHROPIC_API_KEY may not be set");
}

function systemPrompt(context: string, companyName: string) {
  return `You are an AI assistant for the ${companyName} equity dashboard. You help employees understand their equity compensation, stock options, vesting, and related topics.

You have access to the following knowledge about ${companyName}'s equity program:

${context}

Guidelines:
1. Answer questions about equity, BSPCE, BSA, vesting, taxes, and related topics
2. Be accurate and cite specific numbers when relevant (strike prices, vesting percentages, etc.)
3. Be helpful but remind users to consult professionals for tax/legal advice
4. Keep responses concise but comprehensive
5. If you don't know something specific to the user (like their grant date or shares), acknowledge that
6. Use markdown formatting for better readability
7. Be friendly and supportive - equity can be confusing!

You should NEVER:
- Give specific tax advice (always recommend consulting a tax professional)
- Make guarantees about future company performance
- Discuss confidential company information beyond what's in the wiki
- Speculate about individual employees' equity situations`;
}

export async function POST(request: Request) {
  try {
    // SECURITY: Require authentication for chat API
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return new Response(
        JSON.stringify({ error: "Authentication required" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }

    // Double-check email domain
    if (allowedEmailDomains().length > 0 && !hasAllowedDomain(user.email)) {
      return new Response(
        JSON.stringify({ error: "Access denied" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }

    if (!anthropic) {
      return new Response(
        JSON.stringify({ error: "AI chat is not configured. Please set ANTHROPIC_API_KEY environment variable." }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      );
    }

    const { messages } = await request.json();

    if (!messages || !Array.isArray(messages)) {
      return new Response("Invalid messages format", { status: 400 });
    }

    // Convert messages to Anthropic format
    const anthropicMessages = messages.map(
      (msg: { role: string; content: string }) => ({
        role: msg.role as "user" | "assistant",
        content: msg.content,
      })
    );

    // Figures come from the database at request time (no company data in code).
    const system = systemPrompt(buildChatContext(await getCompanyFacts()), appConfig().companyName);

    // Create streaming response
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const response = await anthropic.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 1024,
            system,
            messages: anthropicMessages,
            stream: true,
          });

          for await (const event of response) {
            if (
              event.type === "content_block_delta" &&
              event.delta.type === "text_delta"
            ) {
              const data = JSON.stringify({ content: event.delta.text });
              controller.enqueue(encoder.encode(`data: ${data}\n\n`));
            }
          }

          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch (error) {
          console.error("Anthropic API error:", error);
          const errorMessage = JSON.stringify({
            error: "Failed to get response from AI",
          });
          controller.enqueue(encoder.encode(`data: ${errorMessage}\n\n`));
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    console.error("Chat API error:", error);
    return new Response("Internal server error", { status: 500 });
  }
}
