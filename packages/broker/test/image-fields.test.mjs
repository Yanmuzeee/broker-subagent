import assert from "node:assert/strict";
import test from "node:test";
import { imageFields } from "../plugin/broker-subagent/dist/shared/images/image-fields.js";

const PNG = "data:image/png;base64,";
const JPEG = "data:image/jpeg;base64,";
const WEBP = "data:image/webp;base64,";
const SVG = "data:image/svg+xml;base64,";

const QUJD = "QUJD";
const REVGRw = "REVGRw==";
const R0hJSg = "R0hJSg==";
const S0xNTg = "S0xNTg==";
const T1BRUg = "T1BRUg==";
const Wg = "Wg==";

test("locates Responses input images and tool outputs in occurrence order and allows rewriting", () => {
  const body = {
    input: [
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: PNG + QUJD },
          { type: "input_image", image_url: PNG + QUJD, detail: "high" },
        ],
      },
      {
        type: "function_call_output",
        call_id: "call-1",
        output: [
          { type: "input_text", text: JPEG + REVGRw },
          { type: "input_image", image_url: JPEG + REVGRw },
        ],
      },
      {
        type: "custom_tool_call_output",
        call_id: "call-2",
        output: [{ type: "input_image", image_url: WEBP + R0hJSg }],
      },
    ],
  };

  const fields = imageFields(body);
  assert.equal(fields.length, 3);
  assert.equal(fields[0].object, body.input[0].content[1]);
  assert.equal(fields[0].key, "image_url");
  assert.equal(fields[0].prefix, PNG);
  assert.equal(fields[0].base64, QUJD);
  assert.equal(fields[1].object, body.input[1].output[1]);
  assert.equal(fields[1].key, "image_url");
  assert.equal(fields[1].prefix, JPEG);
  assert.equal(fields[1].base64, REVGRw);
  assert.equal(fields[2].object, body.input[2].output[0]);
  assert.equal(fields[2].key, "image_url");
  assert.equal(fields[2].prefix, WEBP);
  assert.equal(fields[2].base64, R0hJSg);

  const refs = ["1".repeat(64), "2".repeat(64), "3".repeat(64)];
  fields.forEach((field, index) => {
    field.object[field.key] = field.prefix + "@sha256:" + refs[index];
  });
  assert.equal(body.input[0].content[1].image_url, PNG + "@sha256:" + refs[0]);
  assert.equal(body.input[1].output[1].image_url, JPEG + "@sha256:" + refs[1]);
  assert.equal(body.input[2].output[0].image_url, WEBP + "@sha256:" + refs[2]);
  assert.deepEqual(imageFields(body), []);
});

test("locates Responses compact input and Chat Completions image_url forms", () => {
  const compact = {
    model: "gpt-subagent",
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_image", image_url: PNG + QUJD }],
      },
      {
        type: "function_call_output",
        call_id: "call-1",
        output: [{ type: "input_image", image_url: JPEG + REVGRw }],
      },
      { type: "compaction_trigger" },
    ],
  };
  const compactFields = imageFields(compact);
  assert.deepEqual(compactFields.map(({ key, prefix, base64 }) => ({ key, prefix, base64 })), [
    { key: "image_url", prefix: PNG, base64: QUJD },
    { key: "image_url", prefix: JPEG, base64: REVGRw },
  ]);

  const chat = {
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "inspect" },
          { type: "image_url", image_url: { url: PNG + QUJD, detail: "low" } },
          { type: "image_url", image_url: JPEG + REVGRw },
        ],
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [{
          type: "function",
          function: {
            name: "lookup",
            arguments: JSON.stringify({ type: "image_url", image_url: WEBP + R0hJSg }),
          },
        }],
      },
    ],
  };
  const chatFields = imageFields(chat);
  assert.equal(chatFields.length, 2);
  assert.equal(chatFields[0].object, chat.messages[0].content[1].image_url);
  assert.equal(chatFields[0].key, "url");
  assert.equal(chatFields[0].prefix, PNG);
  assert.equal(chatFields[0].base64, QUJD);
  assert.equal(chatFields[1].object, chat.messages[0].content[2]);
  assert.equal(chatFields[1].key, "image_url");
  assert.equal(chatFields[1].prefix, JPEG);
  assert.equal(chatFields[1].base64, REVGRw);
});

test("locates Messages image blocks and tool_result images without touching tool arguments", () => {
  const body = {
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: QUJD } },
          { type: "text", text: PNG + QUJD },
          {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: [
              { type: "text", text: "ok" },
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: REVGRw } },
            ],
          },
          {
            type: "tool_use",
            id: "tool-2",
            name: "lookup",
            input: {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: R0hJSg },
              content: [{
                type: "image",
                source: { type: "base64", media_type: "image/png", data: R0hJSg },
              }],
            },
          },
          { type: "image", source: { type: "base64", media_type: "application/pdf", data: S0xNTg } },
          { type: "image", source: { type: "url", url: "https://example.test/a.png" } },
          { type: "image", source: { type: "file", file_id: "file-1" } },
        ],
      },
    ],
  };

  const fields = imageFields(body);
  assert.equal(fields.length, 2);
  assert.equal(fields[0].object, body.messages[0].content[0].source);
  assert.equal(fields[0].key, "data");
  assert.equal(fields[0].prefix, "");
  assert.equal(fields[0].base64, QUJD);
  assert.equal(fields[1].object, body.messages[0].content[2].content[1].source);
  assert.equal(fields[1].key, "data");
  assert.equal(fields[1].prefix, "");
  assert.equal(fields[1].base64, REVGRw);
});

test("locates Gemini inlineData and inline_data image data only", () => {
  const body = {
    contents: [
      {
        role: "user",
        parts: [
          { text: "inspect" },
          { inlineData: { mimeType: "image/png", data: QUJD } },
          { inline_data: { mime_type: "image/webp", data: REVGRw } },
          { inlineData: { mimeType: "image/svg+xml", data: R0hJSg } },
          { inlineData: { mimeType: "application/pdf", data: S0xNTg } },
          { inline_data: { mime_type: "audio/wav", data: T1BRUg } },
          { inlineData: { mimeType: "video/mp4", data: Wg } },
          { inlineData: { data: Wg } },
          { inline_data: { data: Wg } },
          { functionCall: { name: "x", args: { inlineData: { mimeType: "image/png", data: Wg } } } },
          { functionResponse: { name: "x", response: { inlineData: { mimeType: "image/png", data: Wg } } } },
          { fileData: { fileUri: "https://example.test/a.png", mimeType: "image/png" } },
        ],
      },
    ],
  };

  const fields = imageFields(body);
  assert.equal(fields.length, 3);
  assert.equal(fields[0].object, body.contents[0].parts[1].inlineData);
  assert.equal(fields[0].key, "data");
  assert.equal(fields[0].prefix, "");
  assert.equal(fields[0].base64, QUJD);
  assert.equal(fields[1].object, body.contents[0].parts[2].inline_data);
  assert.equal(fields[1].key, "data");
  assert.equal(fields[1].prefix, "");
  assert.equal(fields[1].base64, REVGRw);
  assert.equal(fields[2].object, body.contents[0].parts[3].inlineData);
  assert.equal(fields[2].base64, R0hJSg);
});

test("accepts only standard padded-or-exact Base64 and image data URLs", () => {
  const dataUrlBody = (url) => ({
    input: [{ type: "input_image", image_url: url }],
  });
  const rawBody = (data, mime = "image/png") => ({
    messages: [{
      role: "user",
      content: [{ type: "image", source: { type: "base64", media_type: mime, data } }],
    }],
  });

  for (const base64 of [QUJD, "AAA=", "AA=="]) {
    assert.equal(imageFields(dataUrlBody(PNG + base64)).length, 1);
  }
  assert.equal(imageFields(dataUrlBody(SVG + QUJD)).length, 1);
  for (const base64 of [QUJD, "AAA=", "AA=="]) {
    assert.equal(imageFields(rawBody(base64)).length, 1);
  }

  const invalid = [
    "",
    "A",
    "AA",
    "AAA",
    "AAAAA",
    "AAAA=",
    "AA=A",
    "A===",
    "====",
    "AAA==",
    "AAAA====",
    "AA AA",
    "AA\nAA",
    "QU J",
    "QU\nJ",
    "AA-_",
    "QUJ@",
    "QUJ%",
    "@sha256:" + "a".repeat(64),
    QUJD + "@sha256:" + "a".repeat(64),
    QUJD + "\u0000",
  ];
  for (const base64 of invalid) {
    assert.deepEqual(imageFields(dataUrlBody(PNG + base64)), [], JSON.stringify(base64));
    assert.deepEqual(imageFields(rawBody(base64)), [], JSON.stringify(base64));
  }

  for (const url of [
    "data:image/png,QUJD",
    "data:image/png;base64",
    "data:image/png;base64,",
    "data:image/png;base64,@sha256:" + "a".repeat(64),
    "data:image/png;charset=utf-8;base64,QUJD",
    "data:image/png;base64;foo,QUJD",
    "data:image/;base64,QUJD",
    "data:application/pdf;base64,QUJD",
    "data:audio/wav;base64,QUJD",
    "data:video/mp4;base64,QUJD",
    "data:text/plain;base64,QUJD",
    "https://example.test/a.png",
    "http://example.test/a.png",
    "file:///tmp/a.png",
  ]) {
    assert.deepEqual(imageFields(dataUrlBody(url)), [], url);
  }

  assert.deepEqual(imageFields(rawBody(QUJD, "application/pdf")), []);
  assert.deepEqual(imageFields(rawBody(QUJD, "audio/wav")), []);
  assert.deepEqual(imageFields(rawBody(QUJD, "video/mp4")), []);
  assert.deepEqual(imageFields(rawBody(QUJD, "image/")), []);
  assert.deepEqual(imageFields(rawBody(QUJD, "image/png;charset=utf-8")), []);
});

test("ignores unsupported containers, ordinary objects, text, file_id and non-array roots", () => {
  const body = {
    instructions: PNG + QUJD,
    metadata: { input: [{ type: "input_image", image_url: PNG + QUJD }] },
    output: [{ type: "input_image", image_url: PNG + QUJD }],
    input: [
      {
        type: "function_call",
        call_id: "call-1",
        name: "lookup",
        arguments: JSON.stringify({
          content: [{ type: "input_image", image_url: PNG + QUJD }],
        }),
      },
      {
        type: "input_text",
        text: JSON.stringify({
          type: "image",
          source: { type: "base64", media_type: "image/png", data: QUJD },
        }),
      },
      {
        type: "message",
        role: "user",
        content: [
          {
            type: "text",
            text: PNG + QUJD,
            image_url: PNG + QUJD,
            extra: { content: [{ type: "input_image", image_url: PNG + QUJD }] },
          },
          { type: "input_image", image_url: "https://example.test/a.png", file_id: "file_1" },
          { type: "input_image", file_id: "file_2" },
          { type: "input_file", file_data: QUJD, file_id: "file_3" },
          {
            type: "image_url",
            image_url: {
              url: "https://example.test/b.png",
              metadata: {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: QUJD },
              },
            },
          },
          { type: "image_url", image_url: { url: PNG + QUJD, metadata: { content: [] } }, marker: "ignored" },
        ],
      },
    ],
    messages: "not-an-array",
    contents: { parts: [{ inlineData: { mimeType: "image/png", data: QUJD } }] },
  };

  // Only the final image_url object form in the message content is valid.
  const fields = imageFields(body);
  assert.equal(fields.length, 1);
  assert.equal(fields[0].object, body.input[2].content[5].image_url);
  assert.equal(fields[0].key, "url");
  assert.equal(fields[0].base64, QUJD);

  for (const value of [undefined, null, 0, true, "text", [], {}, { input: {} }, { messages: [1, null, "x"] }]) {
    assert.deepEqual(imageFields(value), []);
  }
});

test("guards deep and cyclic input and validates large base64 linearly", () => {
  let deep = { type: "input_image", image_url: PNG + QUJD };
  for (let index = 0; index < 20_000; index++) deep = { content: [deep] };
  assert.deepEqual(imageFields({ input: [deep] }), []);

  const cyclic = { type: "input_image", image_url: PNG + QUJD };
  cyclic.content = [cyclic];
  const cyclicFields = imageFields({ input: [cyclic] });
  assert.equal(cyclicFields.length, 1);
  assert.equal(cyclicFields[0].base64, QUJD);

  const large = QUJD.repeat(250_000);
  const largeBody = {
    messages: [{
      role: "user",
      content: [{ type: "image_url", image_url: { url: PNG + large } }],
    }],
  };
  const largeFields = imageFields(largeBody);
  assert.equal(largeFields.length, 1);
  assert.equal(largeFields[0].base64, large);

  const malformed = QUJD.repeat(249_999) + "QUJ@";
  const malformedBody = {
    messages: [{
      role: "user",
      content: [{ type: "image_url", image_url: { url: PNG + malformed } }],
    }],
  };
  assert.deepEqual(imageFields(malformedBody), []);
});
