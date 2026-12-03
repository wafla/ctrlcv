import assert from "node:assert/strict"
import test from "node:test"
import { shouldSendOnEnter } from "../lib/composer-keyboard.ts"

test("Enter sends while Shift+Enter, held keys, and Korean IME composition do not", () => {
  const event = { key: "Enter", shiftKey: false, repeat: false, isComposing: false, keyCode: 13 }
  assert.equal(shouldSendOnEnter(event), true)
  for (const override of [{ shiftKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }, { key: "a" }]) {
    assert.equal(shouldSendOnEnter({ ...event, ...override }), false)
  }
})
