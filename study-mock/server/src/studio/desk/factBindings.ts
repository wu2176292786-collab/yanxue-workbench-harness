import type { Brief } from './brief.ts';
import type { Design, DeskItem } from './items.ts';

export function projectFacts({fields}:Brief) {
  return {school:fields.school.value,name:fields.name.value,activityDate:fields.activityDate.value,
    headcount:fields.headcount.value};
}
export type Facts = ReturnType<typeof projectFacts>;
export const activityLine = (f:Facts) => [f.school,f.name].filter(Boolean).join(' · ');

export function usesFact(item:DeskItem, design:Design, key:keyof Facts) {
  if (key==='headcount') return !!item.perStudent;
  if (key==='activityDate') return !!design.date?.trim();
  return !!design.activity?.trim();
}
