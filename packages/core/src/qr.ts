// QR code generation — Phase 9, Prompt 9.2.
// Thin wrapper over the small `qrcode` library (pure JS, no native
// deps). The QR encodes the bio page URL (or any URL the user
// pastes); the PNG is a data URL for download, the SVG is inlineable.
import QRCode from "qrcode";

export async function qrPngDataUrl(text: string, width = 256): Promise<string> {
  if (!text.trim()) throw new Error("qr: text is required");
  return QRCode.toDataURL(text.trim(), { width, margin: 1 });
}

export async function qrSvg(text: string): Promise<string> {
  if (!text.trim()) throw new Error("qr: text is required");
  return QRCode.toString(text.trim(), { type: "svg", margin: 1 });
}
