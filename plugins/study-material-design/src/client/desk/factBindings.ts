import type { Brief } from './brief.ts';
import type { Design, DeskItem } from './items.ts';

export function projectFacts({fields}:Brief) {
  return {school:fields.school.value,name:fields.name.value,activityDate:fields.activityDate.value,
    headcount:fields.headcount.value};
}
export type Facts = ReturnType<typeof projectFacts>;
export const activityLine = (f:Facts) => [f.school,f.name].filter(Boolean).join(' · ');

export function usesFact(item:DeskItem, design:Design, key:keyof Facts) {
  if (key==='name' && item.nameInTitle) return !!design.title.trim();
  if (key==='headcount') return !!item.perStudent;
  if (key==='activityDate') return !!design.date?.trim();
  return !!design.activity?.trim();
}

export function unresolvedFacts({fields}:Brief,item:DeskItem) {
  return (['name','school','activityDate','headcount'] as const).filter(key=>{
    const f=fields[key];
    return (key!=='headcount' || item.perStudent) && !f.confirmed && (f.conflict || !!f.value);
  });
}
