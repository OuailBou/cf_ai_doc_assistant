import { Suspense, useCallback, useState, useEffect, useRef } from "react";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import type { ChatAgent, DocPreview, StoreResult, DeleteResult, ClearResult } from "./server";
import {
  Badge,
  Button,
  Empty,
  InputArea,
  Surface,
  Text
} from "@cloudflare/kumo";
import { Toasty, useKumoToastManager } from "@cloudflare/kumo/components/toast";
import { Streamdown } from "streamdown";
import { code } from "@streamdown/code";
import {
  PaperPlaneRightIcon,
  StopIcon,
  TrashIcon,
  GearIcon,
  ChatCircleDotsIcon,
  CircleIcon,
  MoonIcon,
  SunIcon,
  BookOpenIcon,
  PlusIcon,
  XIcon,
  PaperclipIcon,
  ImageIcon,
  ArrowsOutSimpleIcon,
  ArrowsInSimpleIcon,
  WarningIcon,
} from "@phosphor-icons/react";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface Attachment {
  id: string;
  file: File;
  /** Object URL — must be revoked when no longer needed. */
  previewUrl: string;
  mediaType: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Attachment helpers
// ─────────────────────────────────────────────────────────────────────────────

function createAttachment(file: File): Attachment {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    file,
    previewUrl: URL.createObjectURL(file),
    mediaType: file.type || "application/octet-stream",
  };
}

function fileToDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(`Failed to read file: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function revokeAttachmentUrls(attachments: Attachment[]) {
  for (const att of attachments) URL.revokeObjectURL(att.previewUrl);
}

// ─────────────────────────────────────────────────────────────────────────────
// ThemeToggle
// ─────────────────────────────────────────────────────────────────────────────

function ThemeToggle() {
  const [dark, setDark] = useState(
    () => document.documentElement.getAttribute("data-mode") === "dark"
  );

  const toggle = useCallback(() => {
    const next = !dark;
    setDark(next);
    const mode = next ? "dark" : "light";
    document.documentElement.setAttribute("data-mode", mode);
    document.documentElement.style.colorScheme = mode;
    localStorage.setItem("theme", mode);
  }, [dark]);

  return (
    <Button
      variant="secondary"
      shape="square"
      icon={dark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
      onClick={toggle}
      aria-label="Toggle theme"
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// DocPanel
//
// Key architectural change: this component manages documentation directly via
// agent.stub RPC methods. It does NOT send messages through the chat. This
// makes all CRUD operations deterministic — no LLM involvement.
// ─────────────────────────────────────────────────────────────────────────────

interface DocPanelProps {
  agentStub: InstanceType<typeof ChatAgent>;
}

function DocPanel({ agentStub }: DocPanelProps) {
  const toasts = useKumoToastManager();
  const [docs, setDocs] = useState<DocPreview[]>([]);
  const [loading, setLoading] = useState(false);
  const [addTitle, setAddTitle] = useState("");
  const [addContent, setAddContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const fetchDocs = useCallback(async () => {
    setLoading(true);
    try {
      const result = await agentStub.listDocuments();
      setDocs(result ?? []);
    } catch (e) {
      console.error("Failed to fetch documents:", e);
    } finally {
      setLoading(false);
    }
  }, [agentStub]);

  useEffect(() => {
    void fetchDocs();
  }, [fetchDocs]);

  const handleSave = useCallback(async () => {
    if (!addContent.trim()) return;
    setSaving(true);
    try {
      const result: StoreResult = await agentStub.storeDocument(
        addTitle.trim() || "Untitled",
        addContent.trim()
      );
      if (result.success) {
        setAddTitle("");
        setAddContent("");
        await fetchDocs();
        toasts.add({ title: "Documentation saved", timeout: 2500 });
      } else {
        toasts.add({
          title: "Failed to save",
          description: result.error ?? "Unknown error",
          timeout: 4000,
        });
      }
    } catch (e) {
      toasts.add({ title: "Error saving document", timeout: 4000 });
      console.error(e);
    } finally {
      setSaving(false);
    }
  }, [agentStub, addTitle, addContent, fetchDocs, toasts]);

  const handleDelete = useCallback(
    async (id: number, title: string) => {
      try {
        const result: DeleteResult = await agentStub.deleteDocument(id);
        if (result.success) {
          setDocs((prev) => prev.filter((d) => d.id !== id));
          if (expandedId === id) setExpandedId(null);
          toasts.add({ title: `Deleted "${title}"`, timeout: 2500 });
        } else {
          toasts.add({
            title: "Failed to delete",
            description: result.error ?? "Unknown error",
            timeout: 4000,
          });
        }
      } catch (e) {
        toasts.add({ title: "Error deleting document", timeout: 4000 });
        console.error(e);
      }
    },
    [agentStub, expandedId, toasts]
  );

  const handleClearAll = useCallback(async () => {
    if (!window.confirm(`Delete all ${docs.length} documents? This cannot be undone.`)) return;
    try {
      const result: ClearResult = await agentStub.clearDocuments();
      if (result.success) {
        setDocs([]);
        setExpandedId(null);
        toasts.add({
          title: `Cleared ${result.count} document${result.count !== 1 ? "s" : ""}`,
          timeout: 2500,
        });
      } else {
        toasts.add({
          title: "Failed to clear",
          description: result.error ?? "Unknown error",
          timeout: 4000,
        });
      }
    } catch (e) {
      toasts.add({ title: "Error clearing documents", timeout: 4000 });
      console.error(e);
    }
  }, [agentStub, docs.length, toasts]);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Add documentation form */}
      <div className="p-4 border-b border-kumo-line space-y-2">
        <Text size="xs" variant="secondary" bold>
          Add documentation
        </Text>
        <input
          type="text"
          value={addTitle}
          onChange={(e) => setAddTitle(e.target.value)}
          placeholder="Title (optional)"
          className="w-full px-3 py-1.5 text-sm rounded-lg border border-kumo-line bg-kumo-base text-kumo-default placeholder:text-kumo-inactive focus:outline-none focus:ring-1 focus:ring-kumo-accent"
        />
        <textarea
          value={addContent}
          onChange={(e) => setAddContent(e.target.value)}
          placeholder="Paste documentation, API specs, guides..."
          rows={6}
          className="w-full px-3 py-2 text-sm rounded-lg border border-kumo-line bg-kumo-base text-kumo-default placeholder:text-kumo-inactive focus:outline-none focus:ring-1 focus:ring-kumo-accent resize-none font-mono"
        />
        <Button
          variant="primary"
          size="sm"
          icon={<PlusIcon size={14} />}
          onClick={handleSave}
          disabled={saving || !addContent.trim()}
          className="w-full"
        >
          {saving ? "Saving..." : "Save to knowledge base"}
        </Button>
      </div>

      {/* Document list */}
      <div className="flex-1 overflow-y-auto">
        <div className="p-3 flex items-center justify-between">
          <Text size="xs" variant="secondary">
            {loading ? "Loading..." : `${docs.length} document${docs.length !== 1 ? "s" : ""} stored`}
          </Text>
          {docs.length > 0 && (
            <button
              onClick={handleClearAll}
              className="text-xs text-kumo-danger hover:underline"
            >
              Clear all
            </button>
          )}
        </div>

        {docs.length === 0 && !loading && (
          <div className="px-4 py-8 text-center">
            <BookOpenIcon size={28} className="text-kumo-inactive mx-auto mb-2" />
            <Text size="xs" variant="secondary">
              No documentation stored yet. Add some above and ask questions about it in the chat.
            </Text>
          </div>
        )}

        <div className="px-3 pb-3 space-y-2">
          {docs.map((doc) => (
            <div
              key={doc.id}
              className="rounded-lg border border-kumo-line bg-kumo-base overflow-hidden"
            >
              <div className="flex items-start justify-between px-3 py-2 gap-2">
                <div className="min-w-0 flex-1">
                  <Text size="xs" bold className="truncate block">
                    {doc.title}
                  </Text>
                  <Text size="xs" variant="secondary">
                    {(doc.char_count / 1000).toFixed(1)}k chars ·{" "}
                    {new Date(doc.created_at).toLocaleDateString()}
                  </Text>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() =>
                      setExpandedId(expandedId === doc.id ? null : doc.id)
                    }
                    className="p-1 rounded text-kumo-inactive hover:text-kumo-default transition-colors"
                    aria-label="Toggle preview"
                  >
                    {expandedId === doc.id ? (
                      <ArrowsInSimpleIcon size={12} />
                    ) : (
                      <ArrowsOutSimpleIcon size={12} />
                    )}
                  </button>
                  <button
                    onClick={() => handleDelete(doc.id, doc.title)}
                    className="p-1 rounded text-kumo-inactive hover:text-kumo-danger transition-colors"
                    aria-label="Delete document"
                  >
                    <TrashIcon size={12} />
                  </button>
                </div>
              </div>
              {expandedId === doc.id && (
                <div className="px-3 pb-2 border-t border-kumo-line pt-2">
                  <pre className="text-xs text-kumo-subtle whitespace-pre-wrap font-mono leading-relaxed">
                    {doc.preview}
                    {doc.char_count > 160 ? "..." : ""}
                  </pre>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Chat
// ─────────────────────────────────────────────────────────────────────────────

function Chat() {
  const [connected, setConnected] = useState(false);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [showDocs, setShowDocs] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toasts = useKumoToastManager();

  const agent = useAgent<ChatAgent>({
    agent: "ChatAgent",
    onOpen: useCallback(() => setConnected(true), []),
    onClose: useCallback(() => setConnected(false), []),
    onError: useCallback((error: Event) => {
      console.error("WebSocket error:", error);
    }, []),
  });

  const { messages, sendMessage, clearHistory, stop, status } = useAgentChat({
    agent,
  });

  const isStreaming = status === "streaming" || status === "submitted";

  // Scroll to bottom on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Re-focus input after streaming ends
  useEffect(() => {
    if (!isStreaming) textareaRef.current?.focus();
  }, [isStreaming]);

  // Revoke object URLs when component unmounts to prevent memory leaks
  useEffect(() => {
    return () => revokeAttachmentUrls(attachments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only on unmount

  // ── File handling ──────────────────────────────────────────────────────────

  const addFiles = useCallback((files: FileList | File[]) => {
    const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setAttachments((prev) => [...prev, ...images.map(createAttachment)]);
  }, []);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const att = prev.find((a) => a.id === id);
      if (att) URL.revokeObjectURL(att.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target) setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
    },
    [addFiles]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files: File[] = [];
      for (const item of e.clipboardData?.items ?? []) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        addFiles(files);
      }
    },
    [addFiles]
  );

  // ── Send message ───────────────────────────────────────────────────────────

  const send = useCallback(async () => {
    const text = input.trim();
    if ((!text && !attachments.length) || isStreaming) return;

    setInput("");
    const currentAttachments = [...attachments];

    const parts: Array<
      | { type: "text"; text: string }
      | { type: "file"; mediaType: string; url: string }
    > = [];

    if (text) parts.push({ type: "text", text });

    for (const att of currentAttachments) {
      try {
        const dataUri = await fileToDataUri(att.file);
        parts.push({ type: "file", mediaType: att.mediaType, url: dataUri });
      } catch (e) {
        toasts.add({ title: `Failed to attach ${att.file.name}`, timeout: 3000 });
        console.error(e);
      }
    }

    // Revoke URLs and clear attachments only after reading them
    revokeAttachmentUrls(currentAttachments);
    setAttachments([]);

    if (parts.length) {
      sendMessage({ role: "user", parts });
    }

    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }, [input, attachments, isStreaming, sendMessage, toasts]);

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div
      className="flex flex-col h-screen bg-kumo-elevated relative"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-kumo-elevated/80 backdrop-blur-sm border-2 border-dashed border-kumo-brand rounded-xl m-2 pointer-events-none">
          <div className="flex flex-col items-center gap-2 text-kumo-brand">
            <ImageIcon size={40} />
            <Text variant="heading3">Drop images here</Text>
          </div>
        </div>
      )}

      {/* ── Header ── */}
      <header className="px-5 py-4 bg-kumo-base border-b border-kumo-line flex-shrink-0">
        <div className="max-w-screen-xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-semibold text-kumo-default">
              <span className="mr-2">⛅</span>Doc Assistant
            </h1>
            <Badge variant="secondary">
              <ChatCircleDotsIcon size={12} weight="bold" className="mr-1" />
              AI Chat
            </Badge>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <CircleIcon
                size={8}
                weight="fill"
                className={connected ? "text-kumo-success" : "text-kumo-danger"}
              />
              <Text size="xs" variant="secondary">
                {connected ? "Connected" : "Disconnected"}
              </Text>
            </div>
            <ThemeToggle />
            <Button
              variant={showDocs ? "primary" : "secondary"}
              icon={<BookOpenIcon size={16} />}
              onClick={() => setShowDocs((v) => !v)}
            >
              Docs
            </Button>
            <Button
              variant="secondary"
              icon={<TrashIcon size={16} />}
              onClick={clearHistory}
            >
              Clear chat
            </Button>
          </div>
        </div>
      </header>

      {/* ── Body: chat + optional doc panel ── */}
      <div className="flex flex-1 overflow-hidden">

        {/* Chat pane */}
        <div className={`flex flex-col flex-1 overflow-hidden transition-all duration-200 ${showDocs ? "border-r border-kumo-line" : ""}`}>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-3xl mx-auto px-5 py-6 space-y-5">
              {messages.length === 0 && (
                <Empty
                  icon={<ChatCircleDotsIcon size={32} />}
                  title="Documentation Assistant"
                  description="Ask questions about your stored documentation, or add documentation using the Docs panel."
                />
              )}

              {messages.map((message: UIMessage, index: number) => {
                const isUser = message.role === "user";
                const isLastAssistant =
                  message.role === "assistant" && index === messages.length - 1;

                return (
                  <div key={message.id} className="space-y-2">

                    {/* Tool parts — kept for forward-compat if tools are re-added */}
                    {message.parts.filter(isToolUIPart).map((part) => (
                      <div key={part.toolCallId} className="flex justify-start">
                        <Surface className="max-w-[85%] px-4 py-2.5 rounded-xl ring ring-kumo-line">
                          <div className="flex items-center gap-2">
                            <GearIcon size={14} className="text-kumo-inactive animate-spin" />
                            <Text size="xs" variant="secondary">
                              {getToolName(part)}
                            </Text>
                          </div>
                        </Surface>
                      </div>
                    ))}

                    {/* Image parts */}
                    {message.parts
                      .filter(
                        (part): part is Extract<typeof part, { type: "file" }> =>
                          part.type === "file" &&
                          (part as { mediaType?: string }).mediaType?.startsWith("image/") === true
                      )
                      .map((part, i) => (
                        <div
                          key={`file-${i}`}
                          className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                        >
                          <img
                            src={part.url}
                            alt="Attachment"
                            className="max-h-64 rounded-xl border border-kumo-line object-contain"
                          />
                        </div>
                      ))}

                    {/* Text parts */}
                    {message.parts
                      .filter((part) => part.type === "text")
                      .map((part, i) => {
                        const text = (part as { type: "text"; text: string }).text;
                        if (!text) return null;

                        if (isUser) {
                          return (
                            <div key={i} className="flex justify-end">
                              <div className="max-w-[85%] px-4 py-2.5 rounded-2xl rounded-br-md bg-kumo-contrast text-kumo-inverse leading-relaxed whitespace-pre-wrap">
                                {text}
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div key={i} className="flex justify-start">
                            <div className="max-w-[85%] rounded-2xl rounded-bl-md bg-kumo-base text-kumo-default leading-relaxed">
                              <Streamdown
                                className="sd-theme rounded-2xl rounded-bl-md p-3"
                                plugins={{ code }}
                                controls={false}
                                isAnimating={isLastAssistant && isStreaming}
                              >
                                {text}
                              </Streamdown>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Input */}
          <div className="border-t border-kumo-line bg-kumo-base flex-shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
              className="max-w-3xl mx-auto px-5 py-4"
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) addFiles(e.target.files);
                  e.target.value = "";
                }}
              />

              {attachments.length > 0 && (
                <div className="flex gap-2 mb-2 flex-wrap">
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      className="relative group rounded-lg border border-kumo-line bg-kumo-control overflow-hidden"
                    >
                      <img
                        src={att.previewUrl}
                        alt={att.file.name}
                        className="h-16 w-16 object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        className="absolute top-0.5 right-0.5 rounded-full bg-kumo-contrast/80 text-kumo-inverse p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                        aria-label={`Remove ${att.file.name}`}
                      >
                        <XIcon size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-end gap-3 rounded-xl border border-kumo-line bg-kumo-base p-3 shadow-sm focus-within:ring-2 focus-within:ring-kumo-ring focus-within:border-transparent transition-shadow">
                <Button
                  type="button"
                  variant="ghost"
                  shape="square"
                  aria-label="Attach images"
                  icon={<PaperclipIcon size={18} />}
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!connected || isStreaming}
                  className="mb-0.5"
                />
                <InputArea
                  ref={textareaRef}
                  value={input}
                  onValueChange={setInput}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  onInput={(e) => {
                    const el = e.currentTarget;
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  }}
                  onPaste={handlePaste}
                  placeholder={
                    connected
                      ? attachments.length > 0
                        ? "Add a message or send images..."
                        : "Ask a question about your documentation..."
                      : "Connecting..."
                  }
                  disabled={!connected || isStreaming}
                  rows={1}
                  className="flex-1 ring-0! focus:ring-0! shadow-none! bg-transparent! outline-none! resize-none max-h-40"
                />
                {isStreaming ? (
                  <Button
                    type="button"
                    variant="secondary"
                    shape="square"
                    aria-label="Stop generation"
                    icon={<StopIcon size={18} />}
                    onClick={stop}
                    className="mb-0.5"
                  />
                ) : (
                  <Button
                    type="submit"
                    variant="primary"
                    shape="square"
                    aria-label="Send message"
                    disabled={(!input.trim() && !attachments.length) || !connected}
                    icon={<PaperPlaneRightIcon size={18} />}
                    className="mb-0.5"
                  />
                )}
              </div>
            </form>
          </div>
        </div>

        {/* Doc management panel — talks directly to agent.stub, no LLM */}
        {showDocs && (
          <div className="w-80 flex-shrink-0 bg-kumo-base overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-kumo-line flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BookOpenIcon size={16} className="text-kumo-accent" />
                <Text size="sm" bold>
                  Knowledge base
                </Text>
              </div>
              <Button
                variant="ghost"
                shape="square"
                size="sm"
                icon={<XIcon size={14} />}
                onClick={() => setShowDocs(false)}
                aria-label="Close docs panel"
              />
            </div>
            <DocPanel agentStub={agent.stub as unknown as InstanceType<typeof ChatAgent>} />
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// App root
// ─────────────────────────────────────────────────────────────────────────────

export default function App() {
  return (
    <Toasty>
      <Suspense
        fallback={
          <div className="flex items-center justify-center h-screen text-kumo-inactive">
            Loading...
          </div>
        }
      >
        <Chat />
      </Suspense>
    </Toasty>
  );
}