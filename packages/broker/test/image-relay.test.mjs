import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { ImageRelay } from "../plugin/broker-subagent/dist/image-relay.js";

const header = "x-xinlab-image-cache";
const relayHeader = "x-broker-relay";
const full = JSON.stringify({model:"gpt-subagent", stream:true,
  input:[{type:"input_image", image_url:"data:image/png;base64,YWJj", detail:"high"}]});
const reduced = full.replace("YWJj", "@sha256:35d95694d3f160215db293c7899daa5907837838fb4b8119ed713e32446c1266");

async function harness(t, handle) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ headers: req.headers, path: req.url, body: Buffer.concat(chunks).toString() });
    if (handle) return handle(req, res, requests.length);
    res.writeHead(200, { [header]: "ok-v1" }).end("accepted");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/provider/v1";
  const route = {id:"first", baseUrl, envHttpHeaders:{"X-Tenant":"TENANT"}};
  const alias = {...route, id:"second"};
  const other = {...route, id:"other", baseUrl: baseUrl + "/other"};
  const relay = new ImageRelay({}, [route, alias, other]);
  t.after(async () => {await relay.close(); server.close(); server.closeAllConnections();});
  const binding = await relay.bind(route);
  assert.ok(binding);
  const post = (options = {}) => {
    const {token,baseUrl} = options.binding ?? binding;
    const bytes = options.body ?? full;
    return fetch(baseUrl + (options.path ?? "/responses"), {
      method:"POST", redirect:"manual", signal:options.signal,
      body: options.chunks ? ReadableStream.from([Buffer.from(bytes)]) : bytes,
      duplex:"half",
      headers:{[relayHeader]:token, "content-type":"application/json", authorization:"Bearer example",
        "x-tenant":"one", ...options.headers},
    });
  };
  return {post, binding, requests, route, alias, other, relay};
}

test("loopback capability and fixed addresses, with identity sharing across worker runtimes", async t => {
  const {post, binding, requests, route, alias, other, relay} = await harness(t);
  assert.equal((await post({headers:{[relayHeader]:"forged"}})).status,403);
  assert.equal((await post({path:"//example.test/other"})).status,403);
  assert.equal(requests.length,0);
  assert.deepEqual(await relay.bind({...route, reasoningEffort:"high"}),binding);
  assert.equal(await (await post()).text(),"accepted");
  assert.equal(requests[0].headers.authorization,"Bearer example");
  assert.equal(requests[0].headers[relayHeader],undefined);
  assert.equal(requests[0].headers[header],"v1");
  assert.equal(requests[0].headers["x-tenant"],"one");
  assert.equal(requests[0].path,"/provider/v1/responses");
  assert.equal(requests[0].body,full);
  assert.equal(relay.view(route).status,"supported");
  const second = await relay.bind(alias);
  assert.notEqual(second.token,binding.token);
  await post({binding:second, path:"/responses/compact?mode=1"});
  assert.equal(requests[1].body,reduced);
  assert.equal(requests[1].path,"/provider/v1/responses/compact?mode=1");
  await post({headers:{authorization:"Bearer different"}});
  await post({headers:{"x-tenant":"two"}});
  await post({headers:{"chatgpt-account-id":"different"}});
  await post({binding:await relay.bind(other)});
  for (const request of requests.slice(2)) assert.equal(request.body,full);
  await post({chunks:true});
  assert.equal(requests.at(-1).body,reduced);
  assert.ok(!JSON.stringify(relay.view(route)).includes("example"));
});

test("unsupported provider cooldown, raw compressed passthrough and plain non-image requests",async t => {
  const {post, requests, relay, route} = await harness(t, (_,res) => res.writeHead(200).end("ok"));
  await post({body:'{"input":"plain"}'});
  await post({headers:{"content-encoding":"zstd"}});
  await post({path:"/something"});
  await post();
  await post();
  assert.deepEqual(requests.map(r=>r.headers[header]),[undefined,undefined,undefined,"v1",undefined]);
  assert.equal(requests[1].headers["content-encoding"],"zstd");
  for (const req of requests.slice(1)) assert.equal(req.body,full);
  assert.equal(relay.view(route).status,"cooldown");
});

test("strict cache miss restores full POST once, strips redirect location and stops on a second miss", async t => {
  const {post,requests,relay,route} = await harness(t, (_,res,n) => {
    if(n===1) return res.writeHead(200,{[header]:"ok-v1"}).end();
    if(n===4) return res.writeHead(307,{location:"http://127.0.0.1:1/redirect"}).end();
    res.writeHead(412,{[header]:"miss-v1"}).end("missing");
  });
  await post();
  const miss = await post();
  assert.equal(miss.status,412);
  assert.equal(await miss.text(),"missing");
  assert.deepEqual(requests.map(r=>r.body),[full,reduced,full]);
  assert.ok(requests.every(r=>r.headers[header]==="v1"));
  assert.equal(relay.view(route).retries,1);
  const redirect = await post();
  assert.equal(redirect.status,307);
  assert.equal(redirect.headers.get("location"),null);
  assert.equal(requests.length,4);
});

test("acknowledge before SSE finishes, stream bytes immediately and cancel upstream without replay", {timeout:8000}, async t => {
  const closed = Promise.withResolvers();
  const {post,requests} = await harness(t, (_,res,n) => {
    res.writeHead(200,{"content-type":"text/event-stream", [header]:"ok-v1"});
    if(n>1) return res.end("data: done\n\n");
    res.on("close",closed.resolve);
    res.write("data: one\n\n");
  });
  const controller = new AbortController();
  const first = await post({signal:controller.signal});
  assert.equal(Buffer.from((await first.body.getReader().read()).value).toString(),"data: one\n\n");
  const second = await post();
  assert.equal(await second.text(),"data: done\n\n");
  assert.equal(requests[1].body,reduced);
  controller.abort();
  await closed.promise;
  assert.equal(requests.length,2);
});

test("disabled, official and unsupported transport profiles keep the native connection", async () => {
  for (const [route,environment] of [
    [{baseUrl:"https://api.openai.com/v1"},{}],
    [{baseUrl:"https://API.OPENAI.COM./v1"},{}],
    [{baseUrl:"https://chatgpt.com/backend-api/codex"},{}],
    [{baseUrl:"https://example.test/v1",imageCache:"off"},{}],
    [{baseUrl:"https://example.test/v1"},{HTTPS_PROXY:"socks5h://localhost:8080"}],
    [{baseUrl:"https://example.test/v1"},{SSL_CERT_FILE:"custom"}],
  ]) {
    const config = {id:"test", envHttpHeaders:{},...route};
    const pool = new ImageRelay(environment,[config]);
    assert.equal(await pool.bind({...config,imageCache:"auto"}),undefined);
    assert.equal(pool.view(config).status,route.imageCache ?? "bypassed");
    await pool.close();
  }
});

test("a broken SSE after confirmed headers never replays or loses the acknowledgement", {timeout:8000}, async t => {
  const stream = Promise.withResolvers();
  const {post,requests} = await harness(t, (_,res,n) => {
    res.writeHead(200,{"content-type":"text/event-stream",[header]:"ok-v1"});
    if(n===1) {
      res.write("data: partial\n\n");
      stream.resolve(res);
    } else res.end("data: finished\n\n");
  });
  const first = await post();
  (await stream.promise).destroy();
  await assert.rejects(first.text());
  assert.equal(requests.length,1);
  assert.equal(await (await post()).text(),"data: finished\n\n");
  assert.deepEqual(requests.map(r=>r.body),[full,reduced]);
});
