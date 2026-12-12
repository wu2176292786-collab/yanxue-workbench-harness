#!/usr/bin/env node
/**
 * 第二套多页测试（deck-b）：同一份真实手册数据，换 5 种「还没测过」的版式。
 *
 *   B1 安全须知      —— 编号原则列表 + 警示清单 + 长段提示
 *   B2 走散与应急    —— 步骤列表 + 待填联络表 + 流程
 *   B3 行前准备      —— 10 项勾选清单 + 双栏短清单
 *   B4 每日课程详解  —— 目标 + 环节块（时间片/标题/正文/元信息）+ 晚间三问
 *   B5 附录与说明    —— 长条目 + 空白表单（空单元格）
 *
 * 用法：SPIKE_DECK_DIR=output/deck-b node deck/build-deck-b.mjs
 */
import fs from "node:fs/promises";
import path from "node:path";
import { deckDir, manualPath, esc, header, footer, writeDeck } from "./deck-kit.mjs";

const OUT = deckDir();
const DATA = manualPath();

const WARN = "#B3261E";

// ───────────────────────── B1 安全须知 ─────────────────────────
function pageSafety(m, pageNo) {
  const s = m.safety;
  const principles = s.principles
    .map(
      (p, i) => `
  <div class="native" data-el="principle${i + 1}" data-type="text"
       style="left:128px;top:${372 + i * 84}px;width:816px;height:64px;font-size:20px;font-weight:400;line-height:32px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#12805C">0${i + 1}</b>　${esc(p)}</div>`
    )
    .join("");

  const rules = s.rules
    .map(
      (r, i) => `
  <div class="native" data-el="rule${i + 1}" data-type="text"
       style="left:1042px;top:${372 + i * 74}px;width:750px;height:56px;font-size:19px;font-weight:400;line-height:28px;color:#2C3A33;letter-spacing:0.5px"><b style="color:${WARN}">■</b>　${esc(r)}</div>`
    )
    .join("");

  return `
<section class="slide" id="p1" data-page="1">
  ${header(m)}
  <div class="native pagetitle" data-el="title" data-type="text">安全须知</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Safety｜五条原则 · 八条严禁 · 天气与着装</div>

  <div class="native card" data-el="principleCard" data-type="rect" style="left:96px;top:304px;width:880px;height:676px"></div>
  <div class="native label" data-el="principleLabel" data-type="text" style="left:128px;top:328px;width:400px;height:28px">五条原则</div>
  ${principles}
  <div class="native" data-el="principleRule" data-type="rect" style="left:128px;top:800px;width:816px;height:1px;background:#CFE0CF"></div>
  <div class="native label" data-el="weatherLabel" data-type="text" style="left:128px;top:824px;width:400px;height:28px">天气与着装</div>
  <div class="native" data-el="weatherText" data-type="text"
       style="left:128px;top:860px;width:816px;height:100px;font-size:18px;font-weight:400;line-height:30px;color:#2C3A33;letter-spacing:0.5px">${esc(s.weather)}</div>

  <div class="native card" data-el="ruleCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:676px"></div>
  <div class="native label" data-el="ruleLabel" data-type="text" style="left:1042px;top:328px;width:400px;height:28px;color:${WARN}">八条严禁</div>
  ${rules}

  ${footer("安全规则不是限制，是让每个人都能完整地回来。", pageNo)}
</section>`;
}

// ───────────────────────── B2 走散与应急 ─────────────────────────
function pageEmergency(m, pageNo) {
  const s = m.safety;
  const lost = s.lost
    .map(
      (t, i) => `
  <div class="native" data-el="lost${i + 1}" data-type="text"
       style="left:128px;top:${372 + i * 76}px;width:816px;height:64px;font-size:19px;font-weight:400;line-height:30px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#12805C">第 ${i + 1} 步</b>　${esc(t)}</div>`
    )
    .join("");

  const contacts = s.emergency.contacts
    .map(
      (c) => `<tr style="height:58px">
        <td style="font-size:19px">${esc(c.role)}</td>
        <td style="font-size:19px;color:#5E6E65">${esc(c.name)}</td>
        <td style="font-size:19px;color:#5E6E65">${esc(c.phone)}</td>
      </tr>`
    )
    .join("");

  const procedure = s.emergency.procedure
    .map(
      (t, i) => `
  <div class="native" data-el="proc${i + 1}" data-type="text"
       style="left:1042px;top:${730 + i * 48}px;width:750px;height:40px;font-size:18px;font-weight:400;line-height:28px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#12805C">${i + 1}.</b>　${esc(t)}</div>`
    )
    .join("");

  return `
<section class="slide" id="p2" data-page="2">
  ${header(m)}
  <div class="native pagetitle" data-el="title" data-type="text">走散与应急处置</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Lost &amp; Emergency｜先停下、再报告、不乱跑</div>

  <div class="native card" data-el="lostCard" data-type="rect" style="left:96px;top:304px;width:880px;height:676px"></div>
  <div class="native label" data-el="lostLabel" data-type="text" style="left:128px;top:328px;width:400px;height:28px">走散五步</div>
  ${lost}
  <div class="native" data-el="lostRule" data-type="rect" style="left:128px;top:772px;width:816px;height:1px;background:#CFE0CF"></div>
  <div class="native label" data-el="noteLabel" data-type="text" style="left:128px;top:796px;width:400px;height:28px">填写要求</div>
  <div class="native" data-el="noteText" data-type="text"
       style="left:128px;top:832px;width:816px;height:120px;font-size:17px;font-weight:400;line-height:28px;color:#2C3A33;letter-spacing:0.5px">${esc(s.note)}</div>

  <div class="native card" data-el="contactCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:676px"></div>
  <div class="native label" data-el="contactLabel" data-type="text" style="left:1042px;top:328px;width:400px;height:28px">应急联络表</div>
  <div class="native" data-el="contactTable" data-type="table" style="left:1042px;top:372px;width:750px;height:284px">
    <table>
      <colgroup><col style="width:300px"/><col style="width:220px"/><col style="width:230px"/></colgroup>
      <thead><tr style="height:52px"><th style="font-size:19px">角色</th><th style="font-size:19px">姓名</th><th style="font-size:19px">电话</th></tr></thead>
      <tbody>${contacts}</tbody>
    </table>
  </div>
  <div class="native label" data-el="procLabel" data-type="text" style="left:1042px;top:686px;width:400px;height:28px">处置流程</div>
  ${procedure}

  ${footer("号码由学校在出发前统一填写并核对；空号不得用于紧急联络。", pageNo)}
</section>`;
}

// ───────────────────────── B3 行前准备 ─────────────────────────
function pagePacking(m, pageNo) {
  const p = m.packing;
  const required = p.required
    .map(
      (t, i) => `
  <div class="native" data-el="req${i + 1}" data-type="text"
       style="left:128px;top:${372 + i * 58}px;width:816px;height:48px;font-size:19px;font-weight:400;line-height:28px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#8BC34A">□</b>　${esc(t)}</div>`
    )
    .join("");

  const twoCol = (items, prefix, top, color) =>
    items
      .map((t, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        return `
  <div class="native" data-el="${prefix}${i + 1}" data-type="text"
       style="left:${1042 + col * 380}px;top:${top + row * 84}px;width:350px;height:72px;font-size:18px;font-weight:400;line-height:28px;color:#2C3A33;letter-spacing:0.5px"><b style="color:${color}">·</b>　${esc(t)}</div>`;
      })
      .join("");

  return `
<section class="slide" id="p3" data-page="3">
  ${header(m)}
  <div class="native pagetitle" data-el="title" data-type="text">行前准备</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Packing｜必带 · 选带 · 禁带</div>

  <div class="native card" data-el="reqCard" data-type="rect" style="left:96px;top:304px;width:880px;height:676px"></div>
  <div class="native label" data-el="reqLabel" data-type="text" style="left:128px;top:328px;width:500px;height:28px">必带清单（10 项）</div>
  ${required}

  <div class="native card" data-el="optCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:320px"></div>
  <div class="native label" data-el="optLabel" data-type="text" style="left:1042px;top:328px;width:400px;height:28px">选带</div>
  ${twoCol(p.optional, "opt", 372, "#12805C")}

  <div class="native card" data-el="banCard" data-type="rect" style="left:1010px;top:644px;width:814px;height:336px"></div>
  <div class="native label" data-el="banLabel" data-type="text" style="left:1042px;top:668px;width:400px;height:28px;color:${WARN}">禁带</div>
  ${twoCol(p.forbidden, "ban", 712, WARN)}

  ${footer(p.note, pageNo)}
</section>`;
}

// ───────────────────────── B4 每日课程详解 ─────────────────────────
function pageDaily(m, pageNo) {
  const d = m.daily[0];
  const segments = d.segments
    .map((seg, i) => {
      const top = 490 + i * 250;
      return `
  <div class="native chip" data-el="segChip${i + 1}" data-type="rect" style="left:128px;top:${top}px;width:96px;height:36px"></div>
  <div class="native" data-el="segTime${i + 1}" data-type="text"
       style="left:128px;top:${top}px;width:96px;height:36px;font-size:18px;font-weight:700;line-height:36px;color:#12805C;text-align:center;letter-spacing:2px">${esc(seg.time)}</div>
  <div class="native" data-el="segTitle${i + 1}" data-type="text"
       style="left:240px;top:${top}px;width:704px;height:36px;font-size:22px;font-weight:700;line-height:36px;color:#1D2A24;letter-spacing:1px">${esc(seg.title)}</div>
  <div class="native" data-el="segContent${i + 1}" data-type="text"
       style="left:128px;top:${top + 46}px;width:816px;height:124px;font-size:18px;font-weight:400;line-height:31px;color:#2C3A33;letter-spacing:0.5px">${esc(seg.content)}</div>
  <div class="native" data-el="segMeta${i + 1}" data-type="text"
       style="left:128px;top:${top + 174}px;width:816px;height:28px;font-size:17px;font-weight:400;line-height:28px;color:#5E6E65;letter-spacing:0.5px">地点：${esc(seg.place)}　｜　负责人：${esc(seg.lead)}</div>`;
    })
    .join("");

  const questions = d.evening.questions
    .map(
      (q, i) => `
  <div class="native" data-el="eveQ${i + 1}" data-type="text"
       style="left:1042px;top:${652 + i * 96}px;width:750px;height:84px;font-size:19px;font-weight:400;line-height:32px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#12805C">Q${i + 1}.</b>　${esc(q)}</div>`
    )
    .join("");

  return `
<section class="slide" id="p4" data-page="4">
  ${header(m)}
  <div class="native pagetitle" data-el="title" data-type="text">${esc(d.day)} · ${esc(d.theme.split("：")[0])}</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Daily｜${esc(d.date)} · ${esc(d.theme)}</div>

  <div class="native card" data-el="dayCard" data-type="rect" style="left:96px;top:304px;width:880px;height:676px"></div>
  <div class="native label" data-el="goalLabel" data-type="text" style="left:128px;top:328px;width:400px;height:28px">当日目标</div>
  <div class="native" data-el="goalText" data-type="text"
       style="left:128px;top:366px;width:816px;height:76px;font-size:20px;font-weight:400;line-height:34px;color:#1D2A24;letter-spacing:0.5px">${esc(d.goal)}</div>
  <div class="native" data-el="goalRule" data-type="rect" style="left:128px;top:462px;width:816px;height:1px;background:#CFE0CF"></div>
  ${segments}

  <div class="native card" data-el="eveCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:676px"></div>
  <div class="native label" data-el="eveLabel" data-type="text" style="left:1042px;top:328px;width:400px;height:28px">晚间指导</div>
  <div class="native" data-el="eveTitle" data-type="text"
       style="left:1042px;top:366px;width:750px;height:36px;font-size:21px;font-weight:700;line-height:36px;color:#1D2A24;letter-spacing:1px">${esc(d.evening.title)}</div>
  <div class="native" data-el="eveContent" data-type="text"
       style="left:1042px;top:410px;width:750px;height:130px;font-size:18px;font-weight:400;line-height:30px;color:#2C3A33;letter-spacing:0.5px">${esc(d.evening.content)}</div>
  <div class="native" data-el="eveMeta" data-type="text"
       style="left:1042px;top:546px;width:750px;height:28px;font-size:17px;font-weight:400;line-height:28px;color:#5E6E65;letter-spacing:0.5px">时长：${d.evening.minutes} 分钟　｜　关联任务卡：${esc(d.taskIds.join("、"))}</div>
  <div class="native" data-el="eveRule" data-type="rect" style="left:1042px;top:590px;width:750px;height:1px;background:#CFE0CF"></div>
  <div class="native label" data-el="eveQLabel" data-type="text" style="left:1042px;top:614px;width:400px;height:28px">晚间三问</div>
  ${questions}

  ${footer("本日环节与任务卡一一对应；晚间指导由辅导员组织，逐组检查记录质量。", pageNo)}
</section>`;
}

// ───────────────────────── B5 附录与说明 ─────────────────────────
function pageAppendix(m, pageNo) {
  const a = m.appendix;
  const notes = a.notes
    .map(
      (t, i) => `
  <div class="native" data-el="note${i + 1}" data-type="text"
       style="left:128px;top:${372 + i * 100}px;width:816px;height:88px;font-size:19px;font-weight:400;line-height:31px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#12805C">${i + 1}.</b>　${esc(t)}</div>`
    )
    .join("");

  const disclaimers = a.disclaimers
    .map(
      (t, i) => `
  <div class="native" data-el="disc${i + 1}" data-type="text"
       style="left:1042px;top:${372 + i * 92}px;width:750px;height:80px;font-size:18px;font-weight:400;line-height:30px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#5E6E65">※</b>　${esc(t)}</div>`
    )
    .join("");

  const blankRows = [1, 2, 3, 4]
    .map(() => `<tr style="height:46px"><td></td><td></td><td></td><td></td></tr>`)
    .join("");

  return `
<section class="slide" id="p5" data-page="5">
  ${header(m)}
  <div class="native pagetitle" data-el="title" data-type="text">附录与说明</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Appendix｜注意事项 · 免责声明 · 空白记录表</div>

  <div class="native card" data-el="noteCard" data-type="rect" style="left:96px;top:304px;width:880px;height:676px"></div>
  <div class="native label" data-el="noteLabel" data-type="text" style="left:128px;top:328px;width:400px;height:28px">注意事项</div>
  ${notes}
  <div class="native" data-el="noteRule" data-type="rect" style="left:128px;top:790px;width:816px;height:1px;background:#CFE0CF"></div>
  <div class="native label" data-el="contactLabel" data-type="text" style="left:128px;top:814px;width:400px;height:28px">联络方式</div>
  <div class="native" data-el="contactText" data-type="text"
       style="left:128px;top:850px;width:816px;height:100px;font-size:17px;font-weight:400;line-height:28px;color:#2C3A33;letter-spacing:0.5px">${esc(a.contact)}</div>

  <div class="native card" data-el="discCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:676px"></div>
  <div class="native label" data-el="discLabel" data-type="text" style="left:1042px;top:328px;width:400px;height:28px">免责声明</div>
  ${disclaimers}
  <div class="native" data-el="discRule" data-type="rect" style="left:1042px;top:664px;width:750px;height:1px;background:#CFE0CF"></div>
  <div class="native label" data-el="blankLabel" data-type="text" style="left:1042px;top:688px;width:500px;height:28px">空白观察记录表（可复印）</div>
  <div class="native" data-el="blankTable" data-type="table" style="left:1042px;top:726px;width:750px;height:230px">
    <table>
      <colgroup><col style="width:110px"/><col style="width:200px"/><col style="width:220px"/><col style="width:220px"/></colgroup>
      <thead><tr style="height:46px"><th style="font-size:18px">点位</th><th style="font-size:18px">岩石颜色与手感</th><th style="font-size:18px">看到的现象</th><th style="font-size:18px">我的猜测</th></tr></thead>
      <tbody>${blankRows}</tbody>
    </table>
  </div>

  ${footer("空白页属于学生本人，可用于记录、速写和粘贴票据。", pageNo)}
</section>`;
}

async function main() {
  const manual = JSON.parse(await fs.readFile(DATA, "utf8"));
  const pages = [
    pageSafety(manual, 1),
    pageEmergency(manual, 2),
    pagePacking(manual, 3),
    pageDaily(manual, 4),
    pageAppendix(manual, 5),
  ];
  const result = await writeDeck({
    outDir: OUT,
    pages,
    title: "研学手册 deck-b spike",
    source: path.basename(DATA),
  });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
