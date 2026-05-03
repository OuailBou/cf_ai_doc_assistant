# AI Prompts Used

This file documents the AI-assisted prompts used during development of cf_ai_doc_assistant,
as required by the Cloudflare assignment guidelines.

---

## 1. Initial customization of the agents-starter

```
I have a Cloudflare agents-starter running. I want to customize it into a technical
documentation assistant called cf_ai_doc_assistant. Change the system prompt so the
agent acts as a technical documentation assistant. Keep all existing functionality.
```

---

## 2. Documentation storage via SQL and Durable Objects

```
Add server-side tools to the ChatAgent in server.ts for managing technical documentation:

- ingestDocumentation: accepts a content string and stores it in the agent's SQL state
  using this.sql (Durable Objects built-in SQLite)
- getDocumentation: retrieves all stored documentation
- clearDocumentation: deletes all stored documentation

Inject the stored documentation automatically into the system prompt context so the
agent can answer questions about it. Keep all existing tools intact.
```

---

## 3. Replace Workers AI with Groq

```
Replace the Workers AI model in server.ts with Groq.
Use the groq provider: import { createGroq } from "@ai-sdk/groq"
Model: llama-3.3-70b-versatile
The API key should be read from env.GROQ_API_KEY.
Keep all existing tools and functionality intact.
```

---

## 4. Remove scheduling tools and simplify

```
Simplify server.ts by removing all tools except ingestDocumentation, getDocumentation,
and clearDocumentation. Remove getSchedulePrompt and scheduleSchema imports and all
scheduling-related code. Update the system prompt to focus purely on being a technical
documentation assistant.
```

---

## 5. Architectural rethink — replace LLM tools with RPC

This was the most significant change. The original tool-based approach had a fundamental
flaw: the LLM was making non-deterministic decisions about when to store, retrieve, and
delete documentation. CRUD operations should never go through a language model.

```
Refactor the ChatAgent architecture completely:

1. Remove all tools from the LLM (ingestDocumentation, getDocumentation, clearDocumentation)
2. Replace them with @callable() RPC methods that the UI calls directly via agent.stub:
   - storeDocument(title: string, content: string): StoreResult
   - listDocuments(): DocPreview[]
   - getDocument(id: number): DocRow | null
   - deleteDocument(id: number): DeleteResult
   - clearDocuments(): ClearResult
3. Add proper TypeScript types for all return values
4. Add a char budget (MAX_CONTEXT_CHARS) to prevent silent context overflow when
   injecting docs into the system prompt
5. The LLM's only job is to answer questions. No tools, no side effects, single-pass
   generation. Fully deterministic given the same input.
6. Add additive SQL migrations on onStart() so the schema evolves without breaking
   existing data.
```

---

## 6. Doc management panel in the UI

```
Replace the quick-action chat buttons with a proper document management panel in app.tsx:

1. Add a "Docs" toggle button in the header that opens a side panel
2. The DocPanel component talks directly to agent.stub RPC methods — no LLM involvement
3. The panel should support:
   - Adding documentation with a title and content textarea
   - Listing stored documents with title, char count, and date
   - Expanding a document to see a preview
   - Deleting individual documents
   - Clearing all documents with a confirmation dialog
4. Use toast notifications for success and error feedback
5. Layout: chat pane on the left, doc panel on the right (w-80), separated by a border
```

---

## 7. System prompt refinement

```
Improve the system prompt in server.ts:

1. Adapt tone based on whether documentation exists or not — avoid confusing
   "no documentation stored" responses when the user is just chatting
2. Add explicit instruction: never offer to "store", "save", or "remember" anything —
   document management is handled separately by the UI
3. Add a buildDocContext() helper that applies a char budget and truncates rather than
   silently dropping documents that exceed the limit
4. Add a buildSystemPrompt() helper that takes the docs context as a parameter
```