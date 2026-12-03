import assert from "node:assert/strict"
import test from "node:test"
import { ZipReader, BlobReader, Uint8ArrayWriter } from "@zip.js/zip.js"
import { archiveFileName, writeAttachmentArchive, saveAttachmentArchive } from "../lib/attachment-archive.ts"
import { encryptFile, encryptFileChunk } from "../lib/client-crypto.ts"
import { FILE_CHUNK_SIZE } from "../lib/client-file-transfer.ts"
import { browserDownload } from "./download-browser.mjs"

const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
const content = new Uint8Array(FILE_CHUNK_SIZE + 23).fill(37)
const encrypted = await Promise.all([0, 1].map((index) => encryptFileChunk(new Blob([content.subarray(index * FILE_CHUNK_SIZE, (index + 1) * FILE_CHUNK_SIZE)]), key)))
const old = await encryptFile(new File(["한글 파일"], "test.txt"), key)
const attachments = [
  { fileId: "new", fileName: "../한글.txt", mimeType: "application/octet-stream", size: content.length, transferVersion: "chunked-v1", chunkSize: FILE_CHUNK_SIZE, chunkCount: 2 },
  { fileId: "old", fileName: "한글.txt", mimeType: "text/plain", size: new TextEncoder().encode("한글 파일").length },
]

test("ZIP contains exact decrypted chunked and legacy files with safe unique names", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("/access?")) return Response.json({ token: "token" })
    if (url.includes("/old?")) return new Response(old)
    const offset = Number(new URL(url, "https://test").searchParams.get("offset"))
    return new Response(encrypted[offset / (FILE_CHUNK_SIZE + 28)])
  })
  const bytes = [], progress = []
  await writeAttachmentArchive({ attachments, encryptionKey: key, sessionId: "room",
    sink: { write: async (data) => bytes.push(new Uint8Array(data)) }, onProgress: (...args) => progress.push(args) })
  const reader = new ZipReader(new BlobReader(new Blob(bytes)), { useWebWorkers: false })
  const entries = await reader.getEntries()
  assert.deepEqual(entries.map((entry) => entry.filename), ["한글.txt", "한글 (2).txt"])
  assert.deepEqual(await entries[0].getData(new Uint8ArrayWriter()), content)
  assert.equal(new TextDecoder().decode(await entries[1].getData(new Uint8ArrayWriter())), "한글 파일")
  assert.deepEqual(progress.at(-1), [2, 2, 100])
  await reader.close()
})

test("a failed entry rejects the archive without hanging", { timeout: 5000 }, async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("expired", { status: 404 }))
  await assert.rejects(writeAttachmentArchive({ attachments, encryptionKey: key, sessionId: "room",
    sink: { write: async () => {} } }), /HTTP 404/)
})

test("a failed ZIP output rejects without hanging", { timeout: 5000 }, async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(old))
  await assert.rejects(writeAttachmentArchive({ attachments: [attachments[1]], encryptionKey: key, sessionId: "room",
    sink: { write: async () => { throw new Error("disk full") } } }), /disk full/)
})

test("archive names cannot traverse folders or collide on Windows", () => {
  const used = new Set()
  assert.equal(archiveFileName("../../CON.txt", used), "_CON.txt")
  assert.equal(archiveFileName("c:\\folder\\a?.txt", used), "a_.txt")
  assert.equal(archiveFileName("A?.txt", used), "A_ (2).txt")
  assert.equal(archiveFileName("..", used), "file")
})

test("the all-files action delivers one usable ZIP on a browser without file-system access", async (t) => {
  const state = browserDownload(t)
  t.mock.method(globalThis, "fetch", async () => new Response(old))
  await saveAttachmentArchive({ attachments: [attachments[1]], encryptionKey: key, sessionId: "room", fileName: "CtrlCV-room.zip" })
  assert.equal(state.downloads.length, 1)
  assert.equal(state.downloads[0].download, "CtrlCV-room.zip")
  assert.equal(state.blob.type, "application/zip")
  const reader = new ZipReader(new BlobReader(state.blob), { useWebWorkers: false })
  const entries = await reader.getEntries()
  assert.equal(new TextDecoder().decode(await entries[0].getData(new Uint8ArrayWriter())), "한글 파일")
  await reader.close()
})

test("empty archives and invalid file sizes are rejected before saving", async () => {
  const options = { attachments: [], encryptionKey: key, sessionId: "room", fileName: "all.zip" }
  await assert.rejects(saveAttachmentArchive(options), /No files/)
  await assert.rejects(saveAttachmentArchive({ ...options, attachments: [{ ...attachments[0], size: -1 }] }), /Invalid file size/)
})
