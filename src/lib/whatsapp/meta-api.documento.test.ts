import { afterEach, expect, it, vi } from "vitest";
import { sendDocumentFile } from "./meta-api";

afterEach(() => vi.unstubAllGlobals());
const args = { phoneNumberId: "pn", accessToken: "tok", to: "51969592121", file: new Uint8Array([1, 2]), mimeType: "application/x", filename: "a.docx", caption: "Hola" };

it("sube el archivo a Meta y lo manda por id, sin enlace", async () => {
  const f = vi.fn<(u: string, o: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "m1" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id: "w1" }] })));
  vi.stubGlobal("fetch", f);
  expect(await sendDocumentFile(args)).toEqual({ messageId: "w1" });
  expect(f.mock.calls[0][0]).toMatch(/\/pn\/media$/);
  const form = f.mock.calls[0][1].body as FormData;
  expect(form.get("messaging_product")).toBe("whatsapp");
  expect((form.get("file") as File).name).toBe("a.docx");
  expect(JSON.parse(f.mock.calls[1][1].body as string)).toMatchObject({ type: "document", document: { id: "m1", filename: "a.docx", caption: "Hola" } });
});

it("si la subida falla, no manda nada", async () => {
  const f = vi.fn(async () => new Response(JSON.stringify({ error: { message: "malo" } }), { status: 400 }));
  vi.stubGlobal("fetch", f);
  await expect(sendDocumentFile(args)).rejects.toThrow();
  expect(f).toHaveBeenCalledTimes(1);
});
