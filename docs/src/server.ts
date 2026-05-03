import { createGroq } from "@ai-sdk/groq";
import { routeAgentRequest, callable } from "agents";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { convertToModelMessages, streamText } from "ai";

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/** Hard cap on chars injected into the system prompt. Prevents silent context overflow. */
const MAX_CONTEXT_CHARS = 12_000;

/** Max docs fetched for context injection. Older docs beyond this are ignored. */
const MAX_DOCS_FOR_CONTEXT = 30;

/** Max title length stored in DB. Truncate on write. */
const MAX_TITLE_CHARS = 120;

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface DocRow {
  id: number;
  title: string;
  content: string;
  created_at: string;
}

export interface DocPreview {
  id: number;
  title: string;
  preview: string;
  char_count: number;
  created_at: string;
}

export interface StoreResult {
  success: boolean;
  id?: number;
  error?: string;
}

export interface DeleteResult {
  success: boolean;
  error?: string;
}

export interface ClearResult {
  success: boolean;
  count: number;
  error?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Agent
// ─────────────────────────────────────────────────────────────────────────────

export class ChatAgent extends AIChatAgent<Env> {
  /**
   * Keep conversation history bounded. Tool calls are gone — no need to
   * store multi-part tool call/result pairs, so 50 plain messages is enough.
   */
  maxPersistedMessages = 50;

  onStart() {
    // Base table — matches the original schema so existing data is preserved.
    this.sql`
      CREATE TABLE IF NOT EXISTS documentation (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        content TEXT    NOT NULL
      )
    `;

    // Additive migrations. ALTER TABLE ADD COLUMN fails if the column already
    // exists, so each attempt is wrapped in try/catch. This pattern is safe to
    // run on every startup: it's a no-op on a fully-migrated table.
    const migrations = [
      "ALTER TABLE documentation ADD COLUMN title TEXT NOT NULL DEFAULT \'Untitled\'",
      "ALTER TABLE documentation ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime(\'now\'))",
    ];
    for (const sql of migrations) {
      try {
        // The tagged-template sql helper only accepts template literals, so we
        // call it with a synthetic TemplateStringsArray for raw DDL strings.
        (this.sql as unknown as (s: TemplateStringsArray) => void)(
          Object.assign([sql], { raw: [sql] }) as TemplateStringsArray
        );
      } catch {
        // Column already exists — safe to ignore.
      }
    }
  }

  // ── RPC methods ─────────────────────────────────────────────────────────────
  //
  // These are called DIRECTLY from the UI via agent.stub.methodName().
  // They bypass the LLM entirely. This is the key architectural decision:
  // CRUD operations are deterministic by nature — they should never go
  // through a language model.

  @callable()
  async storeDocument(title: string, content: string): Promise<StoreResult> {
    if (!content?.trim()) {
      return { success: false, error: "Content cannot be empty." };
    }

    const safeTitle = (title?.trim() || "Untitled").slice(0, MAX_TITLE_CHARS);
    const safeContent = content.trim();

    try {
      this.sql`
        INSERT INTO documentation (title, content)
        VALUES (${safeTitle}, ${safeContent})
      `;
      const rows = Array.from(
        this.sql<{ id: number }>`SELECT last_insert_rowid() AS id`
      );
      return { success: true, id: rows[0]?.id };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[ChatAgent.storeDocument]", msg);
      return { success: false, error: msg };
    }
  }

  @callable()
  async listDocuments(): Promise<DocPreview[]> {
    try {
      return Array.from(
        this.sql<DocPreview>`
          SELECT
            id,
            title,
            substr(content, 1, 160) AS preview,
            length(content) AS char_count,
            created_at
          FROM documentation
          ORDER BY created_at DESC
          LIMIT 50
        `
      );
    } catch (e) {
      console.error("[ChatAgent.listDocuments]", e);
      return [];
    }
  }

  @callable()
  async getDocument(id: number): Promise<DocRow | null> {
    try {
      const rows = Array.from(
        this.sql<DocRow>`
          SELECT id, title, content, created_at
          FROM documentation
          WHERE id = ${id}
        `
      );
      return rows[0] ?? null;
    } catch (e) {
      console.error("[ChatAgent.getDocument]", e);
      return null;
    }
  }

  @callable()
  async deleteDocument(id: number): Promise<DeleteResult> {
    if (!Number.isInteger(id) || id <= 0) {
      return { success: false, error: "Invalid document ID." };
    }
    try {
      this.sql`DELETE FROM documentation WHERE id = ${id}`;
      return { success: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[ChatAgent.deleteDocument]", msg);
      return { success: false, error: msg };
    }
  }

  @callable()
  async clearDocuments(): Promise<ClearResult> {
    try {
      const countRows = Array.from(
        this.sql<{ c: number }>`SELECT COUNT(*) AS c FROM documentation`
      );
      const count = countRows[0]?.c ?? 0;
      this.sql`DELETE FROM documentation`;
      return { success: true, count };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[ChatAgent.clearDocuments]", msg);
      return { success: false, count: 0, error: msg };
    }
  }

  // ── Chat handler ─────────────────────────────────────────────────────────────
  //
  // The LLM's only job is to answer questions using the stored documentation
  // as context. No tools, no side effects, no CRUD operations.
  //
  // Why no tools here?
  //   - Tools introduce non-determinism. The LLM decides when to call them
  //     and with what arguments. This is the root cause of the inconsistency
  //     in the original system.
  //   - All operations that were previously tools are now RPC methods called
  //     directly by the UI with zero LLM involvement.
  //   - The only "action" the LLM needs to take is generating text. One pass,
  //     one result, predictable output.

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    const groqApiKey = this.env.GROQ_API_KEY;
    if (!groqApiKey) {
      throw new Error("GROQ_API_KEY environment variable is not set.");
    }

    const groq = createGroq({ apiKey: groqApiKey });

    // Fetch full content for context (separate from listDocuments which only
    // returns previews). Uses a char budget to stay within context limits.
    const docs = Array.from(
      this.sql<DocRow>`
        SELECT id, title, content, created_at
        FROM documentation
        ORDER BY created_at DESC
        LIMIT ${MAX_DOCS_FOR_CONTEXT}
      `
    );

    const docsContext = buildDocContext(docs, MAX_CONTEXT_CHARS);

    const result = streamText({
      // llama-3.3-70b-versatile is significantly more reliable for
      // instruction following than llama-3.1-8b-instant, which is
      // optimised for speed at the expense of precision.
      model: groq("llama-3.3-70b-versatile"),
      system: buildSystemPrompt(docsContext),
      messages: await convertToModelMessages(this.messages),
      abortSignal: options?.abortSignal,
      // No tools. No stopWhen. Single-pass generation — fully deterministic
      // given the same input. If you need tools in the future, add them here
      // with explicit guardrails, not prompt-only restrictions.
    });

    return result.toUIMessageStreamResponse();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build documentation context for system prompt injection.
 *
 * Applies a char budget: stops adding docs once MAX_CONTEXT_CHARS is reached,
 * and truncates the last doc if it partially fits. This prevents silent context
 * overflow — the original system had no such limit.
 */
function buildDocContext(docs: DocRow[], maxChars: number): string {
  if (!docs.length) return "";

  const parts: string[] = [];
  let total = 0;

  for (const doc of docs) {
    const entry = `### ${doc.title}\n\n${doc.content}`;
    const remaining = maxChars - total;

    if (remaining <= 0) break;

    if (entry.length > remaining) {
      // Truncate rather than skip entirely — partial context is better than
      // silently dropping a document the user just stored.
      parts.push(entry.slice(0, remaining) + "\n\n[...truncated — document too large]");
      break;
    }

    parts.push(entry);
    total += entry.length + 2; // +2 for the separator below
  }

  if (!parts.length) return "";

  return `\n\n<documentation>\n${parts.join("\n\n---\n\n")}\n</documentation>`;
}

/**
 * Build system prompt. The tone adapts based on whether documentation exists.
 * This avoids confusing "No documentation stored yet" responses when the user
 * is just having a conversation.
 */
function buildSystemPrompt(docsContext: string): string {
  const hasDocs = docsContext.length > 0;

  const docInstructions = hasDocs
    ? `Answer questions using the provided documentation. Reference specific sections when relevant. If the answer is not covered by the documentation, say so clearly rather than speculating.`
    : `No documentation has been stored yet. You can let the user know they can add documentation using the panel in the interface. You can still help with general questions.`;

  return `You are a precise technical documentation assistant.

${docInstructions}

Guidelines:
- Be concise and accurate
- Use markdown for code blocks, lists, and structure
- Never fabricate information not present in the provided documentation
- When referencing documentation, name the section
- Do not offer to "store", "save", or "remember" anything — document management is handled separately by the user${docsContext}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Worker entry point
// ─────────────────────────────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env) {
    return (
      (await routeAgentRequest(request, env)) ??
      new Response("Not found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;