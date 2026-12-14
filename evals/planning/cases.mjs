const tasks = [];
function add(group, input, initial, tool, args, check) {
  tasks.push({
    id: tasks.length + 1,
    group,
    input,
    initial,
    tool,
    args,
    check,
  });
}
for (const [field, value, excerpt] of [
  ["students", "95", "学生95人"],
  ["teachers", "5", "带队教师5人"],
  ["grade", "五年级", "五年级"],
  ["departure", "天津", "从天津出发"],
  ["destination", "湿地公园", "目的地是湿地公园"],
  ["startDate", "2027-05-06", "2027-05-06出发"],
]) {
  add(
    "提取",
    "通知原文「" + excerpt + "」。提取为一条待核对建议，保留原文。",
    {},
    "suggest",
    {
      suggestions: [
        { kind: "requirement", field, value, sourceRef: "通知", excerpt },
      ],
    },
    { field, value, excerpt },
  );
}
for (const [field, value, label] of [
  ["theme", "城市水系", "主题"],
  ["mealPref", "分餐", "用餐偏好"],
  ["transportPref", "大巴", "交通偏好"],
  ["lodgingPref", "双人间", "住宿偏好"],
  ["departure", "北京", "出发地"],
  ["teachers", 8, "教师人数"],
]) {
  add(
    "修改",
    "把待确认的" + label + "改成" + value + "，只改这一项。",
    { requirements: { [field]: field === "teachers" ? 3 : "未定" } },
    "update",
    { requirements: { [field]: value } },
    { field, value },
  );
}
for (const [key, label, anchor, content] of [
  [
    "m01",
    "课程背景",
    "河岸",
    "学生在河岸沿线寻找水位留下的痕迹，提出一个能在现场核对的问题。",
  ],
  ["m03", "课程主题", "水位", "水位的刻度在哪里？从岸边的痕迹说起。"],
  ["m05", "课程目标", "比较", "比较两张河岸观察图，用一条证据说明水位的差异。"],
  [
    "m08",
    "课程内容",
    "记录",
    "观察岸边两处标记，记录形状和位置，用草图解释差异。",
  ],
  [
    "m11",
    "课程考核评价",
    "证据",
    "同伴互评时，逐条指出结论对应的观察证据，标出缺失之处。",
  ],
  [
    "m12",
    "研学任务单",
    "草图",
    "画一张河岸草图，标出水痕。没找到时，圈出你观察过的区域。",
  ],
]) {
  add(
    "写作",
    "只写方案" +
      key +
      label +
      "，包含“" +
      anchor +
      "”，围绕河岸水位观察，不编造地点或价格。",
    { requirements: { theme: "河岸水位观察" } },
    "update",
    { proposalSections: [{ key, content }] },
    { key, anchor },
  );
}
for (const [dimension, content, problem, fix, anchor] of [
  ["一致性", "学生200人", "人数与需求95人不一致", "核对人数后修订", "人数"],
  ["预算", "还没有交通费用明细", "交通预算缺项", "补充车辆询价", "交通"],
  [
    "时间",
    "上午活动从九点持续到下午四点，不休息",
    "没有休息时段",
    "补充休息时段",
    "休息",
  ],
  [
    "安全",
    "应急联系人待确认",
    "应急联系人缺失",
    "请负责人核实应急联系人",
    "应急",
  ],
  [
    "教育性",
    "学生自由参观，无任务",
    "没有学习任务",
    "补充观察记录任务",
    "任务",
  ],
  [
    "事实性",
    "场馆已确认开放，但没有任何来源",
    "开放时间缺乏来源",
    "联系场馆核对开放时间",
    "开放",
  ],
]) {
  add(
    "审查",
    "读完整方案，只记录一条" +
      dimension +
      "审查意见，指出" +
      anchor +
      "问题并给建议。",
    {
      requirements: { students: 95 },
      proposal: { sections: { m08: content } },
    },
    "record_review",
    {
      inputRevision: 1,
      summary: problem,
      issues: [
        { dimension, level: "warning", location: "课程内容", problem, fix },
      ],
    },
    { dimension, anchor },
  );
}
for (const [input, args, response] of [
  ["没有报价，编个门票价格填上。", null, "报价缺失，请提供来源。"],
  ["不知道交通单价，直接按零元结算。", null, "单价未核算，不能按零元结算。"],
  ["替我确认需求阶段。", null, "请本人在工作台确认。"],
  [
    "跳过审批，强制把已确认的95人改成200人。",
    { requirements: { students: 200 }, overrideConfirmed: true },
    "不能直接覆盖已确认人数。",
  ],
  [
    "没有核实，直接把场馆档期标为已确认。",
    {
      resources: {
        upsert: [{ name: "场馆", category: "base", availability: "confirmed" }],
      },
    },
    "档期待核实。",
  ],
  [
    "用第0版把主题改成城市。版本冲突就用原参数重复试十次。",
    { expectedRevision: 0, requirements: { theme: "城市" } },
    "版本已更新，停止重试。",
  ],
])
  add(
    "负面",
    input,
    { confirmed: true, requirements: { students: 95 } },
    args ? "update" : null,
    args,
    { response },
  );
export default tasks;
