// 外发只返回风险类别，避免将原文写入错误或提示。兼容全角数字、空格和零宽字符。
export function textRisks(value:string) {
  const text=value.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
  const personal = /身份证|证件号|学生名单|实名名单|家长名单|通讯录|家庭住址|学号[:=为是\d]|姓名[:=为是叫]|(?:学生|家长|学员)(?:姓名|名字|姓氏|名叫|叫)|(?:学生|学员)[:=][\p{Script=Han}]{2,}|[\w.+-]+@[\w.-]+\.\w+/iu.test(text)
    || /(?:^|\D)(?:(?:86)?1[3-9]\d{9}|\d{17}[\dXx]|\d{15})(?!\d)/.test(text.replace(/[-()]/g,''));
  const internal = /内部(?:成本|价|报价|备注|批注|意见|评语|信息|资料|预算|核算)|成本(?:价|预算|合计|[:=¥\d为是约])|采购(?:单价|价|总价)|供应商(?:报价|结算(?:单价|价|金额))|毛利(?:率|额|润|[:=¥\d为是约])|底价[:=¥\d为是]|提示词[:=]|(?:internal[_-]?(?:cost|price|notes?|comments?)|prompt)[:=]/i.test(text);
  const uncertain=!personal && !internal && /姓名|名单|学号|电话|联系方式|成本|底价|内部|预算|报价|提示词/.test(text);
  return {personal,internal,uncertain};
}
