/** 策划叙述中的人数、天数。匹配完整数量，保留原文给核对提示，不改写用户正文。 */
const DIGIT_VALUE: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const DIGITS = '0-9０-９零〇一二两三四五六七八九十百千万';
const COUNT = `(?<![${DIGITS}])([${DIGITS}]{1,12})(?![${DIGITS}])`;

/** 只解析整数。中文按千、百、十、个位分组，兼容“两百”“一百零二”和逐字记数。 */
function integer(raw: string): number | null {
  const text = raw.normalize('NFKC').replace(/[零〇一二两三四五六七八九]/g, c => String(DIGIT_VALUE[c]));
  if (/^\d+$/.test(text)) return Number(text);
  const units = /^(?:(\d{1,2})万)?(?:0?([1-9])千)?(?:0?([1-9])百)?(?:0?([1-9]?)十)?(?:0?([1-9]))?$/.exec(text);
  if (!units) return null;
  return Number(units[1] ?? 0) * 10000 + Number(units[2] ?? 0) * 1000 + Number(units[3] ?? 0) * 100
    + Number(units[4] === '' ? 1 : units[4] ?? 0) * 10 + Number(units[5] ?? 0);
}

/** 汉字月日也可能引用改期前的日期，不能只匹配 ISO 和阿拉伯数字。 */
export function mentionsDate(body: string, iso: string): boolean {
  const [, month, day] = iso.split('-').map(Number);
  for (const match of body.matchAll(new RegExp(`${COUNT}月${COUNT}[日号]`, 'g'))) {
    if (integer(match[1]!) === month && integer(match[2]!) === day) return true;
  }
  return false;
}

const patterns = {
  students: [`${COUNT}\\s*(?:名|位|个)?\\s*(?:学生|同学|学员)`, `(?:学生|同学|学员)(?:人数)?\\s*(?:共|为|约|：|:)?\\s*${COUNT}\\s*(?:人|名|位)`],
  teachers: [`${COUNT}\\s*(?:名|位|个)?\\s*带队(?:教师|老师)`, `带队(?:教师|老师)(?:人数)?\\s*(?:共|为|约|：|:)?\\s*${COUNT}\\s*(?:人|名|位)`],
  days: [`(?:共|为期|历时|全程|总计)\\s*${COUNT}\\s*天`],
  people: [`${COUNT}\\s*(?:人|名|位|个学生|个同学|个学员|同学|学生|学员|教师|老师|带队)`, `(?:学生|学员|教师|老师)(?:人数)?\\s*(?:共|为|约|：|:)\\s*${COUNT}`],
};

/** 每组人数、最低人数等不和总人数比较。变更传播时仍保守地提示核对。 */
const PARTIAL = /[每各]|至少|不超过|不少于|以内|小组|一组|一队|一车|一班/;
export function mentions(body: string, key: keyof typeof patterns): { n: number; quote: string }[] {
  const found: { n: number; quote: string }[] = [];
  for (const source of patterns[key]) for (const match of body.matchAll(new RegExp(source, 'g'))) {
    if ((key === 'students' || key === 'teachers') && PARTIAL.test(body.slice(Math.max(0, match.index - 6), match.index))) continue;
    const n = integer(match[1]!);
    if (n !== null && n <= 100000) found.push({ n, quote: match[0].replace(/\s+/g, ' ').trim() });
  }
  return found;
}
