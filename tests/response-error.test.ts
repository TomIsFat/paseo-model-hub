import test from "node:test";
import assert from "node:assert/strict";
import { ResponseErrorDetector } from "../server/response-error";

const failure = "\n⚠ agent executor error: generating and executing: Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []\n";

test("executor error envelope is detected whole or split at any character boundary", () => {
  for (let split = 0; split <= failure.length; split++) {
    const detector = new ResponseErrorDetector(true);
    detector.text(failure.slice(0, split), "reply");
    detector.text(failure.slice(split), "reply");
    assert.equal(detector.detected, true);
  }
  const detector = new ResponseErrorDetector(true);
  for (const c of failure.replace("⚠", "⚠️")) detector.text(c);
  assert.equal(detector.detected, true);
  assert.ok(!JSON.stringify(detector).includes("Error 404"));
});

test("ordinary explanations, quoted errors and unsupported providers are not failures", () => {
  for (const text of ["HTTP 404 means not found", "A 429 may mean rate limiting", `The error was: ${failure}`,
    `\`\`\`\n${failure}\n\`\`\``, `> ${failure}`, '⚠ Check your settings',
    '⚠ agent executor error: an example, not the execution envelope']) {
    const detector = new ResponseErrorDetector(true);
    for (const c of text) detector.text(c, "reply");
    assert.equal(detector.detected, false, text);
  }
  const disabled = new ResponseErrorDetector(false);
  disabled.text(failure, "reply");
  assert.equal(disabled.detected, false);
});

test("a later error message is detected but ordinary prose in one message is never re-scanned", () => {
  const detector = new ResponseErrorDetector(true);
  detector.text("I will check.", "intro");
  detector.text(failure, "intro");
  assert.equal(detector.detected, false);
  detector.text(failure, "error");
  assert.equal(detector.detected, true);
  const noId = new ResponseErrorDetector(true);
  noId.text("intro");
  noId.boundary();
  noId.text(failure);
  assert.equal(noId.detected, true);
});

test("prefix memory and work remain bounded for large or whitespace-only messages", () => {
  const detector = new ResponseErrorDetector(true);
  for (let i = 0; i < 10000; i++) detector.text(" ".repeat(1000), "reply");
  detector.text(failure, "reply");
  assert.equal(detector.detected, false);
  assert.ok(JSON.stringify(detector).length < 400);
  detector.text(failure, "next");
  assert.equal(detector.detected, true);
  const longId = new ResponseErrorDetector(true);
  longId.text(failure, "x".repeat(10000));
  assert.equal(longId.detected, false);
  assert.ok(JSON.stringify(longId).length < 400);
});
