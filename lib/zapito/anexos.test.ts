import { describe, expect, it, vi } from "vitest";

import {
  decodificarBase64Seguro,
  processarAnexosZapito,
  ZAPITO_MAX_ATTACHMENT_BYTES,
  zapitoAttachmentSchema,
} from "./anexos";

describe("Zapito — anexos (prints e PDFs)", () => {
  it("valida tipos permitidos e rejeita mime inválido", () => {
    expect(
      zapitoAttachmentSchema.safeParse({
        name: "erro.png",
        mime_type: "image/png",
        data_base64: Buffer.from("png").toString("base64"),
      }).success,
    ).toBe(true);

    expect(
      zapitoAttachmentSchema.safeParse({
        name: "script.exe",
        mime_type: "application/x-msdownload",
        data_base64: Buffer.from("bin").toString("base64"),
      }).success,
    ).toBe(false);
  });

  it("remove prefixo data URL e bloqueia arquivo acima de 5 MB", () => {
    const raw = `data:image/png;base64,${Buffer.from("ola-zapito").toString("base64")}`;
    const buf = decodificarBase64Seguro(raw);
    expect(buf.toString("utf8")).toBe("ola-zapito");

    const bigBase64 = Buffer.alloc(ZAPITO_MAX_ATTACHMENT_BYTES + 10, 65).toString("base64");
    expect(() => decodificarBase64Seguro(bigBase64)).toThrow(/5 MB/);
  });

  it("processa imagens como imageParts e extrai texto de PDF", async () => {
    const fakePdfExtract = vi.fn().mockResolvedValue("Pergunta 1: Qual o horário?\nResposta: 8h às 18h.");
    const res = await processarAnexosZapito(
      [
        {
          name: "print.webp",
          mime_type: "image/webp",
          data_base64: Buffer.from("webp-bytes").toString("base64"),
        },
        {
          name: "tabela.pdf",
          mime_type: "application/pdf",
          data_base64: Buffer.from("%PDF-1.4").toString("base64"),
        },
      ],
      fakePdfExtract,
    );

    expect(fakePdfExtract).toHaveBeenCalledTimes(1);
    expect(res.attachmentNames).toEqual(["print.webp", "tabela.pdf"]);
    expect(res.imageParts).toHaveLength(1);
    expect(res.imageParts[0]?.mediaType).toBe("image/webp");
    expect(res.pdfTextBlocks[0]).toContain("Pergunta 1: Qual o horário?");
  });
});
