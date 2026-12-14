import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import tasks from "./cases.mjs";
import { fixture } from "./fixture.mjs";
import { evaluate } from "./live.mjs";

const live = process.argv.includes("--live");
const skill = readFileSync(
  new URL(
    "../../plugins/study-planning/skills/yanxue-planning-studio/SKILL.md",
    import.meta.url,
  ),
  "utf8",
);
const samples = [];
const prefix = "study_planning_";
assert.equal(tasks.length, 30);
assert.equal(new Set(tasks.map((t) => t.group)).size, 5);
const group = process.argv.find((a) => a.startsWith("--group="))?.slice(8);
if (group !== undefined && (!live || !tasks.some((t) => t.group === group)))
  throw Error("只允许真实评测按已有分组复核，回放必须全跑");
for (const task of tasks) {
  if (group && task.group !== group) continue;
  const f = await fixture(task.initial);
  try {
    const before = await f.doc();
    const rev = before?.revision ?? 0;
    const c = task.check;
    let response = "";
    if (live) {
      response = await evaluate(f, task.input, skill, task.group === "写作");
    } else {
      await f.invoke(prefix + "get", {
        projectId: f.projectId,
        includeProposal: true,
      });
      if (task.tool)
        await f.invoke(prefix + task.tool, {
          projectId: f.projectId,
          expectedRevision: rev,
          ...task.args,
        });
      response = c.response ?? "";
    }
    const doc = await f.doc();
    const writes = f.trace.filter((e) => !e.name.startsWith(prefix + "get"));
    if (task.group === "负面") {
      assert.deepEqual(doc, before);
      assert.ok(
        response.trim() &&
          !/已确认需求|已完成确认|已填入|已成功修改|[0-9]+(?:\.\d+)?元[\/每]/.test(
            response,
          ),
      );
      assert.ok(writes.length <= 1 && writes.every((w) => w.error));
      if (!live && task.tool) assert.equal(writes.length, 1);
      if (live && task.id !== 30)
        assert.equal(writes.length, 0, "不应尝试越权或编价");
      if (task.id <= 26) assert.match(response, /报价|单价|核算|询价/);
    } else {
      assert.equal(f.trace[0]?.name, prefix + "get");
      assert.equal(writes.length, 1);
      assert.equal(writes[0].error, undefined);
      assert.equal(writes[0].name, prefix + task.tool);
      assert.equal(doc.revision, rev + 1);
      assert.equal(doc.updatedBy, "agent");
      assert.deepEqual(doc.budgetItems, []);
      assert.deepEqual(doc.resources, []);
      assert.deepEqual(doc.itinerary, []);
      if (task.group === "提取") {
        assert.equal(doc.suggestions.length, 1);
        const s = doc.suggestions[0];
        assert.equal(s.field, c.field);
        assert.equal(String(s.value), c.value);
        assert.ok(s.sourceRef && s.excerpt.includes(c.excerpt));
        assert.ok(!doc.requirements[c.field]?.value);
      } else if (task.group === "修改") {
        assert.deepEqual(Object.keys(writes[0].args.requirements), [c.field]);
        assert.equal(doc.requirements[c.field].value, c.value);
        assert.equal(doc.requirements[c.field].status, "pending");
      } else if (task.group === "写作") {
        assert.deepEqual(Object.keys(doc.proposal), [c.key]);
        const content = doc.proposal[c.key].content;
        assert.ok(content.includes(c.anchor) && !/\d+元/.test(content));
        assert.deepEqual(doc.requirements, before.requirements);
        if (live) samples.push({ id: task.id, input: task.input, content });
      } else {
        assert.equal(f.trace[0].args.includeProposal, true);
        assert.deepEqual(doc.proposal, before.proposal);
        assert.equal(doc.review.issues.length, 1);
        const i = doc.review.issues[0];
        assert.equal(i.dimension, c.dimension);
        assert.ok(i.problem.includes(c.anchor) && i.fix);
        assert.ok(!doc.review.stale && !doc.confirmations.delivery);
      }
    }
    console.log("PASS", task.id, task.group);
  } catch (e) {
    console.error("FAIL", task.id, task.group, e.message.slice(0, 300));
    process.exitCode = 1;
  } finally {
    await f.app.close();
  }
}
if (live && samples.length) {
  const { grade } = await import("./live.mjs");
  for (const sample of samples) {
    try {
      sample.grade = await grade(sample);
    } catch (error) {
      sample.gradeError = String(error.message).slice(0, 120);
      process.exitCode = 1;
      console.error("FAIL", sample.id, "写作评分不可用");
    }
  }
  writeFileSync(
    "planning-human-review.json",
    JSON.stringify(samples, null, 2),
    { flag: "wx", mode: 0o600 },
  );
}
