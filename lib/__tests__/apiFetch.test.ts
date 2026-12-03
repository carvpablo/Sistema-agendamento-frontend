import { describe, it, expect, vi, beforeEach } from "vitest";
import { apiFetch } from "../apiFetch";
import useAuth from "@/store/auth";

describe("apiFetch", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuth.setState({
      user: {
        id: "user-1",
        name: "Usuário Teste",
        email: "teste@email.com",
        role: "user",
      },
    });
  });

  it("envia credentials: 'include' e mantém o usuário logado em respostas 200", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
    } as Response);

    const res = await apiFetch("/appointments");

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/appointments"),
      expect.objectContaining({ credentials: "include" }),
    );
    expect(useAuth.getState().user).not.toBeNull();
  });

  it("faz logout automático quando a API retorna 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 401,
    } as Response);

    const res = await apiFetch("/appointments");

    expect(res.status).toBe(401);
    expect(useAuth.getState().user).toBeNull();
  });
});
