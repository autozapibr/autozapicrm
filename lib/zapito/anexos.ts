/**
 * Processamento seguro de anexos (imagens/prints e PDFs) enviados ao Zapito.
 *
 * Imagens seguem como partes multimodais na última mensagem ao modelo; PDFs têm
 * o texto extraído em memória via `extractPdfText` (nunca salvos em base64 no banco).
 */
import { z } from "zod";

import { extractPdfText, PdfExtractError } from "@/lib/ai/rag/extractors/pdf";

export const ZAPITO_MAX_ATTACHMENTS = 3;
export const ZAPITO_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ZAPITO_MAX_PDF_TEXT_CHARS = 12_000;

export const ZAPITO_ALLOWED_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
] as const;

export const zapitoAttachmentSchema = z.object({
  name: z.string().trim().min(1).max(160),
  mime_type: z.enum(ZAPITO_ALLOWED_MIME_TYPES),
  data_base64: z.string().min(1).max(Math.ceil((ZAPITO_MAX_ATTACHMENT_BYTES * 4) / 3) + 512),
});

export type ZapitoAttachmentInput = z.infer<typeof zapitoAttachmentSchema>;

export interface ZapitoImagePart {
  type: "image";
  image: Uint8Array;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
}

export interface ZapitoAnexosProcessados {
  pdfTextBlocks: string[];
  imageParts: ZapitoImagePart[];
  attachmentNames: string[];
}

export function decodificarBase64Seguro(raw: string): Buffer {
  const cleaned = raw.replace(/^data:[^;]+;base64,/i, "").trim();
  if (!cleaned) {
    throw new Error("Anexo vazio.");
  }
  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.byteLength === 0) {
    throw new Error("Conteúdo do anexo inválido.");
  }
  if (buffer.byteLength > ZAPITO_MAX_ATTACHMENT_BYTES) {
    throw new Error("Anexo excede o limite de 5 MB.");
  }
  return buffer;
}

export async function processarAnexosZapito(
  attachments: readonly ZapitoAttachmentInput[],
  extractPdf: (buf: Buffer) => Promise<string> = extractPdfText,
): Promise<ZapitoAnexosProcessados> {
  const pdfTextBlocks: string[] = [];
  const imageParts: ZapitoImagePart[] = [];
  const attachmentNames: string[] = [];

  for (const att of attachments.slice(0, ZAPITO_MAX_ATTACHMENTS)) {
    const buffer = decodificarBase64Seguro(att.data_base64);
    attachmentNames.push(att.name);

    if (att.mime_type === "application/pdf") {
      try {
        const text = (await extractPdf(buffer)).trim();
        if (!text) {
          pdfTextBlocks.push(
            `[PDF "${att.name}": nenhum texto selecionável foi encontrado no arquivo.]`,
          );
        } else {
          const truncated =
            text.length > ZAPITO_MAX_PDF_TEXT_CHARS
              ? `${text.slice(0, ZAPITO_MAX_PDF_TEXT_CHARS)}\n[...conteúdo do PDF truncado em ${ZAPITO_MAX_PDF_TEXT_CHARS} caracteres...]`
              : text;
          pdfTextBlocks.push(`[Conteúdo extraído do PDF "${att.name}"]\n${truncated}`);
        }
      } catch (err) {
        const reason =
          err instanceof PdfExtractError && err.motivo === "sem_texto"
            ? "O PDF parece ser escaneado/imagem sem texto selecionável."
            : "Não foi possível ler o conteúdo deste PDF.";
        pdfTextBlocks.push(`[PDF "${att.name}": ${reason}]`);
      }
      continue;
    }

    imageParts.push({
      type: "image",
      image: new Uint8Array(buffer),
      mediaType: att.mime_type,
    });
  }

  return { pdfTextBlocks, imageParts, attachmentNames };
}
