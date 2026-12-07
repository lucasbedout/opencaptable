import "server-only";
import { extractText, getDocumentProxy } from "unpdf";

/** Text and page count of a PDF, extracted locally (no AI, no network). */
export async function pdfText(bytes: Uint8Array): Promise<{ text: string; pages: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(pdf, { mergePages: true });
  return { text: (Array.isArray(text) ? text.join("\n") : text).replace(/[ \t]+\n/g, "\n").trim(), pages: totalPages };
}
