"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AudioLines,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Radio,
} from "lucide-react";
import {
  Room,
  RoomEvent,
  Track,
  type Participant,
  type RemoteTrack,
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

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);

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
            Entre na sua conta para usar o Assistente de Voz
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            A conversa por voz precisa da sua sessão autenticada para gerar o
            acesso seguro à sala.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/auth/user/login"
              className="inline-flex items-center justify-center h-10 px-5 rounded-xl text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition-colors"
            >
              Entrar como Cliente
            </Link>
            <Link
              href="/auth/professional/login"
              className="inline-flex items-center justify-center h-10 px-5 rounded-xl text-xs font-semibold bg-secondary hover:bg-accent text-secondary-foreground hover:text-accent-foreground border border-border transition-colors"
            >
              Entrar como Profissional
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const isConnected = connectionState === "connected";
  const isConnecting = connectionState === "connecting";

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

      <section className="rounded-2xl bg-card text-card-foreground border border-border p-8 sm:p-10 flex flex-col items-center text-center space-y-6">
        {/* Indicador visual de voz */}
        <div
          className={cn(
            "w-24 h-24 rounded-full flex items-center justify-center border transition-all duration-200",
            isConnected && isAgentSpeaking
              ? "bg-primary/15 border-primary text-primary ring-4 ring-primary/20 scale-105"
              : isConnected && isUserSpeaking
                ? "bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400 ring-4 ring-emerald-500/20 scale-105"
                : isConnected
                  ? "bg-accent border-primary/40 text-accent-foreground"
                  : "bg-muted border-border text-muted-foreground",
          )}
        >
          {isConnecting ? (
            <Loader2
              aria-hidden="true"
              className="w-10 h-10 animate-spin"
              strokeWidth={1.75}
            />
          ) : isConnected ? (
            <AudioLines
              aria-hidden="true"
              className="w-10 h-10"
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
          <h2 className="text-lg font-bold text-foreground" aria-live="polite">
            {statusLabel}
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {isConnected
              ? "Fale naturalmente pelo microfone. Você pode silenciar seu áudio ou encerrar a conversa a qualquer momento."
              : "Clique no botão abaixo para abrir uma sala segura e iniciar a conversa por voz."}
          </p>
          {roomName && (
            <p className="text-[11px] font-mono text-muted-foreground/80 pt-1">
              Sala: {roomName}
            </p>
          )}
        </div>

        {/* Controles da chamada */}
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          {!isConnected ? (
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
          ) : (
            <>
              <button
                type="button"
                onClick={handleToggleMicrophone}
                aria-pressed={!isMicEnabled}
                className={cn(
                  "inline-flex items-center justify-center gap-2 h-11 px-5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                className="inline-flex items-center justify-center gap-2 h-11 px-5 rounded-xl text-xs font-semibold bg-destructive hover:bg-destructive/90 text-destructive-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <PhoneOff
                  aria-hidden="true"
                  className="w-4 h-4"
                  strokeWidth={1.75}
                />
                <span>Encerrar conversa</span>
              </button>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
