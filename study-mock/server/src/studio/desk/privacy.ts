// 外发只返回风险类别，避免将原文写入错误或提示。兼容全角数字、空格和零宽字符。
export function textRisks(value:string) {
  const text=value.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
  const personal = /身份证|证件号|学生名单|实名名单|家长名单|通讯录|家庭住址|学号[:=为是\d]|姓名[:=为是叫]|(?:学生|家长|学员)(?:姓名|名字|姓氏|名叫|叫)|(?:学生|学员)[:=][\p{Script=Han}]{2,}|[\w.+-]+@[\w.-]+\.\w+/iu.test(text)
    || /(?:^|\D)(?:(?:86)?1[3-9]\d{9}|\d{17}[\dXx]|\d{15})(?!\d)/.test(text.replace(/[-()]/g,''));
  const cost=costRisk(text);
  const internal = cost==='internal' || /内部(?:成本|价|报价|备注|批注|意见|评语|信息|资料|预算|核算)|成本(?:预算|[:=¥\d为是约])|毛利(?:润|[:=¥\d为是约])|底价[:=¥\d为是]|提示词[:=]|(?:internal[_-]?(?:cost|price|notes?|comments?)|prompt)[:=]/i.test(text);
  const uncertain=!personal && !internal && (cost==='review' || /姓名|名单|学号|电话|联系方式|内部|预算|报价|提示词/.test(text));
  return {personal,internal,uncertain};
}

// 明确的费用字段或同一短语中的金额禁止外发。仅提及业务主题时交由人工核对。
function costRisk(text:string) {
  let mentioned=false;
  for (const match of text.matchAll(/采购|供应商|供货|进货|结算|成本|毛利|净利|利润|底价/g)) {
    mentioned=true;
    const rest=text.slice(match.index+match[0].length);
    if (/^(?:单价|均价|总价|价款|价|金额|费用|总额|合计|小计|总计|报价|率|额)/.test(rest)) return 'internal';
    const phrase=rest.split(/[。;!?]|,(?!\d{3})/,1)[0]!;
    if (/(?:[¥$]|人民币|RMB|CNY|[:=为是约]|共计|每人|每生|每位|人均)[-+]?\d/i.test(phrase) ||
        /(?:\d[万亿]?[元圆块%]|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟][元圆块])/.test(phrase)) return 'internal';
  }
  return mentioned ? 'review' : null;
}
