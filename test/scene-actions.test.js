import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { sceneActions } from "../src/scene-actions.js";

test("Scene bridge filters layouts and roles, pins the selected swipe and cancels on close", async () => {
  const dom = new JSDOM('<article data-part="character" data-message-id="m"><span></span></article>', { url: "http://localhost" });
  const before = { window: globalThis.window, document: globalThis.document };
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  const listeners = new Map(), decorators = new Map(), events = [], sent = [], rows = [{ id: "m", swipe_id: 3 }];
  let receive;
  const prefix = "quick_gen:scene:";
  const emit = (name, data) => {
    events.push({ name, data });
    if (name === prefix + "probe") emit(prefix + "availability", { version: 1, provider: "quick_gen", available: true });
    listeners.get(name)?.(data);
  };
  const bridge = sceneActions({
    events: { on(name, handler) { listeners.set(name, handler); return () => listeners.delete(name); }, emit },
    dom: { addStyle() {} }, messages: { getRecent: () => rows },
    ui: { registerDomDecorator({ mount, render }) { decorators.set(mount, render); return () => decorators.delete(mount); } },
    onBackendMessage(fn) { receive = fn; }, sendToBackend(m) { sent.push(m); },
  }, () => "chat");
  const card = document.querySelector("article"), node = card.firstChild;
  const mount = (mount, scope) => {
    const root = document.createElement("div");
    node.append(root);
    const dispose = decorators.get(mount)(root, { scope, mount, node });
    return { root, dispose };
  };
  try {
    const bubble = mount("message_actions", "message:m:actions");
    assert.equal(bubble.root.hidden, false);
    assert.equal(mount("message_footer", "message:m:bubble:footer").root.childElementCount, 0);
    const minimal = mount("message_footer", "message:m:minimal:footer");
    assert.equal(minimal.root.childElementCount, 1);
    minimal.dispose();
    for (const part of ["user", "streaming", "character"]) {
      card.dataset.part = part;
      await Promise.resolve();
      assert.equal(bubble.root.hidden, part !== "character");
    }
    card.className = "_hidden_123";
    await Promise.resolve();
    assert.ok(bubble.root.hidden);
    card.className = "";
    await Promise.resolve();
    bubble.root.firstChild.click();
    const read = sent.at(-1);
    assert.equal(read.swipeId, 3);
    const source = { swipeId: 3, token: "pinned", characters: [{ id: "ada", name: "Ada" }] };
    receive({ ...read, type: "story_scene_result", data: source });
    await Promise.resolve();
    const request = events.at(-1);
    assert.equal(request.name, prefix + "request");
    const envelope = { ...request.data, provider: "quick_gen" };
    emit(prefix + "result", { ...envelope, status: "opened" });
    const origin = "http://127.0.0.1:8188";
    window.localStorage.setItem("sce:living:settings:chat", JSON.stringify({ origin, portraits: [{ id: "ada", image: "portrait.png" }] }));
    emit(prefix + "action", { ...envelope, action: "assignment", characterId: "ada", origin });
    assert.equal(events.at(-1).data.data.image, "portrait.png");
    emit(prefix + "action", { ...envelope, action: "assignment", characterId: "ada", origin: "http://localhost:8189" });
    assert.equal(events.at(-1).data.data, null);
    emit(prefix + "action", { ...envelope, action: "prompt", input: { token: "wrong", messageId: "other" } });
    assert.equal(sent.at(-1).messageId, "m");
    assert.equal(sent.at(-1).token, "pinned");
    bridge.close();
    assert.equal(sent.at(-1).type, "story_scene_cancel");
    assert.equal(events.at(-1).name, prefix + "cancel");
    bubble.dispose();
  } finally {
    bridge.destroy();
    dom.window.close();
    Object.assign(globalThis, before);
  }
  assert.equal(decorators.size, 0);
  assert.equal(listeners.size, 0);
});
