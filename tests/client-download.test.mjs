import assert from "node:assert/strict"
import test from "node:test"
import { saveGeneratedDownload, BLOB_DOWNLOAD_LIMIT } from "../lib/client-download.ts"
import { browserDownload } from "./download-browser.mjs"

const options = { fileName: "한글.txt", mimeType: "text/plain", estimatedSize: 5,
  produce: async (sink) => { await sink.write(new TextEncoder().encode("hello")) } }

for (const name of ["NotAllowedError", "SecurityError", "NotSupportedError", "TypeError"]) {
  for (const stage of ["picker", "createWritable"]) {
    test(`${name} from ${stage} falls back to a normal browser download`, async (t) => {
      const denied = () => { throw new DOMException("platform restriction", name) }
      const state = browserDownload(t, { showSaveFilePicker: stage === "picker" ? denied : async () => ({ createWritable: denied }) })
      await saveGeneratedDownload(options)
      assert.equal(await state.blob.text(), "hello")
      assert.equal(state.downloads[0].download, "한글.txt")
      assert.equal(state.revoked.length, 0)
      assert.equal(state.timers[0].ms, 60000)
      state.timers[0].fn()
      assert.deepEqual(state.revoked, ["blob:test"])
    })
  }
}

test("browsers without a picker can download", async (t) => {
  const state = browserDownload(t)
  await saveGeneratedDownload(options)
  assert.equal(await state.blob.text(), "hello")
})

test("cancelling a save dialog does not start a download", async (t) => {
  const state = browserDownload(t, { showSaveFilePicker: async () => { throw new DOMException("cancel", "AbortError") } })
  let produced = false
  await assert.rejects(saveGeneratedDownload({ ...options, produce: async () => { produced = true } }), { name: "AbortError" })
  assert.equal(produced, false)
  assert.equal(state.downloads.length, 0)
})

test("disk failure aborts instead of retrying as a browser download", async (t) => {
  let aborted = false
  const state = browserDownload(t, { showSaveFilePicker: async () => ({ createWritable: async () => ({
    write: async () => { throw new DOMException("full", "QuotaExceededError") },
    close: async () => assert.fail("must not close"), abort: async () => { aborted = true },
  }) }) })
  await assert.rejects(saveGeneratedDownload(options), { name: "QuotaExceededError" })
  assert.equal(aborted, true)
  assert.equal(state.downloads.length, 0)
})

test("large downloads use private disk storage and clean up temporary files", async (t) => {
  const writes = [], removed = [], created = []
  let closed = false
  const folder = {
    async *keys() { yield "ctrlcv-1-abc"; yield "unrelated" },
    removeEntry: async (name) => { removed.push(name) },
    getFileHandle: async (name) => { created.push(name); return {
      createWritable: async () => ({ write: async (data) => writes.push(data), close: async () => { closed = true }, abort: async () => {} }),
      getFile: async () => { assert.equal(closed, true); return new Blob(writes) },
    } },
  }
  const state = browserDownload(t, {}, { getDirectory: async () => ({ getDirectoryHandle: async () => folder }) })
  await saveGeneratedDownload({ ...options, estimatedSize: BLOB_DOWNLOAD_LIMIT + 1 })
  assert.equal(await state.blob.text(), "hello")
  assert.deepEqual(removed, ["ctrlcv-1-abc"])
  assert.equal(state.timers[0].ms, 600000)
  state.timers[0].fn()
  assert.deepEqual(removed, ["ctrlcv-1-abc", created[0]])
})

test("unsupported large downloads fail before fetching file data", async (t) => {
  browserDownload(t)
  await assert.rejects(saveGeneratedDownload({ ...options, estimatedSize: BLOB_DOWNLOAD_LIMIT + 1,
    produce: async () => assert.fail("must not fetch") }), /cannot save a file this large/)
})

test("invalid size is rejected", async () => {
  await assert.rejects(saveGeneratedDownload({ ...options, estimatedSize: NaN }), /Invalid download size/)
})
