export const BLOB_DOWNLOAD_LIMIT = 512 * 1024 * 1024
const DISK_STAGING_THRESHOLD = 128 * 1024 * 1024

export interface DownloadSink {
  write(data: Uint8Array): Promise<void>
}
interface WritableFile extends DownloadSink {
  close(): Promise<void>
  abort(): Promise<void>
}
type Picker = (options: { suggestedName: string }) => Promise<{ createWritable(): Promise<WritableFile> }>

function isUnavailable(error: unknown) {
  return error instanceof Error && ["NotAllowedError", "SecurityError", "NotSupportedError", "TypeError"]
    .includes(error.name)
}

function startBrowserDownload(blob: Blob, fileName: string, cleanup?: () => void) {
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement("a")
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    try { link.click() } finally { link.remove() }
  } catch (error) {
    URL.revokeObjectURL(url)
    cleanup?.()
    throw error
  }
  // Browsers (particularly mobile Safari) may consume the URL after click returns.
  setTimeout(() => { URL.revokeObjectURL(url); cleanup?.() }, cleanup ? 10 * 60 * 1000 : 60000)
}

async function openPrivateDiskSink() {
  const root = await navigator.storage.getDirectory()
  const folder = await root.getDirectoryHandle("ctrlcv-download-staging", { create: true })
  // Recover only our stale temporary files after a tab/browser crash.
  const entries = folder as FileSystemDirectoryHandle & { keys(): AsyncIterableIterator<string> }
  for await (const name of entries.keys()) {
    const match = /^ctrlcv-(\d+)-[a-f0-9-]+$/.exec(name)
    if (match && Date.now() - Number(match[1]) > 60 * 60 * 1000) {
      await folder.removeEntry(name).catch(() => {})
    }
  }
  const name = `ctrlcv-${Date.now()}-${crypto.randomUUID()}`
  const handle = await folder.getFileHandle(name, { create: true })
  const remove = () => { void folder.removeEntry(name).catch(() => {}) }
  try {
    const writable = await handle.createWritable()
    return { writable: { write: (data: Uint8Array) => writable.write(new Uint8Array(data)) }, finish: async (fileName: string) => {
      await writable.close()
      startBrowserDownload(await handle.getFile(), fileName, remove)
    }, abort: async () => { await writable.abort().catch(() => {}); remove() } }
  } catch (error) { remove(); throw error }
}

// Select the output before any network/import awaits so desktop pickers retain
// their required user activation. Never retry a partial or failed disk write.
export async function saveGeneratedDownload(options: {
  fileName: string
  mimeType: string
  estimatedSize: number
  produce: (sink: DownloadSink) => Promise<void>
}) {
  const { fileName, mimeType, estimatedSize, produce } = options
  if (!Number.isSafeInteger(estimatedSize) || estimatedSize < 0) throw new Error("Invalid download size.")
  let disk: { writable: DownloadSink; finish: (name: string) => Promise<void>; abort: () => Promise<void> } | null = null
  const picker = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker
  if (typeof picker === "function") {
    try {
      const handle = await picker.call(window, { suggestedName: fileName })
      const writable = await handle.createWritable()
      disk = { writable, finish: () => writable.close(), abort: () => writable.abort() }
    } catch (error) {
      // Cancelling the picker must not unexpectedly download a file anyway.
      if (!isUnavailable(error)) throw error
    }
  }
  // OPFS is private browser storage, not the permission-gated system file picker.
  // It provides a disk-backed fallback for multi-GB downloads on supported devices.
  if (!disk && estimatedSize > DISK_STAGING_THRESHOLD &&
      typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function") {
    try { disk = await openPrivateDiskSink() }
    catch (error) {
      if (estimatedSize > BLOB_DOWNLOAD_LIMIT) {
        throw new Error("This device could not reserve temporary storage. Free up storage or download a smaller file.", { cause: error })
      }
    }
  }
  if (disk) {
    try { await produce(disk.writable); await disk.finish(fileName) }
    catch (error) { await disk.abort().catch(() => {}); throw error }
    return
  }
  if (estimatedSize > BLOB_DOWNLOAD_LIMIT) {
    throw new Error("This browser cannot save a file this large. Use a browser with direct or temporary file storage, or download smaller files separately.")
  }
  const chunks: BlobPart[] = []
  let bytes = 0
  await produce({ write: async (data) => {
    bytes += data.byteLength
    if (bytes > BLOB_DOWNLOAD_LIMIT) throw new Error("Download exceeds this browser's memory-safe limit. Download smaller files separately.")
    chunks.push(new Uint8Array(data).buffer)
  } })
  startBrowserDownload(new Blob(chunks, { type: mimeType }), fileName)
}
