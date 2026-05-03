# Doc Assistant

AI-powered documentation assistant built on Cloudflare Workers.

<div align="center">
  <img src="./public/screenshot.png" alt="Doc Assistant Screenshot" width="800" />
</div>

🔗 **Production:** [docs.ouailbouazza6.workers.dev](https://docs.ouailbouazza6.workers.dev/)

---

## Stack

- **Runtime:** Cloudflare Workers + Durable Objects
- **Agent framework:** `@cloudflare/ai-chat` + `agents`
- **LLM:** Groq — `llama-3.3-70b-versatile`
- **Storage:** SQLite (via Durable Object `this.sql`)
- **UI:** React + Tailwind + Cloudflare Kumo design system

---

## Architecture

The core decision is a strict separation between **Q&A** (LLM) and **document management** (direct RPC):

```
User asks a question
  → onChatMessage → LLM reads docs from context → streams answer

User saves / lists / deletes a document
  → agent.stub.methodName() → SQLite directly — no LLM involved
```

Document CRUD is deterministic by design. The LLM is never asked to decide when to read or write — it only generates text responses using stored docs injected into the system prompt.

### RPC methods (server → client callable)

| Method | Description |
|---|---|
| `storeDocument(title, content)` | Saves a document to SQLite |
| `listDocuments()` | Returns all docs with preview + metadata |
| `getDocument(id)` | Returns full content of one doc |
| `deleteDocument(id)` | Deletes a single doc |
| `clearDocuments()` | Deletes all docs |

All methods are decorated with `@unstable_callable()` to expose them via the Cloudflare Agents RPC layer.

### Context injection

Before each LLM call, stored docs are fetched and injected into the system prompt with a hard cap of **12,000 characters**. Docs are ordered by `created_at DESC` and truncated if they exceed the budget — preventing silent context overflow.

---

## Running locally

> **Note:** `cloudflare:workers` doesn't resolve in Vite's dev server. The app works correctly when deployed. Local dev is broken due to an upstream `agents` package issue — not fixable without pinning to an older version.

```bash
cd docs && npm install
npm run dev   # may show cloudflare:workers resolution error — known issue
```

To deploy:

```bash
npm run deploy
```

---

## Environment variables

Set in Cloudflare Workers dashboard or `wrangler.toml`:

```
GROQ_API_KEY=your_groq_api_key
```