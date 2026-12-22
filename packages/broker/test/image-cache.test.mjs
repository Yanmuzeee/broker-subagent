import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ImageCache, CACHE_HEADER } from "../plugin/broker-subagent/dist/shared/images/image-cache.js";
import { parseConfig } from "../plugin/broker-subagent/dist/config.js";
import { runtimeIdFor } from "../plugin/broker-subagent/dist/app-server.js";

const prefix = "data:image/png;base64,";
const example = "YWJj";
const digest = "35d95694d3f160215db293c7899daa5907837838fb4b8119ed713e32446c1266";
const other = "iVBORw==";
const otherDigest = createHash("sha256").update(other).digest("hex");
const block = value => ({type:"input_image", image_url: prefix + value, detail:"high"});
const body = (...values) => Buffer.from(JSON.stringify({
  model: "gpt-subagent", stream: true,
  input: [{type:"function_call_output", call_id:"keep-me", output: values.map(block)}],
}));
const original = body(example);
const hit = body("@sha256:" + digest);
const reply = (statusCode = 200, marker = "ok-v1", extras = {}) => ({
  statusCode, headers: { [CACHE_HEADER]:marker, ...extras },
  destroyed:false, destroy() {this.destroyed = true;},
});

async function expect(cache, input, expected, v1 = true, response = reply()) {
  let attempts = 0;
  const result = await cache.post(input, async (bytes, header) => {
    attempts++;
    assert.deepEqual(bytes, expected);
    assert.equal(header, v1);
    return response;
  });
  assert.equal(result, response);
  assert.equal(attempts, 1);
}

test("imageCache defaults to auto and can be disabled without losing worker history", () => {
  const route = options => parseConfig({routes:{r:{model:"m",description:"d",provider:"p",
    baseUrl:"https://example.test/v1", ...options}}}, "/tmp/test.json").routes[0];
  assert.equal(route({image_cache:"off"}).imageCache,"off");
  assert.equal(route({imageCache:"auto"}).imageCache,"auto");
  assert.equal(runtimeIdFor(route({}),"read-only"),runtimeIdFor(route({imageCache:"off"}),"read-only"));
  for (const invalid of [false, "force", "on", null, {}, 1]) {
    assert.throws(() => route({imageCache:invalid}), /imageCache/);
  }
  assert.throws(() => route({image_cache:"off", imageCache:"auto"}), /only once/);
});

test("first request stays complete, hits preserve mixed images, MIME, padding, order and tool IDs", async () => {
  const cache = new ImageCache();
  const repeated = body(example, example);
  await expect(cache, repeated, repeated);
  const mixed = body(other, example, other);
  await expect(cache, mixed, body(other, "@sha256:"+digest, "@sha256:"+otherDigest),true,
    reply(201, "ok-v1", {"x-xinlab-image-hits":"2","x-xinlab-image-saved-bytes":"1048576"}));
  await expect(cache, mixed, body("@sha256:"+otherDigest, "@sha256:"+digest, "@sha256:"+otherDigest));
  assert.deepEqual(cache.view(), {status:"supported",hits:2,savedBytes:1048576,retries:0});
  const escaped = Buffer.from(original.toString().replace(example, "Y\\u0057Jj").replace('"keep-me"', '900719925474099312345'));
  await expect(cache, escaped, Buffer.from(hit.toString().replace('"keep-me"', '900719925474099312345')));
  assert.deepEqual(original, body(example));
});

test("only complete uploads renew individual 25 minute deadlines", async () => {
  let minute = 0;
  const cache = new ImageCache(() => minute * 60_000);
  await expect(cache, original, original);
  minute = 24;
  await expect(cache, body(example,other), body("@sha256:"+digest,other));
  minute = 25;
  await expect(cache, body(example,other), body(example,"@sha256:"+otherDigest));
  minute = 49;
  await expect(cache, body(example,other), body("@sha256:"+digest,other));
});

test("unsupported or downgraded gateways receive full payloads and cool down without a probe request", async () => {
  let minute = 0;
  const cache = new ImageCache(() => minute * 60_000);
  await expect(cache, original, original);
  await expect(cache, original, hit, true, reply(200, ""));
  assert.equal(cache.status, "cooldown");
  minute = 14;
  await expect(cache, original, original, false);
  minute = 15;
  await expect(cache, original, original);
  await expect(cache, original, hit);
  await expect(cache, original, hit, true, reply(400, ""));
  await expect(cache, original, original, false);
});

test("late parallel confirmation cannot re-enable a downgraded route", async () => {
  const cache = new ImageCache();
  const held = Promise.withResolvers();
  const inFlight = cache.post(original, () => held.promise);
  await expect(cache, original, original, true, reply(200,""));
  held.resolve(reply());
  await inFlight;
  await expect(cache, original, original, false);
});

test("only 412 miss-v1 closes and retries once with the exact original bytes and v1 header", async () => {
  for (const end of [reply(),reply(412,"miss-v1"),reply(500,"ok-v1")]) {
    const cache = new ImageCache();
    await expect(cache, original, original);
    const miss = reply(412, "miss-v1");
    const full = Buffer.from(" \n" + body(example,other) + " ");
    let calls = 0;
    assert.equal(await cache.post(full, async (bytes, v1) => {
      assert.equal(v1, true);
      if (++calls === 1) {
        assert.deepEqual(bytes, body("@sha256:"+digest,other));
        return miss;
      }
      assert.equal(miss.destroyed, true);
      assert.equal(bytes, full);
      return end;
    }), end);
    assert.equal(calls, 2);
    assert.equal(cache.view().retries, 1);
    assert.equal(end.destroyed, false);
    await expect(cache, original, end.statusCode === 200 ? hit : original);
  }
});

test("errors, non-matching status/header pairs and interrupted transfers never trigger replay", async () => {
  for (const response of [reply(412,""),reply(412,"ok-v1"),reply(429,"miss-v1"),reply(200,"miss-v1"),reply(503)]) {
    const cache = new ImageCache();
    await expect(cache, original, original, true, response);
    assert.notEqual(cache.status, "supported");
    await expect(cache, original, original, cache.status !== "cooldown");
  }
  let calls = 0;
  const cache = new ImageCache();
  await expect(cache, original, original);
  await assert.rejects(cache.post(original, async () => { calls++; throw Error("timeout"); }), /timeout/);
  assert.equal(calls,1);
  await expect(cache, original, original);
});

test("bypass text, malformed JSON, non-image data and more than 512 positions", async () => {
  const cache = new ImageCache();
  for (const input of [Buffer.from("not JSON base64"), Buffer.from('{"input":"ordinary text"}'),
      Buffer.from(JSON.stringify({input:[{type:"input_text",text:prefix + example}]})),
      body(...Array(513).fill(example))]) {
    await expect(cache, input, input, false);
    assert.equal(cache.status, "unknown");
  }
});

test("eviction bounds the digest index, without refreshing earlier reference hits", async () => {
  const cache = new ImageCache();
  const encoded = i => Buffer.from("picture-" + i).toString("base64");
  for (let i = 0; i < 8; ++i) {
    const batch = body(...Array.from({length:512},(_,j) => encoded(512*i+j)));
    await expect(cache,batch,batch);
  }
  const oldest = body(encoded(0));
  const hash = createHash("sha256").update(encoded(0),"ascii").digest("hex");
  await expect(cache,oldest,body("@sha256:"+hash));
  await expect(cache,original,original);
  await expect(cache,oldest,oldest);
});
