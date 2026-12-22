import assert from "node:assert/strict";
import { test } from "node:test";
import { FairQueue } from "./fair-queue.ts";

function drain<T>(queue: FairQueue<T>): string[] {
  const keys: string[] = [];
  while (queue.size) keys.push(queue.take()!.key);
  assert.equal(queue.take(), undefined);
  return keys;
}

test("round robin across owners, FIFO within each owner", () => {
  const queue = new FairQueue<number>();
  queue.enqueue("a1", "a", 1);
  queue.enqueue("a2", "a", 2);
  queue.enqueue("b1", "b", 3);
  queue.enqueue("b2", "b", 4);
  queue.enqueue("c1", "c", 5);
  assert.equal(queue.size, 5);
  assert.deepEqual(drain(queue), ["a1", "b1", "c1", "a2", "b2"]);
  assert.equal(queue.size, 0);
});

test("duplicate keys preserve original owner, value, and position", () => {
  const queue = new FairQueue<number>();
  queue.enqueue("a1", "a", 1);
  queue.enqueue("a2", "a", 2);
  queue.enqueue("b1", "b", 3);
  queue.enqueue("a1", "other", 99);
  queue.enqueue("a2", "a", 99);
  assert.equal(queue.size, 3);
  assert.deepEqual(queue.take(), { key: "a1", value: 1 });
  assert.deepEqual(queue.take(), { key: "b1", value: 3 });
  assert.deepEqual(queue.take(), { key: "a2", value: 2 });
});

test("removal targets the exact key without changing remaining FIFO order", () => {
  const queue = new FairQueue<number>();
  for (let i = 1; i <= 4; i++) queue.enqueue(`a${i}`, "a", i);
  queue.enqueue("b1", "b", 5);
  assert.equal(queue.remove("missing"), false);
  assert.equal(queue.remove("a2"), true);
  assert.equal(queue.remove("a2"), false);
  assert.equal(queue.remove("a4"), true);
  assert.equal(queue.remove("b1"), true);
  assert.equal(queue.size, 2);
  assert.deepEqual(drain(queue), ["a1", "a3"]);
});

test("removed and dispatched keys can be reused", () => {
  const queue = new FairQueue<undefined>();
  queue.enqueue("", "", undefined);
  assert.equal(queue.remove(""), true);
  queue.enqueue("", "__proto__", undefined);
  assert.deepEqual(queue.take(), { key: "", value: undefined });
  queue.enqueue("", "constructor", undefined);
  assert.deepEqual(queue.take(), { key: "", value: undefined });
  assert.equal(queue.size, 0);
});

test("replenishment cannot bypass an already waiting owner", () => {
  const queue = new FairQueue<number>();
  queue.enqueue("a1", "a", 1);
  queue.enqueue("b1", "b", 2);
  assert.equal(queue.take()!.key, "a1");
  queue.enqueue("a2", "a", 3);
  assert.deepEqual(drain(queue), ["b1", "a2"]);
});

test("remember the last owner even when temporarily empty before next dispatch", () => {
  const queue = new FairQueue<number>();
  queue.enqueue("a1", "a", 1);
  assert.equal(queue.take()!.key, "a1");
  assert.equal(queue.take(), undefined);
  queue.enqueue("a2", "a", 2);
  queue.enqueue("b1", "b", 3);
  assert.deepEqual(drain(queue), ["b1", "a2"]);
});

test("new arrivals cannot starve owners already waiting", () => {
  const queue = new FairQueue<number>();
  queue.enqueue("a0", "a", 0);
  queue.enqueue("a1", "a", 1);
  queue.enqueue("b0", "b", 0);
  queue.enqueue("b1", "b", 1);
  const taken: string[] = [];
  for (let i = 0; i < 8; i++) {
    queue.enqueue(`new${i}`, `new${i}`, i);
    taken.push(queue.take()!.key);
  }
  assert.deepEqual(taken.slice(0, 6), ["a0", "b0", "new0", "a1", "new1", "b1"]);
  assert.equal(queue.size, 4);
});
