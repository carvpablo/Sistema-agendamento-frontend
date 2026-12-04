"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AudioLines,
  Bot,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Radio,
  User,
} from "lucide-react";
import {
  Room,
  RoomEvent,
  Track,
  type Participant,
  type RemoteTrack,
  type TranscriptionSegment,
} from "livekit-client";
import useAuth, { useAuthHydrated } from "@/store/auth";
import { apiFetch } from "@/lib/apiFetch";
import { cn } from "@/lib/utils";

type ConnectionState = "idle" | "connecting" | "connected" | "error";

interface LiveKitTokenResponse {
  token?: string;
  serverUrl?: string;
  roomName?: string;
  error?: string;
  message?: string;
}

interface ChatMessage {
  id: string;
  sender: "user" | "agent";
  text: string;
  isFinal: boolean;
  timestamp: number;
}

function formatMessageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function VoiceAgentPage() {
  const { user } = useAuth();
  const isAuthHydrated = useAuthHydrated();

  const [connectionState, setConnectionState] =
    useState<ConnectionState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [roomName, setRoomName] = useState<string | null>(null);
  const [isMicEnabled, setIsMicEnabled] = useState<boolean>(true);
  const [agentPresent, setAgentPresent] = useState<boolean>(false);
  const [isAgentSpeaking, setIsAgentSpeaking] = useState<boolean>(false);
  const [isUserSpeaking, setIsUserSpeaking] = useState<boolean>(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const upsertMessage = useCallback(
    (incoming: {
      id: string;
      sender: "user" | "agent";
      text: string;
      isFinal: boolean;
    }) => {
      const cleaned = incoming.text.trim();
      if (!cleaned) return;

      setMessages((prev) => {
        const existingIndex = prev.findIndex((m) => m.id === incoming.id);
        if (existingIndex !== -1) {
          const updated = [...prev];
          updated[existingIndex] = {
            ...updated[existingIndex],
            text: cleaned,
            isFinal: incoming.isFinal,
          };
          return updated;
        }
        return [
          ...prev,
          {
            id: incoming.id,
            sender: incoming.sender,
            text: cleaned,
            isFinal: incoming.isFinal,
            timestamp: Date.now(),
          },
        ];
      });
    },
    [],
  );

  // Rola suavemente para a última mensagem sempre que o chat atualizar
  useEffect(() => {
    if (messages.length > 0) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages]);

  const cleanupAudioElements = useCallback(() => {
    if (audioContainerRef.current) {
      audioContainerRef.current.innerHTML = "";
    }
  }, []);

  const disconnectRoom = useCallback(async () => {
    const activeRoom = roomRef.current;
    roomRef.current = null;
    if (activeRoom) {
      await activeRoom.disconnect();
    }
    cleanupAudioElements();
    setConnectionState("idle");
    setRoomName(null);
    setAgentPresent(false);
    setIsAgentSpeaking(false);
    setIsUserSpeaking(false);
    setIsMicEnabled(true);
  }, [cleanupAudioElements]);

  // Garante desconexão limpa ao sair da página
  useEffect(() => {
    return () => {
      const activeRoom = roomRef.current;
      roomRef.current = null;
      if (activeRoom) {
        void activeRoom.disconnect();
      }
      cleanupAudioElements();
    };
  }, [cleanupAudioElements]);

  async function handleConnect() {
    if (connectionState === "connecting" || connectionState === "connected") {
      return;
    }

    setErrorMessage(null);
    setMessages([]);
    setConnectionState("connecting");

    try {
      const response = await apiFetch("/livekit/token", {
        method: "POST",
      });

      const data = (await response
        .json()
        .catch(() => ({}))) as LiveKitTokenResponse;

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(
            "Sua sessão expirou. Faça login novamente para falar com o assistente.",
          );
        }
        throw new Error(
          data.error ||
            data.message ||
            "Não foi possível gerar o token de conexão com o assistente.",
        );
      }

      if (!data.token || !data.serverUrl) {
        throw new Error(
          "Resposta inválida do servidor: token ou URL do LiveKit ausentes.",
        );
      }

      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
      });

      room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) {
          const audioEl = track.attach();
          audioEl.autoplay = true;
          audioContainerRef.current?.appendChild(audioEl);
        }
      });

      room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((el) => el.remove());
      });

      room.on(RoomEvent.ParticipantConnected, () => {
        setAgentPresent(room.remoteParticipants.size > 0);
      });

      room.on(RoomEvent.ParticipantDisconnected, () => {
        setAgentPresent(room.remoteParticipants.size > 0);
      });

      room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        setIsUserSpeaking(speakers.some((p) => p.isLocal));
        setIsAgentSpeaking(speakers.some((p) => !p.isLocal));
      });

      // 1. Handler moderno do LiveKit Agents (Text Streams: lk.transcription e lk.chat)
      const handleTextStream = async (
        reader: {
          info: { id: string; attributes?: Record<string, string> };
          [Symbol.asyncIterator](): AsyncIterator<string>;
        },
        participantInfo: { identity: string },
      ) => {
        const segmentId =
          reader.info.attributes?.["lk.segment_id"] || reader.info.id;
        const sender: "user" | "agent" =
          participantInfo.identity === room.localParticipant.identity
            ? "user"
            : "agent";

        let accumulated = "";
        for await (const chunk of reader) {
          accumulated += chunk;
          upsertMessage({
            id: segmentId,
            sender,
            text: accumulated,
            isFinal: false,
          });
        }

        const isFinalAttr = reader.info.attributes?.["lk.transcription_final"];
        upsertMessage({
          id: segmentId,
          sender,
          text: accumulated,
          isFinal: isFinalAttr !== "false",
        });
      };

      room.registerTextStreamHandler("lk.transcription", handleTextStream);
      room.registerTextStreamHandler("lk.chat", handleTextStream);

      // 2. Fallback para eventos de transcrição legados (RoomEvent.TranscriptionReceived)
      room.on(
        RoomEvent.TranscriptionReceived,
        (segments: TranscriptionSegment[], participant?: Participant) => {
          const sender: "user" | "agent" = participant?.isLocal
            ? "user"
            : "agent";
          for (const segment of segments) {
            upsertMessage({
              id: segment.id,
              sender,
              text: segment.text,
              isFinal: segment.final,
            });
          }
        },
      );

      room.on(RoomEvent.Disconnected, () => {
        roomRef.current = null;
        cleanupAudioElements();
        setConnectionState("idle");
        setRoomName(null);
        setAgentPresent(false);
        setIsAgentSpeaking(false);
        setIsUserSpeaking(false);
        setIsMicEnabled(true);
      });

      roomRef.current = room;

      await room.connect(data.serverUrl, data.token);
      setRoomName(data.roomName ?? room.name ?? null);
      setAgentPresent(room.remoteParticipants.size > 0);

      try {
        await room.localParticipant.setMicrophoneEnabled(true);
        setIsMicEnabled(true);
      } catch (micErr: unknown) {
        await room.disconnect();
        if (micErr instanceof Error && micErr.name === "NotAllowedError") {
          throw new Error(
            "Permissão de microfone negada. Libere o microfone no navegador e tente novamente.",
          );
        }
        throw new Error(
          "Não foi possível ativar o microfone. Verifique seu dispositivo de áudio.",
        );
      }

      setConnectionState("connected");
    } catch (err: unknown) {
      await disconnectRoom();
      setConnectionState("error");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Falha ao conectar à sala de voz.",
      );
    }
  }

  async function handleToggleMicrophone() {
    const activeRoom = roomRef.current;
    if (!activeRoom) return;

    const nextEnabled = !isMicEnabled;
    try {
      await activeRoom.localParticipant.setMicrophoneEnabled(nextEnabled);
      setIsMicEnabled(nextEnabled);
      if (!nextEnabled) {
        setIsUserSpeaking(false);
      }
    } catch {
      setErrorMessage("Não foi possível alterar o estado do microfone.");
    }
  }

  if (!isAuthHydrated && !user) {
    return (
      <main
        aria-busy="true"
        aria-label="Carregando assistente de voz"
        className="space-y-8 animate-pulse"
      >
        <div className="border-b border-border pb-5 space-y-2">
          <div className="h-8 w-56 rounded bg-muted" />
          <div className="h-4 w-80 max-w-full rounded bg-muted" />
        </div>
        <div className="h-72 rounded-2xl bg-card border border-border" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="py-12">
        <div className="max-w-lg mx-auto rounded-2xl bg-card text-card-foreground border border-border p-10 text-center space-y-4">
          <h1 className="text-xl font-bold text-foreground">
            Entre como cliente para usar o Assistente de Voz
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            A conversa por voz é exclusiva para contas de cliente realizarem
            agendamentos com rapidez.
          </p>
          <div className="pt-2 flex items-center justify-center">
            <Link
              href="/auth/user/login"
              className="inline-flex items-center justify-center h-10 px-5 rounded-xl text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition-colors"
            >
              Entrar como Cliente
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (user.role === "professional") {
    return (
      <main className="py-12">
        <div className="max-w-lg mx-auto rounded-2xl bg-card text-card-foreground border border-border p-10 text-center space-y-4">
          <h1 className="text-xl font-bold text-foreground">
            Assistente de Voz disponível apenas para clientes
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            No momento, o assistente de voz realiza apenas marcação de
            agendamentos e está restrito a contas de cliente.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center justify-center h-10 px-5 rounded-xl text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition-colors"
            >
              Voltar ao Painel
            </Link>
            <Link
              href={`/appointments/${user.id}`}
              className="inline-flex items-center justify-center h-10 px-5 rounded-xl text-xs font-semibold bg-secondary hover:bg-accent text-secondary-foreground hover:text-accent-foreground border border-border transition-colors"
            >
              Ver Agenda de Clientes
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const isConnected = connectionState === "connected";
  const isConnecting = connectionState === "connecting";
  const showChatPanel = isConnected || messages.length > 0;

  const statusLabel = isConnecting
    ? "Conectando à sala..."
    : isConnected
      ? isAgentSpeaking
        ? "Assistente falando"
        : isUserSpeaking
          ? "Ouvindo você..."
          : agentPresent
            ? "Conectado — pronto para ouvir"
            : "Sala aberta — aguardando o assistente entrar..."
      : "Desconectado";

  return (
    <main className="space-y-8">
      {/* Container invisível onde as faixas de áudio remotas do LiveKit são montadas */}
      <div ref={audioContainerRef} className="hidden" aria-hidden="true" />

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            Assistente de Voz
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Converse em tempo real com o agente de voz para tirar dúvidas e
            realizar agendamentos.
          </p>
        </div>

        <span
          className={cn(
            "inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border self-start sm:self-auto",
            isConnected
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
              : isConnecting
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                : "bg-secondary text-secondary-foreground border-border",
          )}
        >
          <span
            className={cn(
              "w-2 h-2 rounded-full",
              isConnected
                ? "bg-emerald-500 animate-pulse"
                : isConnecting
                  ? "bg-amber-500 animate-pulse"
                  : "bg-muted-foreground/50",
            )}
          />
          {isConnected
            ? "Em chamada"
            : isConnecting
              ? "Conectando"
              : "Offline"}
        </span>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-destructive/10 border border-destructive/30 text-destructive dark:text-red-400 text-sm flex items-center justify-between gap-3"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="px-2.5 py-1 rounded-lg hover:bg-destructive/20 text-xs font-semibold shrink-0 transition-colors cursor-pointer"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Caixa única do Assistente de Voz (controles + transcrição integrados) */}
      <section
        aria-label="Sessão com o Assistente de Voz"
        className="rounded-2xl bg-card text-card-foreground border border-border overflow-hidden flex flex-col"
      >
        {!showChatPanel ? (
          <div className="p-8 sm:p-12 flex flex-col items-center text-center space-y-6">
            <div
              className={cn(
                "w-24 h-24 rounded-full flex items-center justify-center border transition-all duration-200",
                isConnecting
                  ? "bg-amber-500/10 border-amber-500/40 text-amber-600 dark:text-amber-400"
                  : "bg-muted border-border text-muted-foreground",
              )}
            >
              {isConnecting ? (
                <Loader2
                  aria-hidden="true"
                  className="w-10 h-10 animate-spin"
                  strokeWidth={1.75}
                />
              ) : (
                <Radio
                  aria-hidden="true"
                  className="w-10 h-10"
                  strokeWidth={1.5}
                />
              )}
            </div>

            <div className="space-y-1.5 max-w-md">
              <h2
                className="text-lg font-bold text-foreground"
                aria-live="polite"
              >
                {statusLabel}
              </h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Clique no botão abaixo para abrir uma sala segura e iniciar a
                conversa por voz com transcrição em tempo real.
              </p>
            </div>

            <div className="pt-2">
              <button
                type="button"
                disabled={isConnecting}
                onClick={handleConnect}
                className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl text-sm font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {isConnecting ? (
                  <>
                    <Loader2
                      aria-hidden="true"
                      className="w-4 h-4 animate-spin"
                      strokeWidth={2}
                    />
                    <span>Conectando...</span>
                  </>
                ) : (
                  <>
                    <PhoneCall
                      aria-hidden="true"
                      className="w-4 h-4"
                      strokeWidth={1.75}
                    />
                    <span>Iniciar conversa</span>
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Barra superior: indicador de voz e status da chamada */}
            <div className="px-5 py-4 border-b border-border bg-muted/30 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={cn(
                    "w-10 h-10 rounded-full flex items-center justify-center border shrink-0 transition-all duration-200",
                    isConnected && isAgentSpeaking
                      ? "bg-primary/15 border-primary text-primary ring-4 ring-primary/20"
                      : isConnected && isUserSpeaking
                        ? "bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400 ring-4 ring-emerald-500/20"
                        : isConnected
                          ? "bg-accent border-primary/40 text-accent-foreground"
                          : "bg-muted border-border text-muted-foreground",
                  )}
                >
                  <AudioLines
                    aria-hidden="true"
                    className="w-5 h-5"
                    strokeWidth={1.75}
                  />
                </div>
                <div className="min-w-0">
                  <h2
                    className="text-sm font-bold text-card-foreground truncate"
                    aria-live="polite"
                  >
                    {statusLabel}
                  </h2>
                  {roomName ? (
                    <p className="text-[11px] font-mono text-muted-foreground truncate">
                      Sala: {roomName}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Sessão encerrada
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {messages.length}{" "}
                  {messages.length === 1 ? "mensagem" : "mensagens"}
                </span>
                {!isConnected && messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMessages([])}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium bg-secondary hover:bg-accent text-secondary-foreground hover:text-accent-foreground border border-border transition-colors cursor-pointer"
                  >
                    Limpar
                  </button>
                )}
              </div>
            </div>

            {/* Área central: transcrição da conversa */}
            <div
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
              className="h-[380px] overflow-y-auto p-5 space-y-4"
            >
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-2">
                  <p className="text-sm font-medium text-foreground">
                    A conversa começou
                  </p>
                  <p className="text-xs text-muted-foreground max-w-sm leading-relaxed">
                    As falas do assistente e tudo o que você disser pelo
                    microfone vão aparecer aqui automaticamente em tempo real.
                  </p>
                </div>
              ) : (
                messages.map((msg) => {
                  const isUser = msg.sender === "user";
                  return (
                    <div
                      key={msg.id}
                      className={cn(
                        "flex flex-col max-w-[85%] space-y-1",
                        isUser ? "ml-auto items-end" : "mr-auto items-start",
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground px-1">
                        {isUser ? (
                          <User
                            aria-hidden="true"
                            className="w-3 h-3"
                            strokeWidth={1.75}
                          />
                        ) : (
                          <Bot
                            aria-hidden="true"
                            className="w-3 h-3 text-primary dark:text-accent-foreground"
                            strokeWidth={1.75}
                          />
                        )}
                        <span className="font-semibold text-foreground/80">
                          {isUser ? "Você" : "Assistente"}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {formatMessageTime(msg.timestamp)}
                        </span>
                      </div>

                      <div
                        className={cn(
                          "px-4 py-2.5 rounded-2xl text-sm leading-relaxed break-words",
                          isUser
                            ? "bg-primary text-primary-foreground rounded-tr-sm"
                            : "bg-muted text-foreground border border-border rounded-tl-sm",
                          !msg.isFinal && "opacity-80 italic",
                        )}
                      >
                        {msg.text}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Barra inferior: controles da chamada dentro da mesma caixa */}
            <div className="px-5 py-3.5 border-t border-border bg-muted/30 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                {isConnected
                  ? isMicEnabled
                    ? "Microfone aberto — fale normalmente."
                    : "Microfone silenciado."
                  : "Inicie uma nova conversa para falar novamente com o assistente."}
              </p>

              <div className="flex items-center gap-2.5">
                {isConnected ? (
                  <>
                    <button
                      type="button"
                      onClick={handleToggleMicrophone}
                      aria-pressed={!isMicEnabled}
                      className={cn(
                        "inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isMicEnabled
                          ? "bg-secondary hover:bg-accent text-secondary-foreground hover:text-accent-foreground border-border"
                          : "bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border-amber-500/30",
                      )}
                    >
                      {isMicEnabled ? (
                        <>
                          <Mic
                            aria-hidden="true"
                            className="w-4 h-4"
                            strokeWidth={1.75}
                          />
                          <span>Microfone ativo</span>
                        </>
                      ) : (
                        <>
                          <MicOff
                            aria-hidden="true"
                            className="w-4 h-4"
                            strokeWidth={1.75}
                          />
                          <span>Microfone mutado</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void disconnectRoom()}
                      className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl text-xs font-semibold bg-destructive hover:bg-destructive/90 text-destructive-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <PhoneOff
                        aria-hidden="true"
                        className="w-4 h-4"
                        strokeWidth={1.75}
                      />
                      <span>Encerrar conversa</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={isConnecting}
                    onClick={handleConnect}
                    className="inline-flex items-center justify-center gap-2 h-10 px-5 rounded-xl text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <PhoneCall
                      aria-hidden="true"
                      className="w-4 h-4"
                      strokeWidth={1.75}
                    />
                    <span>Iniciar nova conversa</span>
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </main>
  );
}
