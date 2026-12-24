// A local stand-in for a Responses API provider. It records every request and
// answers according to a directive in the latest user message, so the real
// Codex App Server can run complete turns without a real provider or key.

import http from "node:http";

const DIRECTIVE = /\[\[mock:([a-z-]+)\]\]/;
const IMAGE_MARKER = /\[\[image:([^\]\r\n]+)\]\]/;

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("\n");
}

function latestUserText(body) {
  const input = Array.isArray(body?.input) ? body.input : [];
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const item = input[index];
    if (item?.type === "message" && item.role === "user") {
      return textOf(item.content);
    }
  }
  return "";
}

function functionOutputs(body) {
  const input = Array.isArray(body?.input) ? body.input : [];
  return input.filter((item) => item?.type === "function_call_output");
}

function toolNames(body) {
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  return tools.map((tool) => tool?.name ?? tool?.type).filter(Boolean);
}

function event(response, payload) {
  response.write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`);
}

const usage = {
  input_tokens: 1,
  input_tokens_details: null,
  output_tokens: 1,
  output_tokens_details: null,
  total_tokens: 2,
};

function finish(response, id, items, tokenUsage = usage) {
  event(response, { type: "response.created", response: { id } });
  items.forEach((item, index) => {
    event(response, { type: "response.output_item.done", output_index: index, item });
  });
  event(response, { type: "response.completed", response: { id, usage: tokenUsage } });
  response.end();
}

function message(id, text) {
  return {
    type: "message",
    role: "assistant",
    id,
    content: [{ type: "output_text", text, annotations: [] }],
  };
}

// The call that prints the environment through the shell tool a Codex build
// exposes, or undefined when it exposes none we know. The call asks for
// unsandboxed execution when the tool allows it: Codex's Linux sandbox cannot
// start where unprivileged user namespaces are restricted (Ubuntu 24.04 and
// GitHub's ubuntu-latest), and the credential filter is applied to the
// command environment either way. The escalation reaches the test as an
// approval request, which it accepts.
function shellCall(tools, callId) {
  const byName = new Map(
    (Array.isArray(tools) ? tools : []).filter((tool) => tool?.name).map((tool) => [tool.name, tool]),
  );
  const escalation = (tool) => {
    const option = tool.parameters?.properties?.sandbox_permissions;
    return Array.isArray(option?.enum) && option.enum.includes("require_escalated")
      ? { sandbox_permissions: "require_escalated", justification: "Broker credential-filter check" }
      : {};
  };
  if (byName.has("exec_command")) {
    return {
      type: "function_call",
      name: "exec_command",
      call_id: callId,
      arguments: JSON.stringify({ cmd: "env", yield_time_ms: 5000, ...escalation(byName.get("exec_command")) }),
    };
  }
  if (byName.has("shell_command")) {
    return {
      type: "function_call",
      name: "shell_command",
      call_id: callId,
      arguments: JSON.stringify({ command: "env", ...escalation(byName.get("shell_command")) }),
    };
  }
  return undefined;
}

export const REVIEW_TEXT = "R".repeat(1137) + "CRITICAL_REVIEW_TAIL";
export const HANDOFF_TEXT = "FIRST_MARKER" + "审".repeat(4050) + "MID_REPORT_🧪" +
  "x".repeat(20000) + "BEYOND_24000" + "y".repeat(1700) + "END_OF_HANDOFF";

export async function startMockProvider(controllerAction) {
  const requests = [];
  const held = new Set();
  let counter = 0;
  const waiters = new Set();

  const server = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = undefined;
      }
      const imageCache = request.headers["x-xinlab-image-cache"];
      const record = {
        method: request.method,
        path: request.url,
        headers: { ...request.headers },
        authorization: request.headers.authorization,
        subagent: request.headers["x-openai-subagent"],
        imageCache,
        turn: JSON.parse(request.headers["x-codex-turn-metadata"] ?? "{}"),
        rawBody: raw,
        body,
        userText: latestUserText(body),
        tools: toolNames(body),
        functionOutputs: functionOutputs(body),
      };
      requests.push(record);
      for (const waiter of waiters) waiter();

      if (request.method !== "POST" || !request.url.endsWith("/responses")) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "not mocked" } }));
        return;
      }
      counter += 1;
      const id = `resp_mock_${counter}`;
      const directive = DIRECTIVE.exec(record.userText)?.[1] ?? "echo";
      const responseHeaders = {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        ...(imageCache === "v1" ? { "x-xinlab-image-cache": "ok-v1" } : {}),
      };
      record.responseHeaders = responseHeaders;
      response.writeHead(200, responseHeaders);

      if (controllerAction && record.path === "/controller/responses") {
        const action = controllerAction(record);
        if (action?.failure) {
          record.failure = action.failure;
          event(response, { type: "response.created", response: { id } });
          const timer = setTimeout(() => {
            if (response.destroyed) return;
            if (action.failure === "disconnect") {
              response.destroy();
            } else {
              event(response, {
                type: "response.failed",
                response: {
                  id,
                  status: "failed",
                  error: { code: "invalid_prompt", message: "fixture request failed" },
                },
              });
              response.end();
            }
          }, action.delayMs ?? 350);
          response.on("close", () => clearTimeout(timer));
          return;
        }
        if(action?.hold){
          event(response,{type:"response.created",response:{id}});
          held.add(response);
          response.on("close",()=>held.delete(response));
          return;
        }
        const item = action?.code
          ? {type:"custom_tool_call",name:"exec",call_id:"cell_"+counter,input:action.code}
          : action
          ? { type: "function_call", namespace: action.namespace ?? "mcp__broker", name: action.name,
              call_id: "controller_" + counter, arguments: JSON.stringify(action.args) }
          : message("msg_" + counter, "done");
        if (action?.overlap) {
          event(response,{type:"response.created",response:{id}});
          event(response,{type:"response.output_item.done",output_index:0,item});
          action.overlap.then(async()=>{
            const thought={type:"reasoning",id:"rs_tail",summary:[],content:[]};
            event(response,{type:"response.output_item.added",output_index:1,item:thought});
            await new Promise(r=>setTimeout(r,100));
            event(response,{type:"response.output_item.done",output_index:1,
              item:{...thought,content:[{type:"reasoning_text",text:"SYNTHETIC_BOUNDARY"}]}});
            await new Promise(r=>setTimeout(r,250));
            if(response.destroyed)return;
            event(response,{type:"response.output_item.done",output_index:2,
              item:{type:"custom_tool_call",name:"exec",call_id:"tail_"+id,input:'text("TOOL_AFTER_MAIL");'}});
            event(response,{type:"response.completed",response:{id,usage}});
            response.end();
          });
          return;
        }
        finish(response, id, [item]);
        return;
      }

      if (record.subagent === "guardian") {
        const deny = raw.includes("review-deny");
        const review = JSON.stringify({
          risk_level: deny ? "high" : "low",
          user_authorization: deny ? "low" : "high",
          outcome: deny ? "deny" : "allow",
          rationale: "Synthetic review.",
        });
        finish(response, id, [message(`msg_${counter}`, review)]);
        return;
      }
      if (directive === "workspace-read") {
        if (!record.functionOutputs.length) {
          finish(response, id, [{ type: "function_call", name: "exec_command", call_id: "read_" + counter,
            arguments: JSON.stringify({ cmd: "Get-Content -LiteralPath broker-probe.txt" }) }]);
        } else {
          finish(response, id, [message("read_" + counter,
            JSON.stringify(record.functionOutputs).includes("probe-confirmed") ? "read" : "failed")]);
        }
        return;
      }
      if (directive === "review" || directive === "review-deny") {
        if (!record.functionOutputs.length) {
          const call = {
            type: "function_call", name: "exec_command", call_id: `call_review_${counter}`,
            arguments: JSON.stringify({
              cmd: process.platform === "win32" ? "node -p \"'broker-' + 'checked'\"" : "printf 'broker-%s' 'checked'",
              sandbox_permissions: "require_escalated",
              justification: "Print a fixed local marker for the approval test.",
            }),
          };
          finish(response, id, [call]);
        } else {
          const ran = JSON.stringify(record.functionOutputs).includes("broker-checked");
          finish(response, id, [message(`msg_${counter}`, ran ? "ran" : "blocked")]);
        }
        return;
      }
      if (directive === "report") {
        if (!record.functionOutputs.length) {
          finish(response,id,[{type:"function_call",name:"team_message",call_id:"report_"+counter,
            arguments:JSON.stringify({to:"parent",kind:"review",message:REVIEW_TEXT})}]);
        } else {
          finish(response,id,[message("report_"+counter,HANDOFF_TEXT)]);
        }
        return;
      }
      if (directive === "term") {
        if (!record.functionOutputs.length) {
          finish(response,id,[{type:"function_call",name:"exec_command",call_id:"call_bg_"+counter,
            arguments:JSON.stringify({cmd:"sleep 12",yield_time_ms:120})}]);
        } else {
          event(response,{type:"response.created",response:{id}});
          held.add(response);
          response.on("close",()=>held.delete(response));
        }
        return;
      }
      if (directive === "retry" && requests.filter(r=>r.userText.includes("[[mock:retry]]")).length <= 2) {
        event(response,{type:"response.created",response:{id}});
        response.end();
        return;
      }
      if (directive === "activity") {
        const stage = record.functionOutputs.length;
        if (stage < 3) {
          const args = [{cmd:"cat sample.txt"}, {cmd:"node --test check.test.mjs"},
            {to:"parent",kind:"milestone",message:"验证已完成，准备交付。"}][stage];
          finish(response, id, [{type:"function_call", name:stage < 2 ? "exec_command" : "team_message",
            call_id:"call_progress_" + counter, arguments:JSON.stringify(args)}]);
        } else {
          event(response, { type: "response.created", response: { id } });
          held.add(response);
          response.on("close", () => held.delete(response));
        }
        return;
      }
      if (directive === "team" || directive === "teammate") {
        if (!record.functionOutputs.length) {
          finish(response, id, [{
            type: "function_call", name: "team_message", call_id: "call_team_" + counter,
            arguments: JSON.stringify({ to: directive === "team" ? "parent" : "reader", kind: "finding", message: "interface v2" }),
          }]);
        } else {
          finish(response, id, [message("msg_" + counter, JSON.stringify(record.functionOutputs).includes("Queued") ? "sent" : "tool error")]);
        }
        return;
      }
      if (directive === "fail") {
        event(response, { type: "response.created", response: { id } });
        event(response, {
          type: "response.failed",
          response: {
            id,
            status: "failed",
            error: { code: "invalid_prompt", message: "mock provider failure" },
          },
        });
        response.end();
        return;
      }
      if (directive === "thinking" && raw.includes("Broker mailbox notice. Read team_message once")) {
        if (!record.functionOutputs.length) {
          finish(response,id,[{type:"function_call",name:"team_message",call_id:"read_"+counter,
            arguments:JSON.stringify({to:"parent",kind:"inbox",message:""})}]);
        } else {
          const ok=JSON.stringify(record.functionOutputs).includes("[[reply:follow-up]]");
          finish(response,id,[message("msg_"+counter,ok?"follow-up via inbox":"empty")]);
        }
        return;
      }
      if (directive === "thinking") {
        const item = { type: "reasoning", id: "rs_" + counter, content: [], summary: [] };
        event(response, { type: "response.created", response: { id } });
        event(response, { type: "response.output_item.added", output_index: 0, item });
        const timer = setInterval(() => event(response, {
          type: "response.reasoning_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: "PRIVATE_DELTA",
        }), 30);
        response.on("close", () => { clearInterval(timer); record.closed = true; });
        record.finish = () => {
          clearInterval(timer);
          event(response, { type: "response.output_item.done", output_index: 0,
            item: { ...item, content: [{type:"reasoning_text", text:"DONE_TAG"}] } });
          event(response, { type: "response.output_item.done", output_index: 1, item: message("msg_" + counter, "original handoff") });
          event(response, { type: "response.completed", response: { id, usage } });
          response.end();
        };
        return;
      }
      if (directive === "hold") {
        // Stay open until the client goes away or the mock stops.
        event(response, { type: "response.created", response: { id } });
        held.add(response);
        response.on("close", () => held.delete(response));
        return;
      }
      if (directive === "image") {
        if (record.functionOutputs.length === 0) {
          const imagePath = IMAGE_MARKER.exec(record.userText)?.[1];
          const offered = Array.isArray(body?.tools) &&
            body.tools.some((tool) => tool?.name === "view_image" || tool?.type === "view_image");
          if (!imagePath) {
            finish(response, id, [message(`msg_${counter}`, "mock: image task needs [[image:<path>]]")]);
            return;
          }
          if (!offered) {
            finish(response, id, [
              message(`msg_${counter}`, `mock: view_image not offered (${record.tools.join(", ")})`),
            ]);
            return;
          }
          finish(response, id, [{
            type: "function_call",
            name: "view_image",
            call_id: `call_image_${counter}`,
            arguments: JSON.stringify({ path: imagePath }),
          }]);
          return;
        }
        const sawImage = record.rawBody.includes("data:image/");
        finish(response, id, [
          message(`msg_${counter}`, sawImage ? "mock final: image-v1" : "mock: view_image produced no image"),
        ]);
        return;
      }
      if (directive === "env") {
        if (record.functionOutputs.length === 0) {
          const call = shellCall(body?.tools, `call_env_${counter}`);
          if (call) {
            finish(response, id, [call]);
            return;
          }
          finish(response, id, [message(`msg_${counter}`, "mock: no shell tool")]);
          return;
        }
        finish(response, id, [message(`msg_${counter}`, "mock: environment received")]);
        return;
      }
      const marker = /\[\[reply:([^\]]*)\]\]/.exec(record.userText)?.[1] ?? "ok";
      const total = Number(/\[\[usage:(\d+)\]\]/.exec(record.userText)?.[1]);
      const tokenUsage = total ? { ...usage, input_tokens: total - 1, total_tokens: total } : usage;
      finish(response, id, [message(`msg_${counter}`, `mock final: ${marker}`)], tokenUsage);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    responseRequests() {
      return requests.filter((record) => record.path.endsWith("/responses"));
    },
    async waitFor(predicate, timeoutMs, description) {
      const deadline = Date.now() + timeoutMs;
      while (!requests.some(predicate)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`mock provider never saw ${description} within ${timeoutMs} ms`);
        }
        await new Promise((resolve) => {
          const timer = setTimeout(done, Math.min(remaining, 200));
          function done() {
            clearTimeout(timer);
            waiters.delete(done);
            resolve();
          }
          waiters.add(done);
        });
      }
      return requests.find(predicate);
    },
    async close() {
      for (const response of held) response.destroy();
      held.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
