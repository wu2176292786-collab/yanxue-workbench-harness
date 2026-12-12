#!/usr/bin/env node
/**
 * 多页测试：用真实研学手册数据（plugins/study-manual/examples/karst-geology-3d.json）
 * 生成 6 页设计稿，检验「HTML 设计稿 → Playwright 测量 → 原生 PPTX」管线
 * 在不同版式上的表现：封面 / 目录 / 图文混排 / 多表格 / 任务卡 / 量表。
 *
 * 产出：output/deck/deck.html（每页一个 <section class="slide">）
 */
import fs from "node:fs/promises";
import path from "node:path";
import { deckDir, manualPath, esc, textWidth, lineCount, header, footer, writeDeck } from "./deck-kit.mjs";

const OUT = deckDir();
const DATA = manualPath();

// ───────────────────────── P1 封面 ─────────────────────────
function pageCover(m) {
  const info = [
    ["研学日期", m.meta.dateRange],
    ["研学地点", m.cover.location],
    ["参与对象", `${m.meta.audience} · ${m.meta.headcount}`],
    ["课程主题", m.meta.theme],
  ];
  return `
<section class="slide" id="p1" data-page="1">
  <div class="art">
    <div style="position:absolute;inset:0;background:
      radial-gradient(1100px 800px at 16% 10%, #FFFFFF 0%, rgba(255,255,255,0) 60%),
      linear-gradient(105deg, #FBFDFA 0%, #F1F8EF 40%, #E0F0E0 58%, #C4E0CC 100%);"></div>
    <svg viewBox="0 0 1920 1080" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%">
      <defs>
        <linearGradient id="c-far" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#8CC4B1"/><stop offset="100%" stop-color="#4E8F7B"/>
        </linearGradient>
        <linearGradient id="c-mid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#3F8068"/><stop offset="100%" stop-color="#1F5B47"/>
        </linearGradient>
        <linearGradient id="c-near" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1D5A45"/><stop offset="100%" stop-color="#0A3527"/>
        </linearGradient>
        <linearGradient id="c-water" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#F2FBF9"/><stop offset="100%" stop-color="#9CD3C9"/>
        </linearGradient>
      </defs>
      <circle cx="1560" cy="210" r="96" fill="#F6FCF2" opacity="0.9"/>
      <circle cx="1560" cy="210" r="170" fill="#F6FCF2" opacity="0.3"/>
      <path d="M0 640 L120 520 L240 600 L380 430 L520 590 L640 470 L760 600 L900 440 L1040 590 L1180 470 L1320 610 L1480 480 L1640 600 L1780 500 L1920 600 L1920 1080 L0 1080 Z" fill="url(#c-far)" opacity="0.85"/>
      <path d="M-20 780 L110 620 L230 720 L360 560 L500 730 L620 620 L760 740 L900 600 L1040 730 L1180 610 L1330 740 L1500 600 L1680 730 L1940 620 L1940 1080 L-20 1080 Z" fill="url(#c-mid)"/>
      <path d="M1420 600 C1440 680 1410 770 1432 860 L1510 860 C1488 770 1520 680 1500 600 Z" fill="url(#c-water)"/>
      <ellipse cx="1470" cy="880" rx="300" ry="54" fill="#A8D8CE" opacity="0.9"/>
      <ellipse cx="1470" cy="880" rx="190" ry="30" fill="#DDF2EE" opacity="0.8"/>
      <path d="M-20 950 L140 830 L300 930 L470 820 L640 940 L820 840 L1000 950 L1180 850 L1380 950 L1580 840 L1940 950 L1940 1080 L-20 1080 Z" fill="url(#c-near)"/>
      <rect x="0" y="0" width="1920" height="1080" fill="#F6FAF4" opacity="0.0"/>
    </svg>
    <div style="position:absolute;left:0;top:0;width:1180px;height:1080px;background:linear-gradient(90deg, rgba(246,250,244,0.96) 0%, rgba(246,250,244,0.9) 62%, rgba(246,250,244,0) 100%)"></div>
    <div class="band"></div>
  </div>

  <div class="native" data-el="coverEyebrow" data-type="text"
       style="left:96px;top:120px;width:760px;height:34px;font-size:24px;font-weight:500;letter-spacing:6px;color:#12805C;line-height:34px">研学实践 · 学习手册 · ${esc(m.meta.version)}</div>

  <div class="native" data-el="coverTitle" data-type="text"
       style="left:96px;top:196px;width:1240px;height:124px;font-size:84px;font-weight:700;line-height:104px;color:#1D2A24;letter-spacing:2px">${esc(m.cover.title)}</div>

  <div class="native" data-el="coverSubtitle" data-type="text"
       style="left:96px;top:344px;width:1040px;height:52px;font-size:34px;font-weight:500;line-height:52px;color:#12805C;letter-spacing:2px">${esc(m.cover.subtitle)}</div>

  <div class="native" data-el="coverSlogan" data-type="text"
       style="left:96px;top:420px;width:1040px;height:44px;font-size:26px;font-weight:400;line-height:44px;color:#5E6E65;letter-spacing:3px">「${esc(m.cover.slogan)}」</div>

  <div class="native card" data-el="coverInfoCard" data-type="rect"
       style="left:96px;top:604px;width:1040px;height:286px"></div>

  <div class="native" data-el="coverInfo" data-type="table"
       style="left:120px;top:628px;width:992px;height:238px">
    <table>
      <colgroup><col style="width:190px"/><col style="width:802px"/></colgroup>
      <tbody>
        ${info
          .map(
            ([k, v]) => `<tr style="height:59px"><td class="num" style="font-size:21px;letter-spacing:2px">${esc(k)}</td><td style="font-size:23px">${esc(v)}</td></tr>`
          )
          .join("")}
      </tbody>
    </table>
  </div>

  <div class="native" data-el="coverOrg" data-type="text"
       style="left:96px;top:930px;width:1040px;height:34px;font-size:23px;font-weight:500;color:#1D2A24;line-height:34px;letter-spacing:2px">${esc(m.cover.organization)}</div>

  <div class="native" data-el="coverCaption" data-type="text"
       style="left:1220px;top:1000px;width:604px;height:28px;font-size:18px;font-weight:500;color:rgba(255,255,255,0.92);line-height:28px;letter-spacing:3px;text-align:right">贵州荔波 · 小七孔 / 茂兰喀斯特森林</div>
</section>`;
}

// ───────────────────────── P2 目录 ─────────────────────────
function pageToc(m, pageNo) {
  const chapters = [
    ["01", "活动简介", "背景意义 · 三维课程目标 · 政策依据"],
    ["02", "研学目的地", "小七孔 · 茂兰 · 尧古村寨"],
    ["03", "日程总表", "三天 · 半天颗粒度 · 负责人"],
    ["04", "每日课程详解", "每日主题 · 环节 · 晚间指导"],
    ["05", "研学任务卡", "T1—T4 探究问题与评价量表"],
    ["06", "安全须知", "规则 · 应急 · 联络"],
    ["07", "行前准备", "携带物品 · 集合 · 注意事项"],
    ["08", "自我评价", "六项自评 · 反思问题"],
    ["09", "小课题结题报告", "分工 · 方法 · 发现 · 结论"],
    ["10", "附录", "观察记录表 · 样方表 · 访谈提纲"],
  ];
  const colX = [96, 976];
  const cards = chapters
    .map(([no, name, desc], i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = colX[col];
      const y = 304 + row * 134;
      return `
  <div class="native card" data-el="tocCard${no}" data-type="rect" style="left:${x}px;top:${y}px;width:848px;height:114px"></div>
  <div class="native" data-el="tocNo${no}" data-type="text"
       style="left:${x + 28}px;top:${y + 30}px;width:86px;height:56px;font-size:46px;font-weight:700;color:#8BC34A;line-height:56px;letter-spacing:1px">${no}</div>
  <div class="native" data-el="tocName${no}" data-type="text"
       style="left:${x + 126}px;top:${y + 22}px;width:440px;height:42px;font-size:30px;font-weight:700;color:#1D2A24;line-height:42px;letter-spacing:1px">${esc(name)}</div>
  <div class="native" data-el="tocDesc${no}" data-type="text"
       style="left:${x + 126}px;top:${y + 68}px;width:690px;height:30px;font-size:19px;font-weight:400;color:#5E6E65;line-height:30px;letter-spacing:1px">${esc(desc)}</div>`;
    })
    .join("");

  return `
<section class="slide" id="p2" data-page="2">
  ${header(m, "目录", pageNo)}
  <div class="native pagetitle" data-el="title" data-type="text">手册目录</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Contents｜十章骨架 · 每章都要能回答「今天学什么、怎么做、做到什么程度算好」</div>
  ${cards}
  ${footer("本手册为学习工具，不是行程单；每章内容与任务卡一一对应。", pageNo)}
</section>`;
}

// ───────────────────────── P3 活动简介 + 三维目标 ─────────────────────────
function pageIntro(m, pageNo) {
  const objectives = [
    ["知识目标", m.intro.objectives.knowledge, "#12805C"],
    ["过程目标", m.intro.objectives.process, "#2E7D9B"],
    ["态度目标", m.intro.objectives.attitude, "#A65321"],
  ];

  const objBlocks = objectives
    .map(([title, items, color], i) => {
      const y = 304 + i * 228;
      const listH = 220 - 64 - 14;
      return `
  <div class="native card" data-el="objCard${i + 1}" data-type="rect" style="left:1010px;top:${y}px;width:814px;height:220px"></div>
  <div class="native" data-el="objBar${i + 1}" data-type="rect"
       style="left:1010px;top:${y}px;width:8px;height:220px;background:${color};border-radius:4px 0 0 4px"></div>
  <div class="native" data-el="objTitle${i + 1}" data-type="text"
       style="left:1046px;top:${y + 16}px;width:400px;height:34px;font-size:25px;font-weight:700;color:${color};line-height:34px;letter-spacing:2px">${esc(title)}</div>
  <div class="native" data-el="objList${i + 1}" data-type="text"
       style="left:1046px;top:${y + 58}px;width:750px;height:${listH}px;font-size:18px;font-weight:400;color:#2C3A33;line-height:28px;letter-spacing:0.5px">${items
         .map((t, k) => `<div style="margin-bottom:4px">${k + 1}. ${esc(t)}</div>`)
         .join("")}</div>`;
    })
    .join("");

  return `
<section class="slide" id="p3" data-page="3">
  ${header(m, "活动简介", pageNo)}
  <div class="native pagetitle" data-el="title" data-type="text">活动简介与课程目标</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Introduction｜三维课程目标：知识 · 过程 · 态度</div>

  <div class="native card" data-el="bgCard" data-type="rect" style="left:96px;top:304px;width:874px;height:660px"></div>
  <div class="native label" data-el="bgLabel" data-type="text" style="left:128px;top:330px;width:300px;height:28px">背景与意义</div>
  <div class="native" data-el="bgBody" data-type="text"
       style="left:128px;top:372px;width:810px;height:440px;font-size:21px;font-weight:400;line-height:36px;color:#2C3A33;letter-spacing:0.5px">
    <p style="margin-bottom:16px">${esc(m.intro.background)}</p>
    <p>${esc(m.intro.significance)}</p>
  </div>

  <div class="native" data-el="policyRule" data-type="rect"
       style="left:128px;top:826px;width:810px;height:1px;background:#CFE0CF"></div>
  <div class="native label" data-el="policyLabel" data-type="text" style="left:128px;top:846px;width:300px;height:28px">内容概览</div>
  <div class="native" data-el="policyBody" data-type="text"
       style="left:128px;top:884px;width:810px;height:68px;font-size:19px;font-weight:400;line-height:32px;color:#2C3A33;letter-spacing:0.5px">${esc(
         m.intro.overview[0]
       )}</div>

  ${objBlocks}
  ${footer("三维目标与任务卡一一对应：每条目标都能在 T1—T4 中找到落点。", pageNo)}
</section>`;
}

// ───────────────────────── P4 日程总表 ─────────────────────────
function pageSchedule(m, pageNo) {
  // 动态累加：每块高度 = 标题 42 + 间距 8 + 表头 52 + 行数 × 行高，避免块间重叠
  const ROW_H = 42;
  const HEAD_H = 52;
  const BLOCK_GAP = 18;
  let cursorY = 296;
  const blocks = m.schedule.map((day, i) => {
    const y = cursorY;
    const tableH = HEAD_H + day.rows.length * ROW_H;
    cursorY = y + 50 + tableH + BLOCK_GAP;
    return `
  <div class="native" data-el="dayTitle${i + 1}" data-type="text"
       style="left:96px;top:${y}px;width:330px;height:42px;font-size:28px;font-weight:700;color:#1D2A24;line-height:42px;letter-spacing:1px">${esc(day.day)} · ${esc(day.theme)}</div>
  <div class="native" data-el="dayDate${i + 1}" data-type="text"
       style="left:430px;top:${y + 4}px;width:200px;height:34px;font-size:22px;font-weight:500;color:#12805C;line-height:34px;letter-spacing:2px">${esc(day.date)}</div>
  <div class="native" data-el="dayTable${i + 1}" data-type="table"
       style="left:96px;top:${y + 50}px;width:1728px;height:${tableH}px">
    <table>
      <colgroup><col style="width:110px"/><col style="width:620px"/><col style="width:330px"/><col style="width:260px"/><col style="width:408px"/></colgroup>
      <thead><tr style="height:${HEAD_H}px">
        <th style="font-size:19px">时间</th><th style="font-size:19px">课程内容</th><th style="font-size:19px">地点</th><th style="font-size:19px">负责人</th><th style="font-size:19px">备注</th>
      </tr></thead>
      <tbody>
        ${day.rows
          .map(
            (r) => `<tr style="height:${ROW_H}px">
          <td class="num" style="font-size:19px">${esc(r.time)}</td>
          <td style="font-size:19px">${esc(r.content)}</td>
          <td style="font-size:19px">${esc(r.place)}</td>
          <td style="font-size:19px">${esc(r.lead)}</td>
          <td style="font-size:19px">${esc(r.note)}</td>
        </tr>`
          )
          .join("")}
      </tbody>
    </table>
  </div>`;
  });

  return `
<section class="slide" id="p4" data-page="4">
  ${header(m, "日程总表", pageNo)}
  <div class="native pagetitle" data-el="title" data-type="text">日程总表</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Schedule｜三天 · 半天颗粒度 · 每段都有负责人</div>
  ${blocks.join("")}
  ${footer("时间以现场为准；每晚 40 分钟辅导员指导手册填写，小组互查记录。", pageNo)}
</section>`;
}

// ───────────────────────── P5 任务卡 T1 ─────────────────────────
function pageTask(m, pageNo) {
  const t = m.tasks[0];
  // 步骤按实际行数动态排布，避免单行步骤留下大块空白
  const STEP_FS = 20;
  const STEP_LH = 34;
  const STEP_W = 730;
  let stepY = 430;
  const steps = t.steps
    .map((s, i) => {
      const lines = lineCount(s, STEP_FS, STEP_W);
      const h = lines * STEP_LH + 6;
      const y = stepY;
      stepY += h + 26;
      return `
  <div class="native chip" data-el="stepNo${i + 1}" data-type="rect"
       style="left:128px;top:${y}px;width:44px;height:44px;border-radius:22px;background:#12805C"></div>
  <div class="native" data-el="stepNum${i + 1}" data-type="text"
       style="left:128px;top:${y}px;width:44px;height:44px;font-size:24px;font-weight:700;color:#FFFFFF;line-height:44px;text-align:center">${i + 1}</div>
  <div class="native" data-el="stepText${i + 1}" data-type="text"
       style="left:190px;top:${y - 2}px;width:${STEP_W}px;height:${h}px;font-size:${STEP_FS}px;font-weight:400;line-height:${STEP_LH}px;color:#2C3A33;letter-spacing:0.5px">${esc(s)}</div>`;
    })
    .join("");

  const rubric = t.rubric
    .map(
      (r) => `<tr style="height:85px">
        <td class="num" style="font-size:21px">${esc(r.level)}</td>
        <td style="font-size:19px;line-height:26px">${esc(r.criteria)}</td>
      </tr>`
    )
    .join("");

  return `
<section class="slide" id="p5" data-page="5">
  ${header(m, "研学任务卡", pageNo)}
  <div class="native pagetitle" data-el="title" data-type="text">研学任务卡 ${esc(t.id)}｜${esc(t.title)}</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Task Card｜${esc(t.type)}</div>

  <div class="native card" data-el="questionCard" data-type="rect" style="left:96px;top:304px;width:874px;height:112px"></div>
  <div class="native" data-el="questionBar" data-type="rect" style="left:96px;top:304px;width:8px;height:112px;background:#8BC34A;border-radius:4px 0 0 4px"></div>
  <div class="native label" data-el="questionLabel" data-type="text" style="left:132px;top:322px;width:300px;height:26px">探究问题</div>
  <div class="native" data-el="questionText" data-type="text"
       style="left:132px;top:352px;width:812px;height:52px;font-size:22px;font-weight:500;line-height:26px;color:#1D2A24;letter-spacing:0.5px">${esc(t.question)}</div>

  ${steps}

  <div class="native card" data-el="deliverCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:124px"></div>
  <div class="native label" data-el="deliverLabel" data-type="text" style="left:1042px;top:326px;width:300px;height:28px">成果要求</div>
  <div class="native" data-el="deliverText" data-type="text"
       style="left:1042px;top:364px;width:750px;height:44px;font-size:21px;font-weight:400;line-height:36px;color:#2C3A33;letter-spacing:0.5px">${esc(t.deliverable)}</div>

  <div class="native" data-el="rubricTable" data-type="table" style="left:1010px;top:456px;width:814px;height:308px">
    <table>
      <colgroup><col style="width:150px"/><col style="width:664px"/></colgroup>
      <thead><tr style="height:52px"><th style="font-size:20px">等级</th><th style="font-size:20px">评价标准</th></tr></thead>
      <tbody>${rubric}</tbody>
    </table>
  </div>

  <div class="native card" data-el="safetyCard" data-type="rect" style="left:1010px;top:792px;width:814px;height:130px"></div>
  <div class="native label" data-el="safetyLabel" data-type="text" style="left:1042px;top:812px;width:300px;height:28px">安全与伦理</div>
  <div class="native" data-el="safetyText" data-type="text"
       style="left:1042px;top:850px;width:750px;height:56px;font-size:19px;font-weight:400;line-height:32px;color:#2C3A33;letter-spacing:0.5px">${esc(t.note)}</div>

  ${footer("先看问题，再做步骤；不确定的记录写「不确定」，比写「不知道」更有价值。", pageNo)}
</section>`;
}

// ───────────────────────── P6 评价页 ─────────────────────────
function pageEvaluation(m, pageNo) {
  const ev = m.evaluation;
  const rows = ev.selfCheck
    .map(
      (item, i) => `<tr style="height:66px">
        <td style="font-size:20px;line-height:26px">${i + 1}. ${esc(item.item)}</td>
        ${item.levels.map(() => `<td style="text-align:center;font-size:20px;color:#8BC34A">□</td>`).join("")}
      </tr>`
    )
    .join("");

  const reflections = ev.reflection.questions
    .map(
      (q, i) => `
  <div class="native" data-el="reflQ${i + 1}" data-type="text"
       style="left:1078px;top:${364 + i * 116}px;width:690px;height:96px;font-size:19px;font-weight:400;line-height:32px;color:#2C3A33;letter-spacing:0.5px"><b style="color:#12805C">Q${i + 1}.</b> ${esc(q)}</div>`
    )
    .join("");

  return `
<section class="slide" id="p6" data-page="6">
  ${header(m, "自我评价", pageNo)}
  <div class="native pagetitle" data-el="title" data-type="text">自我评价与反思</div>
  <div class="native pagesub" data-el="subtitle" data-type="text">Self-Check｜先自评，再互评，最后由教师与导师共同评定</div>

  <div class="native card" data-el="checkCard" data-type="rect" style="left:96px;top:304px;width:900px;height:520px"></div>
  <div class="native label" data-el="checkLabel" data-type="text" style="left:128px;top:328px;width:400px;height:28px">六项自评</div>
  <div class="native" data-el="checkTable" data-type="table" style="left:128px;top:368px;width:836px;height:430px">
    <table>
      <colgroup><col style="width:476px"/><col style="width:120px"/><col style="width:120px"/><col style="width:120px"/></colgroup>
      <thead><tr style="height:52px">
        <th style="font-size:19px">自评项目</th><th style="font-size:19px;text-align:center">优秀</th><th style="font-size:19px;text-align:center">合格</th><th style="font-size:19px;text-align:center">待提升</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>

  <div class="native card" data-el="summaryCard" data-type="rect" style="left:96px;top:840px;width:900px;height:130px"></div>
  <div class="native label" data-el="summaryLabel" data-type="text" style="left:128px;top:856px;width:400px;height:26px">综合评价</div>
  <div class="native" data-el="summaryText" data-type="text"
       style="left:128px;top:888px;width:836px;height:74px;font-size:17px;font-weight:400;line-height:24px;color:#2C3A33;letter-spacing:0.5px">${esc(ev.summary)}</div>

  <div class="native card" data-el="reflCard" data-type="rect" style="left:1010px;top:304px;width:814px;height:520px"></div>
  <div class="native label" data-el="reflLabel" data-type="text" style="left:1042px;top:328px;width:400px;height:28px">反思问题</div>
  ${reflections}

  <div class="native card" data-el="reportCard" data-type="rect" style="left:1010px;top:840px;width:814px;height:130px"></div>
  <div class="native label" data-el="reportLabel" data-type="text" style="left:1042px;top:856px;width:400px;height:26px">结题报告</div>
  <div class="native" data-el="reportText" data-type="text"
       style="left:1042px;top:888px;width:750px;height:74px;font-size:17px;font-weight:400;line-height:24px;color:#2C3A33;letter-spacing:0.5px">${esc(ev.groupReport.title)}：${esc(
         ev.groupReport.questions.slice(0, 3).join(" ")
       )} …</div>

  ${footer("自评不是打分，是找到下一步；每一项都要写出支撑证据。", pageNo)}
</section>`;
}

async function main() {
  const manual = JSON.parse(await fs.readFile(DATA, "utf8"));

  const pages = [
    pageCover(manual),
    pageToc(manual, 2),
    pageIntro(manual, 3),
    pageSchedule(manual, 4),
    pageTask(manual, 5),
    pageEvaluation(manual, 6),
  ];

  const result = await writeDeck({
    outDir: OUT,
    pages,
    title: "研学手册 deck spike",
    source: path.basename(DATA),
  });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
