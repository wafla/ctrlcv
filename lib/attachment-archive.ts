import type { ChunkedAttachmentInfo } from "@/lib/client-file-transfer"
import { writeDecryptedAttachment } from "@/lib/client-file-transfer"
import { saveGeneratedDownload, type DownloadSink } from "@/lib/client-download"

export function archiveFileName(name: string, used: Set<string>) {
  let base = name.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f<>:"|?*]/g, "_").replace(/[. ]+$/, "").trim().slice(0, 180) || "file"
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = `_${base}`
  const dot = base.lastIndexOf(".")
  const stem = dot > 0 ? base.slice(0, dot) : base
  const extension = dot > 0 ? base.slice(dot) : ""
  let candidate = base
  for (let number = 2; used.has(candidate.toLowerCase()); number++) candidate = `${stem} (${number})${extension}`
  used.add(candidate.toLowerCase())
  return candidate
}

export async function writeAttachmentArchive(options: {
  attachments: ChunkedAttachmentInfo[]
  encryptionKey: CryptoKey
  sessionId: string
  sink: DownloadSink
  onProgress?: (completed: number, total: number, percent: number) => void
}) {
  const { ZipWriter } = await import("@zip.js/zip.js")
  const { attachments, encryptionKey, sessionId, sink, onProgress } = options
  const zip = new ZipWriter(new WritableStream<Uint8Array>({ write: (data) => sink.write(data) }), {
    level: 0, useWebWorkers: false, preventClose: true,
  })
  const used = new Set<string>()
  for (let index = 0; index < attachments.length; index++) {
    const attachment = attachments[index]
    const bridge = new TransformStream<Uint8Array, Uint8Array>()
    const writer = bridge.writable.getWriter()
    // Attach a rejection handler immediately so corrupt/network-failed entries
    // never create an unhandled promise rejection or a completed partial ZIP.
    const added = zip.add(archiveFileName(attachment.fileName, used), bridge.readable).then(
      () => ({ ok: true as const }),
      (error) => { void writer.abort(error).catch(() => {}); return { ok: false as const, error } },
    )
    try {
      await writeDecryptedAttachment({ attachment, encryptionKey, sessionId,
        onProgress: (percent) => onProgress?.(index, attachments.length, percent),
      }, (data) => writer.write(data))
      await writer.close()
      const result = await added
      if (!result.ok) throw result.error
      onProgress?.(index + 1, attachments.length, index + 1 === attachments.length ? 100 : 0)
    } catch (error) {
      await writer.abort(error).catch(() => {})
      await added
      throw error
    } finally { writer.releaseLock() }
  }
  await zip.close()
}

export async function saveAttachmentArchive(options: {
  attachments: ChunkedAttachmentInfo[]
  encryptionKey: CryptoKey
  sessionId: string
  fileName: string
  onProgress?: (completed: number, total: number, percent: number) => void
}) {
  if (options.attachments.length === 0) throw new Error("No files to download.")
  let size = 0
  for (const attachment of options.attachments) {
    if (!Number.isSafeInteger(attachment.size) || attachment.size < 0) throw new Error("Invalid file size.")
    size += attachment.size + 4096 // conservative allowance per ZIP entry
  }
  if (!Number.isSafeInteger(size)) throw new Error("Archive is too large.")
  await saveGeneratedDownload({ fileName: options.fileName, mimeType: "application/zip", estimatedSize: size,
    produce: (sink) => writeAttachmentArchive({ ...options, sink }),
  })
}
