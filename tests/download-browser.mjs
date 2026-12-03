export function browserDownload(t, window = {}, storage) {
  const state = { downloads: [], timers: [], revoked: [] }
  for (const [key, value] of Object.entries({ window, navigator: { storage }, document: {
    body: { appendChild(link) { link.attached = true } },
    createElement() { return { click() { if (!this.attached) throw new Error("Detached download link"); state.downloads.push(this) }, remove() { this.attached = false } } },
  } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key] })
  }
  t.mock.method(URL, "createObjectURL", (blob) => { state.blob = blob; return "blob:test" })
  t.mock.method(URL, "revokeObjectURL", (url) => state.revoked.push(url))
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { state.timers.push({ fn, ms }); return 1 })
  return state
}
