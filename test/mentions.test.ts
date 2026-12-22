// Who an owner's chat message is for: the `@` tags in its text.
import { describe, expect, test } from "bun:test";
import { parseMentions, tagAt } from "../src/shared/mentions.ts";

const roles = [
  { name: "implementer", maxInstances: 3 },
  { name: "review", maxInstances: 1 },
  { name: "qa-mobile", maxInstances: 1 },
];
const to = (text: string) => parseMentions(text, roles);

describe("parseMentions", () => {
  test("roles, instances and everyone, once each, in order", () => {
    expect(to("@review look, @implementer#2 fix it. @review again")).toEqual(["review", "implementer#2"]);
    expect(to("(@qa-mobile) and @implementer.")).toEqual(["qa-mobile", "implementer"]);
    expect(to("@all stop")).toEqual(["all"]);
    expect(to("@Review please")).toEqual(["review"]);
    expect(to("@review#1 the only one")).toEqual(["review"]);
  });

  test("unknown names and instances are plain text", () => {
    expect(to("@designer @implementer#4 @implementer#0 @implementer#22 @qa @review-old")).toEqual([]);
  });

  test("addresses, scoped packages and code are no tags", () => {
    expect(to("mail me@review.com or @review.com, use @review/ui, see a/@review")).toEqual([]);
    expect(to("run `@review` and\n```\n@implementer#2\n```\nthen @qa-mobile")).toEqual(["qa-mobile"]);
    expect(to("```\n@review in an open fence")).toEqual([]);
  });
});

test("tagAt finds the tag under the caret", () => {
  expect(tagAt("hi @impl", 8)).toEqual({ start: 3, query: "impl" });
  expect(tagAt("@", 1)).toEqual({ start: 0, query: "" });
  expect(tagAt("hi @implementer#2 x", 17)).toEqual({ start: 3, query: "implementer#2" });
  expect(tagAt("me@impl", 7)).toBeUndefined();
  expect(tagAt("@review ok", 10)).toBeUndefined();
});
