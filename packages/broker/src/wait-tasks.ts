import { randomUUID } from "node:crypto";
import { BrokerError } from "#shared/coordination/errors";
import type { JsonObject } from "./types.js";

// SEP-2663 as negotiated by Codex rmcp-client/src/tool_task.rs. The task is
// only a handle for one wait. It never owns a worker or a turn.
export const TASK_EXTENSION = "io.modelcontextprotocol/tasks";
export const TASK_PROTOCOL = "2026-07-28";
const lifetime = 300_000;
interface WaitTask {
  session:string;
  controller:AbortController;
  createdAt:string;
  updated:string;
  progress:()=>string;
  deliver?:()=>JsonObject;
  result?:JsonObject;
  expiry:NodeJS.Timeout;
}

export class WaitTasks {
  readonly #entries = new Map<string,WaitTask>();

  start(session:string, run:(signal:AbortSignal)=>Promise<()=>JsonObject>, progress:()=>string) {
    if (!session || this.#entries.size >= 64) throw new BrokerError("wait_unavailable","Use a synchronous wait");
    const taskId=randomUUID();
    const createdAt=new Date().toISOString();
    const expiry=setTimeout(()=>this.#drop(taskId),lifetime);
    expiry.unref();
    const entry:WaitTask={session,controller:new AbortController(),createdAt,updated:createdAt,progress,expiry};
    this.#entries.set(taskId,entry);
    void run(entry.controller.signal).then(deliver=>{
      if (!entry.controller.signal.aborted) entry.deliver=deliver;
    },()=>{
      entry.result={isError:true,content:[{type:"text",text:"Wait ended without a result. Check the current team."}]};
    }).finally(()=>{entry.updated=new Date().toISOString();});
    return {...this.get(taskId,session),resultType:"task"};
  }

  #lookup(id:unknown,session:string) {
    // Follow-up polls may only carry the random task capability. Never
    // accept it across stdio connections or with a different stated owner.
    const entry=typeof id==="string" ? this.#entries.get(id) : undefined;
    if (!entry || (session && entry.session!==session)) throw new BrokerError("unknown_task","Unknown wait task");
    return entry;
  }

  get(id:unknown,session:string) {
    const entry=this.#lookup(id,session);
    // No mail is consumed until the client actually collects the result.
    if (entry.deliver && !entry.result) {
      entry.result=entry.deliver();
      delete entry.deliver;
    }
    const base={resultType:"complete",taskId:id,createdAt:entry.createdAt,lastUpdatedAt:entry.updated,ttlMs:lifetime};
    return entry.result ? {...base,status:"completed",result:entry.result} :
      {...base,status:"working",statusMessage:entry.progress(),pollIntervalMs:1000};
  }

  cancel(id:unknown, session:string) {
    this.#lookup(id,session);
    this.#drop(String(id));
    return {resultType:"complete"};
  }

  #drop(id:string) {
    const entry=this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    clearTimeout(entry.expiry);
    entry.controller.abort();
  }

  close() {
    for (const id of this.#entries.keys()) this.#drop(id);
  }
}
