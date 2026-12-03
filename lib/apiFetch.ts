"use client";

import useAuth from "@/store/auth";
import { clearClientAppointmentsCache } from "@/store/appointmentsClientCache";
import { API_URL } from "./api";

/**
 * Wrapper de `fetch` para requisições autenticadas no cliente.
 * Envia cookies HttpOnly automaticamente (`credentials: "include"`) e,
 * caso a API responda `401 Unauthorized` (JWT expirado ou ausente),
 * limpa a sessão local e redireciona o usuário para a página inicial (`/`).
 */
export async function apiFetch(
  path: string,
  options: RequestInit = {},
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${API_URL}${path}`;

  const response = await fetch(url, {
    ...options,
    credentials: "include",
  });

  if (response.status === 401 && typeof window !== "undefined") {
    useAuth.getState().logout();
    clearClientAppointmentsCache();

    if (window.location.pathname !== "/") {
      window.location.replace("/");
    }
  }

  return response;
}
