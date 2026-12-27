import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeChannelInput, parseDuration, chooseRandom } from "./core.js";
describe("helpers", () => {
  it("parses YouTube channel URLs and IDs", () => {
    assert.deepEqual(
      normalizeChannelInput("https://www.youtube.com/@example"),
      { type: "handle", value: "example" },
    );
    assert.equal(normalizeChannelInput("UC" + "a".repeat(22)).type, "id");
  });
  it("parses ISO video durations", () =>
    assert.equal(parseDuration("PT1H2M3S"), 3723));
  it("chooses a candidate and handles an empty pool", () => {
    assert.equal(
      chooseRandom(["a", "b"], () => 0.9),
      "b",
    );
    assert.equal(
      chooseRandom([], () => 0),
      undefined,
    );
  });
});
