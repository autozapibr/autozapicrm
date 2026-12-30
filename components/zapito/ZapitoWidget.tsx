"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import {
  Check,
  ClockCounterClockwise,
  Microphone,
  Paperclip,
  PaperPlaneTilt,
  Plus,
  Sparkle,
  StopCircle,
  X,
} from "@/lib/ui/icons";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import type { ZapitoTenantConfig } from "@/lib/zapito/config";
import type {
  ZapitoConversationRow,
  ZapitoProposalRow,
} from "@/lib/zapito/persistencia";

import { ZapitoAvatar } from "./ZapitoAvatar";
import { ZapitoMessageContent } from "./ZapitoMessageContent";
import { ZapitoProposalCard } from "./ZapitoProposalCard";

interface ZapitoTurnUsage {
  input_tokens: number | null;
  cached_input_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  total_tokens: number | null;
  steps: number;
  latency_ms: number;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface UiMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  feedback?: "up" | "down" | null;
  toolsUsed?: string[];
  usage?: ZapitoTurnUsage;
  createdAt?: string;
}

interface ConversationsResponse {
  persistence_ready: boolean;
  provider_configured: boolean;
  config: ZapitoTenantConfig;
  conversations: ZapitoConversationRow[];
  pending_proposals: ZapitoProposalRow[];
}

interface ConversationDetailResponse {
  conversation: ZapitoConversationRow;
  messages: Array<{
    id: string;
    role: "user" | "assistant" | "system";
    content: string;
    feedback: "up" | "down" | null;
    tool_calls: unknown;
    created_at: string;
  }>;
  proposals: ZapitoProposalRow[];
}

interface ChatResponse {
  conversation_id: string | null;
  persistence_ready: boolean;
  message: {
    id: string;
    role: "assistant";
    content: string;
    tools_used?: string[];
    usage?: ZapitoTurnUsage;
    created_at: string;
  };
  proposals: ZapitoProposalRow[];
}

const ZAPITO_POS_KEY = "zapito_launcher_pos";
const ZAPITO_POS_EVENT = "zapito-pos-change";
const LAUNCHER_SIZE_PX = 64;
const VIEWPORT_MARGIN_PX = 12;
const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

type AttachmentMime = "image/png" | "image/jpeg" | "image/webp" | "application/pdf";

interface PendingAttachment {
  id: string;
  name: string;
  mime_type: AttachmentMime;
  data_base64: string;
}

interface LauncherPos {
  x: number;
  y: number;
}

const noopSubscribe = () => () => {};

function subscribePos(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", callback);
  window.addEventListener(ZAPITO_POS_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(ZAPITO_POS_EVENT, callback);
  };
}

let cachedPosRaw: string | null | undefined;
let cachedPosVal: LauncherPos | null = null;

function getPosSnapshot(): LauncherPos | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ZAPITO_POS_KEY);
    if (raw === cachedPosRaw) return cachedPosVal;
    cachedPosRaw = raw;
    if (!raw) {
      cachedPosVal = null;
      return null;
    }
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof parsed.x === "number" && typeof parsed.y === "number") {
      cachedPosVal = { x: parsed.x, y: parsed.y };
      return cachedPosVal;
    }
    cachedPosVal = null;
    return null;
  } catch {
    return null;
  }
}

function clampLauncherPos(x: number, y: number): LauncherPos {
  if (typeof window === "undefined") return { x, y };
  const maxX = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - LAUNCHER_SIZE_PX - VIEWPORT_MARGIN_PX);
  const maxY = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - LAUNCHER_SIZE_PX - VIEWPORT_MARGIN_PX);
  return {
    x: Math.min(Math.max(VIEWPORT_MARGIN_PX, Math.round(x)), maxX),
    y: Math.min(Math.max(VIEWPORT_MARGIN_PX, Math.round(y)), maxY),
  };
}

function savePos(pos: LauncherPos | null) {
  if (typeof window === "undefined") return;
  try {
    if (pos) {
      window.localStorage.setItem(ZAPITO_POS_KEY, JSON.stringify(pos));
    } else {
      window.localStorage.removeItem(ZAPITO_POS_KEY);
    }
    window.dispatchEvent(new Event(ZAPITO_POS_EVENT));
  } catch {
    // Storage indisponível não impede uso do widget.
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? (result.split(",")[1] ?? "") : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("Falha ao ler arquivo."));
    reader.readAsDataURL(file);
  });
}

function getVoiceSupportedSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function ZapitoWidget() {
  const t = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [sending, setSending] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [batchApproving, setBatchApproving] = useState(false);
  const voiceSupported = useSyncExternalStore(
    noopSubscribe,
    getVoiceSupportedSnapshot,
    () => false,
  );
  const [listening, setListening] = useState(false);
  const [input, setInput] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const savedPos = useSyncExternalStore(subscribePos, getPosSnapshot, () => null);
  const [dragPos, setDragPos] = useState<LauncherPos | null>(null);

  const [persistenceReady, setPersistenceReady] = useState(true);
  const [providerConfigured, setProviderConfigured] = useState(true);
  const [conversations, setConversations] = useState<ZapitoConversationRow[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [proposals, setProposals] = useState<ZapitoProposalRow[]>([]);
  const [pendingBadgeCount, setPendingBadgeCount] = useState(0);

  const endRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(0);
  const [bubbleSuppressed, setBubbleSuppressed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const inputBeforeVoiceRef = useRef("");
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);

  const effectivePos = dragPos ?? savedPos;

  useEffect(() => {
    const onResize = () => {
      if (!savedPos) return;
      const clamped = clampLauncherPos(savedPos.x, savedPos.y);
      if (clamped.x !== savedPos.x || clamped.y !== savedPos.y) {
        savePos(clamped);
      }
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
    };
  }, [savedPos]);

  useEffect(() => {
    const onPointerDownOutside = (e: globalThis.PointerEvent) => {
      const root = containerRef.current;
      if (!root) return;
      if (!root.contains(e.target as Node)) {
        setOpen(false);
        setBubbleSuppressed(true);
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setBubbleSuppressed(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDownOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDownOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const telaContexto = useMemo(() => {
    if (!pathname) return null;
    if (pathname.startsWith("/app/inbox")) return t("Inbox e Atendimentos");
    if (pathname.startsWith("/app/kanban") || pathname.startsWith("/app/leads")) {
      return t("Funil e Negócios");
    }
    if (pathname.startsWith("/app/contacts")) return t("Contatos");
    if (pathname.startsWith("/app/ai")) return t("Agentes de IA");
    if (pathname.startsWith("/app/automations")) return t("Automações");
    if (pathname.startsWith("/app/campaigns")) return t("Campanhas");
    if (pathname.startsWith("/app/analytics")) return t("Métricas e Relatórios");
    return null;
  }, [pathname, t]);

  const sugestoes = useMemo(() => {
    if (pathname?.startsWith("/app/inbox")) {
      return [
        t("Quais conversas estão aguardando resposta agora?"),
        t("Resuma o atendimento de hoje no Inbox"),
        t("Como distribuir melhor conversas entre IA e humano?"),
      ];
    }
    if (pathname?.startsWith("/app/kanban") || pathname?.startsWith("/app/leads")) {
      return [
        t("Resuma meus negócios abertos por funil"),
        t("Me dê ideias de etapas para aumentar conversão"),
        t("Como configuro regras automáticas no funil?"),
      ];
    }
    if (pathname?.startsWith("/app/contacts")) {
      return [
        t("Quantos contatos ativos tenho hoje?"),
        t("Quais tags e segmentos estou usando?"),
        t("Como organizar melhor minha base de contatos?"),
      ];
    }
    if (pathname?.startsWith("/app/ai")) {
      return [
        t("Quais agentes de IA estão ativos agora?"),
        t("Como melhorar o atendimento e a base de conhecimento?"),
        t("O que está liberado na minha conta hoje?"),
      ];
    }
    if (pathname?.startsWith("/app/automations")) {
      return [
        t("Quais regras de automação estão ativas hoje?"),
        t("Me dê 3 ideias de automações úteis para meu funil"),
        t("Como evitar loops em regras automáticas?"),
      ];
    }
    if (pathname?.startsWith("/app/campaigns")) {
      return [
        t("Quais respostas rápidas e campanhas existem hoje?"),
        t("Me ajude a escrever uma mensagem de reativação"),
        t("Quais cuidados tomar ao disparar campanhas?"),
      ];
    }
    if (pathname?.startsWith("/app/analytics")) {
      return [
        t("Faça um resumo do meu CRM agora"),
        t("Onde estão os principais gargalos do funil?"),
        t("Como melhorar minha taxa de conversão?"),
      ];
    }
    return [
      t("Faça um resumo do meu CRM agora"),
      t("O que consigo fazer nesta conta?"),
      t("Me ajude a configurar meu atendimento passo a passo"),
    ];
  }, [pathname, t]);

  const carregarLista = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await apiClient.get<{ data: ConversationsResponse }>("/api/v1/zapito/conversations");
      const payload = res.data;
      setPersistenceReady(payload.persistence_ready);
      setProviderConfigured(payload.provider_configured);
      setConversations(payload.conversations);
      setPendingBadgeCount(payload.pending_proposals.length);
    } catch {
      // Falha silenciosa ao abrir; usuário pode tentar enviar mensagem normalmente.
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, proposals.length, open, sending]);

  function toggleOpen() {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        void carregarLista();
      }
      return next;
    });
  }

  async function abrirConversa(conversationId: string) {
    setShowHistory(false);
    try {
      const res = await apiClient.get<{ data: ConversationDetailResponse }>(
        `/api/v1/zapito/conversations/${conversationId}`,
      );
      const payload = res.data;
      setActiveConversationId(payload.conversation.id);
      setMessages(
        payload.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          feedback: m.feedback,
          toolsUsed: Array.isArray(m.tool_calls) ? (m.tool_calls as string[]) : undefined,
          createdAt: m.created_at,
        })),
      );
      setProposals(payload.proposals);
    } catch {
      toast.error(t("Não foi possível carregar essa conversa."));
    }
  }

  function novaConversa() {
    setActiveConversationId(null);
    setMessages([]);
    setProposals([]);
    setShowHistory(false);
  }

  async function adicionarArquivos(files: FileList | File[]) {
    const lista = Array.from(files);
    if (lista.length === 0) return;

    const disponiveis = MAX_ATTACHMENTS - pendingAttachments.length;
    if (disponiveis <= 0) {
      toast.error(t("Você pode enviar no máximo 3 anexos por mensagem."));
      return;
    }

    const selecionados = lista.slice(0, disponiveis);
    const novos: PendingAttachment[] = [];

    for (const file of selecionados) {
      if (!ALLOWED_MIME.has(file.type)) {
        toast.error(t("Envie apenas imagens (PNG, JPEG, WebP) ou PDF."));
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast.error(t("Cada anexo precisa ter no máximo 5 MB."));
        continue;
      }
      try {
        const data_base64 = await fileToBase64(file);
        seqRef.current += 1;
        novos.push({
          id: `att-${seqRef.current}`,
          name: file.name || "print.png",
          mime_type: file.type as AttachmentMime,
          data_base64,
        });
      } catch {
        toast.error(t("Não foi possível ler o anexo selecionado."));
      }
    }

    if (novos.length > 0) {
      setPendingAttachments((prev) => [...prev, ...novos].slice(0, MAX_ATTACHMENTS));
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files) {
      void adicionarArquivos(e.target.files);
    }
    e.target.value = "";
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void adicionarArquivos(files);
    }
  }

  async function enviarMensagem(textoRaw?: string) {
    const texto = (textoRaw ?? input).trim();
    const anexosEnvio = textoRaw ? [] : pendingAttachments;
    if ((!texto && anexosEnvio.length === 0) || sending) return;

    seqRef.current += 1;
    const seq = seqRef.current;
    const tempUserId = `temp-user-${seq}`;
    const tempAssistantId = `temp-assistant-${seq}`;
    const previewTexto = [
      texto || t("Analise os anexos enviados."),
      anexosEnvio.length > 0
        ? `[${t("Anexos")}: ${anexosEnvio.map((a) => a.name).join(", ")}]`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    const userMsg: UiMessage = { id: tempUserId, role: "user", content: previewTexto };
    const nextHistory = messages
      .filter((m): m is UiMessage & { role: "user" | "assistant" } =>
        m.role === "user" || m.role === "assistant",
      )
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    if (!textoRaw) {
      setInput("");
      setPendingAttachments([]);
    }
    setSending(true);
    setActiveTool(null);

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 90_000);

    try {
      const response = await fetch("/api/v1/zapito/chat", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(activeConversationId ? { conversation_id: activeConversationId } : {}),
          message: texto,
          ...(anexosEnvio.length > 0
            ? {
                attachments: anexosEnvio.map((a) => ({
                  name: a.name,
                  mime_type: a.mime_type,
                  data_base64: a.data_base64,
                })),
              }
            : {}),
          current_path: pathname ?? undefined,
          stream: true,
          ...(!persistenceReady ? { history: nextHistory } : {}),
        }),
        signal: controller.signal,
      });

      const contentType = response.headers.get("content-type") ?? "";
      if (!response.ok || !contentType.includes("text/event-stream") || !response.body) {
        const rawErr = (await response.json().catch(() => null)) as
          | { error?: { message?: string }; message?: string }
          | null;
        const errMsg =
          rawErr?.error?.message ??
          rawErr?.message ??
          `HTTP ${response.status}`;
        throw new Error(errMsg);
      }

      let assistantAdded = false;
      let accumulatedText = "";
      let streamDone = false;

      const ensureAssistantBubble = (content: string) => {
        if (!assistantAdded) {
          assistantAdded = true;
          setMessages((prev) => [
            ...prev,
            { id: tempAssistantId, role: "assistant", content },
          ]);
        } else {
          setMessages((prev) =>
            prev.map((m) => (m.id === tempAssistantId ? { ...m, content } : m)),
          );
        }
      };

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const processarEvento = (rawBlock: string) => {
        const lines = rawBlock.split("\n");
        let eventName = "message";
        const dataLines: string[] = [];

        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }

        if (dataLines.length === 0) return;
        const parsedData = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;

        if (eventName === "meta") {
          if (typeof parsedData.persistence_ready === "boolean") {
            setPersistenceReady(parsedData.persistence_ready);
          }
          if (typeof parsedData.conversation_id === "string" && parsedData.conversation_id) {
            setActiveConversationId(parsedData.conversation_id);
          }
          return;
        }

        if (eventName === "tool") {
          if (typeof parsedData.name === "string") {
            setActiveTool(parsedData.name);
          }
          return;
        }

        if (eventName === "delta") {
          const deltaText = typeof parsedData.text === "string" ? parsedData.text : "";
          if (deltaText) {
            setActiveTool(null);
            accumulatedText += deltaText;
            ensureAssistantBubble(accumulatedText);
          }
          return;
        }

        if (eventName === "done") {
          streamDone = true;
          setActiveTool(null);
          const payload = parsedData as unknown as ChatResponse;
          setPersistenceReady(payload.persistence_ready);
          if (payload.conversation_id) {
            setActiveConversationId(payload.conversation_id);
          }
          const finalMsg: UiMessage = {
            id: payload.message.id,
            role: "assistant",
            content: payload.message.content,
            toolsUsed: payload.message.tools_used,
            usage: payload.message.usage,
            createdAt: payload.message.created_at,
          };
          if (!assistantAdded) {
            assistantAdded = true;
            setMessages((prev) => [...prev, finalMsg]);
          } else {
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? finalMsg : m)),
            );
          }
          if (payload.proposals.length > 0) {
            setProposals((prev) => [...prev, ...payload.proposals]);
            setPendingBadgeCount((c) => c + payload.proposals.length);
          }
          void carregarLista();
          return;
        }

        if (eventName === "error") {
          const errMessage =
            typeof parsedData.message === "string"
              ? parsedData.message
              : t("Não foi possível falar com o Zapito.");
          throw new Error(errMessage);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawBlock = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 2);
          if (rawBlock) {
            processarEvento(rawBlock);
          }
          boundary = buffer.indexOf("\n\n");
        }
      }

      if (buffer.trim()) {
        processarEvento(buffer.trim());
      }

      if (!streamDone && !assistantAdded) {
        throw new Error(t("Não foi possível falar com o Zapito."));
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? t("A resposta do Zapito demorou além do esperado. Tente novamente.")
          : err instanceof Error
            ? err.message
            : t("Não foi possível falar com o Zapito.");
      toast.error(msg);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempAssistantId),
        {
          id: `err-${seq}`,
          role: "system",
          content: msg,
        },
      ]);
    } finally {
      window.clearTimeout(timer);
      setActiveTool(null);
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void enviarMensagem();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void enviarMensagem();
    }
  }

  async function aprovarProposta(proposalId: string) {
    setBusyProposalId(proposalId);
    try {
      const res = await apiClient.post<{ data: { proposal: ZapitoProposalRow; resource_url: string } }>(
        `/api/v1/zapito/proposals/${proposalId}/approve`,
        {},
        { timeoutMs: 30_000 },
      );
      const payload = res.data;
      setProposals((prev) => prev.map((p) => (p.id === proposalId ? payload.proposal : p)));
      setPendingBadgeCount((c) => Math.max(0, c - 1));
      toast.success(t("Ação aprovada e executada."));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Falha ao executar proposta."));
    } finally {
      setBusyProposalId(null);
    }
  }

  async function aprovarTodasPropostas() {
    const pendentes = proposals.filter((p) => p.status === "pending");
    if (pendentes.length === 0 || batchApproving) return;

    setBatchApproving(true);
    let executadas = 0;
    try {
      for (const prop of pendentes) {
        setBusyProposalId(prop.id);
        try {
          const res = await apiClient.post<{
            data: { proposal: ZapitoProposalRow; resource_url: string };
          }>(`/api/v1/zapito/proposals/${prop.id}/approve`, {}, { timeoutMs: 30_000 });
          setProposals((prev) => prev.map((p) => (p.id === prop.id ? res.data.proposal : p)));
          setPendingBadgeCount((c) => Math.max(0, c - 1));
          executadas += 1;
        } catch {
          // Continua tentando aprovar as demais propostas do pacote.
        }
      }
      if (executadas === pendentes.length) {
        toast.success(t("Todas as ações do pacote foram executadas."));
      } else if (executadas > 0) {
        toast.info(t("Parte do pacote foi executada; revise as propostas restantes."));
      } else {
        toast.error(t("Não foi possível executar as propostas do pacote."));
      }
    } finally {
      setBusyProposalId(null);
      setBatchApproving(false);
    }
  }

  function alternarVoz() {
    if (!voiceSupported || sending) return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;

    const rec = new Ctor();
    rec.lang = "pt-BR";
    rec.interimResults = true;
    rec.continuous = false;
    inputBeforeVoiceRef.current = input.trim();

    rec.onresult = (event) => {
      const results = event.results;
      if (!results) return;
      const partes: string[] = [];
      for (let idx = 0; idx < results.length; idx += 1) {
        const transcript = results[idx]?.[0]?.transcript?.trim();
        if (transcript) partes.push(transcript);
      }
      const falado = partes.join(" ").trim();
      const base = inputBeforeVoiceRef.current;
      setInput(base && falado ? `${base} ${falado}` : falado || base);
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };

    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  async function recusarProposta(proposalId: string) {
    setBusyProposalId(proposalId);
    try {
      const res = await apiClient.post<{ data: { proposal: ZapitoProposalRow } }>(
        `/api/v1/zapito/proposals/${proposalId}/reject`,
        {},
      );
      const payload = res.data;
      setProposals((prev) => prev.map((p) => (p.id === proposalId ? payload.proposal : p)));
      setPendingBadgeCount((c) => Math.max(0, c - 1));
      toast.info(t("Proposta recusada."));
    } catch {
      toast.error(t("Não foi possível recusar a proposta."));
    } finally {
      setBusyProposalId(null);
    }
  }

  async function enviarFeedback(messageId: string, feedback: "up" | "down") {
    setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, feedback } : m)));
    try {
      await apiClient.post(`/api/v1/zapito/messages/${messageId}/feedback`, { feedback });
    } catch {
      // Não interrompe a leitura se o feedback falhar.
    }
  }

  function handleLauncherPointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const rect = e.currentTarget.getBoundingClientRect();
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originLeft: rect.left,
      originTop: rect.top,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleLauncherPointerMove(e: PointerEvent<HTMLButtonElement>) {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (!st.moved && Math.hypot(dx, dy) < 6) return;
    st.moved = true;
    setDragPos(clampLauncherPos(st.originLeft + dx, st.originTop + dy));
  }

  function handleLauncherPointerUp(e: PointerEvent<HTMLButtonElement>) {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (st.moved) {
      suppressNextClickRef.current = true;
      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      const finalPos = clampLauncherPos(st.originLeft + dx, st.originTop + dy);
      setDragPos(null);
      savePos(finalPos);
    }
  }

  function handleLauncherClick() {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    toggleOpen();
  }

  const panelStyle = useMemo(() => {
    if (!effectivePos || typeof window === "undefined") return undefined;
    const panelWidth = Math.min(420, window.innerWidth - 32);
    const left = Math.min(
      Math.max(12, effectivePos.x + LAUNCHER_SIZE_PX - panelWidth),
      Math.max(12, window.innerWidth - panelWidth - 12),
    );
    const spaceAbove = effectivePos.y - 16;
    const preferBelow = spaceAbove < 320 && window.innerHeight - (effectivePos.y + LAUNCHER_SIZE_PX) > 320;
    if (preferBelow) {
      return {
        position: "fixed" as const,
        left,
        top: Math.min(effectivePos.y + LAUNCHER_SIZE_PX + 12, Math.max(12, window.innerHeight - 400)),
      };
    }
    return {
      position: "fixed" as const,
      left,
      bottom: Math.max(12, window.innerHeight - effectivePos.y + 12),
    };
  }, [effectivePos]);

  const bubbleBelow = Boolean(effectivePos && effectivePos.y < 130);
  const bubbleAlignLeft = Boolean(effectivePos && effectivePos.x < 220);

  return (
    <div
      ref={containerRef}
      className={cn("fixed z-40", !effectivePos && "right-4 sm:right-6")}
      style={
        effectivePos
          ? { left: effectivePos.x, top: effectivePos.y }
          : { bottom: "calc(var(--rodape-ocupado, 0px) + 1rem)" }
      }
    >
      {open && (
        <section
          aria-label={t("Assistente Zapito")}
          style={panelStyle}
          className={cn(
            "flex h-[min(600px,78dvh)] w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl sm:w-[420px]",
            !effectivePos && "mb-3",
          )}
        >
          <header className="flex items-center justify-between gap-2 border-b bg-card px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <ZapitoAvatar size="sm" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-sm font-semibold text-foreground">{t("Zapito")}</p>
                  {telaContexto && (
                    <span className="max-w-[140px] truncate rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                      {telaContexto}
                    </span>
                  )}
                </div>
                <p className="truncate text-[11px] text-muted-foreground">
                  {t("Assistente inteligente do CRM")}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title={t("Analisar minha operação")}
                disabled={sending}
                onClick={() =>
                  void enviarMensagem(
                    t("Faça um checkup proativo da minha operação agora e sugira o que corrigir."),
                  )
                }
              >
                <Sparkle className="h-4 w-4 text-primary" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title={t("Nova conversa")}
                onClick={novaConversa}
              >
                <Plus className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title={t("Histórico de conversas")}
                onClick={() => setShowHistory((v) => !v)}
              >
                <ClockCounterClockwise className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title={t("Fechar Zapito")}
                onClick={() => setOpen(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </header>

          {!providerConfigured && (
            <div className="border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
              {t("Provedor Opencode-GO não configurado no ambiente.")}
            </div>
          )}

          {!persistenceReady && (
            <div className="border-b bg-muted/60 px-4 py-1.5 text-[11px] text-muted-foreground">
              {t("Modo consulta ativo: histórico salvo após aplicar a migration no banco.")}
            </div>
          )}

          {showHistory ? (
            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("Conversas recentes")}
              </p>
              {loadingList ? (
                <p className="text-xs text-muted-foreground">{t("Carregando…")}</p>
              ) : conversations.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("Nenhuma conversa salva ainda.")}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {conversations.map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => void abrirConversa(conv.id)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition hover:bg-muted/60",
                        conv.id === activeConversationId && "border-primary bg-primary/5",
                      )}
                    >
                      <span className="truncate font-medium">{conv.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {messages.length === 0 && (
                <div className="space-y-3 rounded-xl border bg-muted/20 p-3.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <Sparkle className="h-4 w-4 text-primary" />
                    <span>{t("Como posso ajudar você hoje?")}</span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {t(
                      "Consulto seus dados do CRM em tempo real, explico qualquer recurso liberado para sua conta e proponho ações com a sua aprovação.",
                    )}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {sugestoes.map((sugestao) => (
                      <button
                        key={sugestao}
                        type="button"
                        onClick={() => void enviarMensagem(sugestao)}
                        className="rounded-full border bg-background px-2.5 py-1 text-left text-[11px] text-foreground transition hover:border-primary/50 hover:bg-primary/5"
                      >
                        {sugestao}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={cn(
                    "flex flex-col gap-1",
                    msg.role === "user" ? "items-end" : "items-start",
                  )}
                >
                  <div
                    className={cn(
                      "rounded-2xl text-xs leading-relaxed",
                      msg.role === "user"
                        ? "max-w-[85%] whitespace-pre-wrap bg-primary px-3.5 py-2.5 text-primary-foreground"
                        : msg.role === "system"
                          ? "max-w-[90%] whitespace-pre-wrap border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-destructive"
                          : "max-w-[94%] border bg-card px-4 py-3 text-foreground",
                    )}
                  >
                    {msg.role === "assistant" ? (
                      <ZapitoMessageContent content={msg.content} />
                    ) : (
                      msg.content
                    )}
                  </div>

                  {msg.role === "assistant" && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-1 text-[10px] text-muted-foreground">
                      {msg.toolsUsed && msg.toolsUsed.length > 0 && (
                        <span>
                          {t("Consultas")}: {msg.toolsUsed.length}
                        </span>
                      )}
                      {msg.usage && msg.usage.input_tokens !== null && (
                        <span className="tabular-nums">
                          {msg.usage.input_tokens} {t("tokens entrada")}
                          {msg.usage.cached_input_tokens !== null && msg.usage.cached_input_tokens > 0
                            ? ` (${msg.usage.cached_input_tokens} ${t("em cache")})`
                            : ""}
                          {msg.usage.output_tokens !== null
                            ? ` · ${msg.usage.output_tokens} ${t("tokens saída")}`
                            : ""}
                          {msg.usage.reasoning_tokens !== null && msg.usage.reasoning_tokens > 0
                            ? ` · ${msg.usage.reasoning_tokens} ${t("raciocínio")}`
                            : ""}
                          {` · ${(msg.usage.latency_ms / 1000).toFixed(1)}s`}
                        </span>
                      )}
                      {persistenceReady && !msg.id.startsWith("temp-") && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={t("Resposta útil")}
                            onClick={() => void enviarFeedback(msg.id, "up")}
                            className={cn(
                              "rounded p-0.5 hover:bg-muted",
                              msg.feedback === "up" && "text-primary",
                            )}
                          >
                            <span aria-hidden="true">👍</span>
                          </button>
                          <button
                            type="button"
                            aria-label={t("Resposta não ajudou")}
                            onClick={() => void enviarFeedback(msg.id, "down")}
                            className={cn(
                              "rounded p-0.5 hover:bg-muted",
                              msg.feedback === "down" && "text-destructive",
                            )}
                          >
                            <span aria-hidden="true">👎</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {proposals.filter((p) => p.status === "pending").length >= 2 && (
                <div className="flex items-center justify-between rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs">
                  <span className="font-medium text-foreground">
                    {proposals.filter((p) => p.status === "pending").length}{" "}
                    {t("propostas pendentes no pacote")}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 gap-1 text-xs"
                    disabled={batchApproving || busyProposalId !== null}
                    onClick={() => void aprovarTodasPropostas()}
                  >
                    <Check className="h-3.5 w-3.5" />
                    {batchApproving ? t("Executando…") : t("Aprovar todas")}
                  </Button>
                </div>
              )}

              {proposals.map((prop) => (
                <ZapitoProposalCard
                  key={prop.id}
                  proposal={prop}
                  busy={batchApproving || busyProposalId === prop.id}
                  onApprove={(id) => void aprovarProposta(id)}
                  onReject={(id) => void recusarProposta(id)}
                />
              ))}

              {sending && (
                <div className="inline-flex items-center gap-2 rounded-2xl border bg-card px-3.5 py-2 text-xs text-muted-foreground">
                  <span>
                    {activeTool
                      ? activeTool.startsWith("propor_")
                        ? t("Preparando proposta para sua aprovação…")
                        : t("Consultando dados do CRM…")
                      : messages[messages.length - 1]?.id.startsWith("temp-assistant-")
                        ? t("Escrevendo…")
                        : t("Zapito está pensando…")}
                  </span>
                </div>
              )}

              <div ref={endRef} />
            </div>
          )}

          <form onSubmit={handleSubmit} className="border-t bg-card p-3">
            {pendingAttachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {pendingAttachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/60 px-2 py-0.5 text-[11px] text-foreground"
                  >
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <button
                      type="button"
                      aria-label={t("Remover anexo")}
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,application/pdf"
              className="hidden"
              onChange={handleFileChange}
            />
            <div className="flex items-end gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={sending || pendingAttachments.length >= MAX_ATTACHMENTS}
                onClick={() => fileInputRef.current?.click()}
                aria-label={t("Anexar imagem ou PDF")}
                title={t("Anexar print (PNG, JPEG, WebP) ou PDF")}
                className="h-10 w-10 shrink-0"
              >
                <Paperclip className="h-4 w-4" />
              </Button>
              <Textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={t("Pergunte ao Zapito, cole um print ou anexe um PDF…")}
                disabled={sending}
                className="min-h-[44px] max-h-28 resize-none text-xs"
              />
              {voiceSupported && (
                <Button
                  type="button"
                  variant={listening ? "destructive" : "outline"}
                  size="icon"
                  disabled={sending}
                  onClick={alternarVoz}
                  aria-label={listening ? t("Parar ditado por voz") : t("Falar com o Zapito")}
                  title={listening ? t("Parar ditado por voz") : t("Falar com o Zapito")}
                  className="h-10 w-10 shrink-0"
                >
                  {listening ? (
                    <StopCircle className="h-4 w-4" />
                  ) : (
                    <Microphone className="h-4 w-4" />
                  )}
                </Button>
              )}
              <Button
                type="submit"
                size="icon"
                disabled={sending || (!input.trim() && pendingAttachments.length === 0)}
                aria-label={t("Enviar mensagem para o Zapito")}
                className="h-10 w-10 shrink-0"
              >
                <PaperPlaneTilt className="h-4 w-4" />
              </Button>
            </div>
          </form>
        </section>
      )}

      <div
        className="group relative flex justify-end"
        onPointerEnter={() => setBubbleSuppressed(false)}
      >
        {!open && !bubbleSuppressed && (
          <div
            role="tooltip"
            className={cn(
              "pointer-events-none absolute w-64 rounded-2xl border border-primary/25 bg-popover px-3.5 py-2.5 text-xs leading-relaxed text-popover-foreground opacity-0 shadow-xl transition-all duration-200 ease-out group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100",
              bubbleBelow ? "top-full mt-2.5 -translate-y-1" : "bottom-full mb-2.5 translate-y-1",
              bubbleAlignLeft ? "left-0" : "right-0",
            )}
          >
            <p>
              {t(
                "Olá! Sou Zapito, seu assessor para te auxiliar em tudo que precisar aqui no AutoZapiCRM.",
              )}
            </p>
            <span
              aria-hidden="true"
              className={cn(
                "absolute h-3 w-3 rotate-45 border-primary/25 bg-popover",
                bubbleBelow
                  ? "-top-1.5 border-t border-l"
                  : "-bottom-1.5 border-r border-b",
                bubbleAlignLeft ? "left-5" : "right-5",
              )}
            />
          </div>
        )}

        <button
          type="button"
          onPointerDown={(e) => {
            setBubbleSuppressed(true);
            handleLauncherPointerDown(e);
          }}
          onPointerMove={handleLauncherPointerMove}
          onPointerUp={handleLauncherPointerUp}
          onClick={handleLauncherClick}
          aria-label={open ? t("Fechar Zapito") : t("Abrir Zapito")}
          className="relative flex h-16 w-16 touch-none items-center justify-center rounded-full border border-primary/35 bg-background/95 p-0.5 shadow-lg backdrop-blur transition duration-200 hover:scale-105 hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-grab active:cursor-grabbing"
        >
          <ZapitoAvatar size="lg" className="h-full w-full border-0 ring-0" />
          {pendingBadgeCount > 0 && (
            <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
              {pendingBadgeCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
