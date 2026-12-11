import assert from "node:assert/strict"
import { test } from "node:test"
import { buildDialogue, buildSystemPrompt } from "../src/prompt.mjs"
import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"
const upstream = await startFakeUpstream()
for (const key of ["MCLOUD_AI_BASE","MCLOUD_USER_BASE","MCLOUD_BENEFIT_BASE","MCLOUD_PERSONAL_BASE"]) process.env[key] = upstream.url
const { LingxiPlugin } = await import("../index.mjs")
test.after(async () => { await upstream.close() })

for (const [taskLength, toolLength, budget] of [[8000,60000,14000],[3000,12000,14000],[2000,60000,3500]]) {
  test(`current task survives tool output ${taskLength}/${toolLength}/${budget}`, () => {
    const task = "TASK_ANCHOR fix add using addition " + "context ".repeat(Math.ceil(taskLength / 8))
    const result = buildDialogue([{role:"user",content:task},{role:"assistant",content:"Reading source"},{role:"tool",content:"output ".repeat(Math.ceil(toolLength / 7))}], {budget})
    assert.match(result, /TASK_ANCHOR/)
    assert.ok(result.length <= budget)
    assert.match(result, /output/)
  })
}
test("loader retains task after oversized tool output and overlimit retry", async () => {
  let sentDialogue = ""
  let sentPrompt = ""
  let attempts = 0
  upstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    attempts++
    responseObject.writeHead(200, {"content-type":"text/event-stream"})
    if (attempts === 1) responseObject.write(`data: ${JSON.stringify({success:false,code:"10030301",message:"too long"})}\n\n`)
    else { responseObject.write(frame("FIXED")); responseObject.write(stopFrame()) }
    responseObject.end()
    sentDialogue = requestBody.dialogueInput.dialogue
    sentPrompt = requestBody.dialogueInput.prompt
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({type:"api",key:basicToken({secret:"audit25-secret"})}))
  const response = await loader.fetch(loader.baseURL+"/chat/completions", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:"huoshan_deepseek_v4_1_flash",stream:false,messages:[{role:"system",content:"Keep instructions"},{role:"user",content:"TASK_ANCHOR repair add"},{role:"assistant",content:"Read file"},{role:"tool",content:"output ".repeat(10000)}]})})
  assert.equal(response.status,200)
  assert.equal(attempts,2)
  assert.match(sentDialogue,/TASK_ANCHOR repair add/)
  assert.match(sentDialogue,/output/)
  assert.match(sentPrompt,/当前用户任务/)
  assert.match(sentPrompt,/TASK_ANCHOR repair add/)
  assert.match(sentDialogue,/当前任务，继续执行/)
  assert.ok(sentDialogue.lastIndexOf("TASK_ANCHOR repair add") > sentDialogue.indexOf("output"))
})
test("prompt task block appears only with currentTask", () => {
  const withTask = buildSystemPrompt({system:"persona", currentTask:"TASK_X do it"})
  assert.match(withTask,/当前用户任务/)
  assert.match(withTask,/TASK_X do it/)
  const withoutTask = buildSystemPrompt({system:"persona"})
  assert.ok(!withoutTask.includes("当前用户任务"))
})
test("loader without budget pressure keeps prompt unchanged", async () => {
  let sentPrompt = ""
  upstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, {"content-type":"text/event-stream"})
    responseObject.write(frame("OK"))
    responseObject.write(stopFrame())
    responseObject.end()
    sentPrompt = requestBody.dialogueInput.prompt
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({type:"api",key:basicToken({secret:"audit25-secret"})}))
  const response = await loader.fetch(loader.baseURL+"/chat/completions", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:"huoshan_deepseek_v4_1_flash",stream:false,messages:[{role:"system",content:"Keep instructions"},{role:"user",content:"small task"}]})})
  assert.equal(response.status,200)
  assert.ok(!sentPrompt.includes("当前用户任务"))
  assert.match(sentPrompt,/Keep instructions/)
})
test("oversized single task stays inside budget with both ends", () => {
  const result = buildDialogue([{role:"user",content:"TASK_START " + "context ".repeat(5000) + " TASK_END"}], {budget:14000})
  assert.match(result, /TASK_START/)
  assert.match(result, /TASK_END/)
  assert.ok(result.length <= 14000)
})
