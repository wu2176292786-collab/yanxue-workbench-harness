/** No ambient "current document": URLs and storage always identify both project and deliverable. */
export const papers = {
  A5: [148, 210], B5: [176, 250], A4: [210, 297],
} as const
export type Paper = keyof typeof papers
export type DocumentKind = 'proposal' | 'handbook'
export const isPaper = (value: unknown): value is Paper =>
  typeof value === 'string' && Object.hasOwn(papers, value)
export function documentKind(value: unknown): DocumentKind {
  if (value == null || value === 'proposal') return 'proposal'
  if (value === 'handbook') return 'handbook'
  throw new Error('请明确选择研学方案或研学手册')
}
export function pageSize(paper: Paper) {
  const [width, height] = papers[paper]
  return { w: width / 25.4, h: height / 25.4 }
}
export function docName(doc: DocumentKind) {
  return doc === 'handbook' ? '研学手册' : '研学方案'
}

