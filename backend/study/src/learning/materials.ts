/** 只从可信宿主传来的所选材料切片。模型不能提供参考文件正文或替换已存原文。 */
import { LearningRefusal, LIMITS, type MethodFile, type MethodRecord } from './model.ts';
import { learningContentError, redactPii } from './threats.ts';

export interface Material { source: string; text: string }

export function sourceFiles(material: Material): MethodFile[] {
  const source = material.source.trim();
  const text = material.text.trim();
  if (!source || source.length > 180 || !text || text.length > 32_000) {
    throw new LearningRefusal('invalid_material', '需要有标题的原文章节，单次不超过 32000 字，请分主题选择材料。');
  }
  const unsafe = learningContentError(source + '\n' + text);
  if (unsafe || redactPii(text + source) !== text + source) {
    throw new LearningRefusal('invalid_material', unsafe ?? '材料含个人信息，请先脱敏。');
  }
  // 只把明确的章节标识当边界。无法分章时保留一份完整选段，不生成虚构小节。
  const heading = /(?:^|[。！？\n])(?:#{1,4}\s*)?(第[零一二三四五六七八九十百0-9]+章|W[0-9]+(?=\s|：))/gu;
  const positions = [...text.matchAll(heading)].map(m => ({start: m.index! + m[0].indexOf(m[1]!), label:m[1]!}));
  if (!positions.length || positions[0]!.start !== 0) positions.unshift({start:0,label:'选段'});
  if (positions.length > LIMITS.filesMax) throw new LearningRefusal('too_many_files', '章节过多，请按主题分批学习。');
  return positions.map(({start, label}, i) => ({
    path: 'references/' + String(i+1).padStart(2,'0') + '-' + label + '.md',
    content: text.slice(start,positions[i+1]?.start).trim(), source: source + ' · ' + label, original: true,
  }));
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** 精确名称优先，再看标题、相邻汉字和英文关键词。只返回目录，不标记使用。 */
export function searchMethods(methods: MethodRecord[], query: string) {
  const q = normalize(query);
  const words = new Set(query.normalize('NFKC').toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []);
  const terms = new Set<string>();
  for (const word of words) {
    if (/^[a-z0-9]+$/.test(word) || word.length < 3) terms.add(word);
    else for (let i=0; i<word.length-1; i++) terms.add(word.slice(i,i+2));
  }
  const ranked = methods.filter(m => m.state !== 'archived').map(m => {
    const title = normalize(m.title), name = normalize(m.name), desc = normalize(m.description);
    let hits = 0;
    let score = !q ? 1 : name === q || title === q ? 1000 : title.includes(q) || name.includes(q) ? 300 : 0;
    for (const t of terms) {
      const points = title.includes(t) || name.includes(t) ? 5 : desc.includes(t) ? 1 : 0;
      if (points) hits++;
      score += points;
    }
    // 长查询只共享“课程”等一个双字词时，不应把无关方法当成相似项。
    if (score < 300 && terms.size >= 3 && hits < 2) score = 0;
    return { m, score };
  }).filter(x => x.score > 0).sort((a,b)=>b.score-a.score || a.m.name.localeCompare(b.m.name));
  return { total: ranked.length, matches: ranked.slice(0,8).map(({m}) => ({name:m.name,title:m.title,description:m.description,locked:m.locked,version:m.version})) };
}
