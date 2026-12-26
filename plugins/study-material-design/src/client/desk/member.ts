export const memberLabel = (stamp:{authorId:string;displayName?:string}) =>
  stamp.displayName?.trim() || '成员 · '+stamp.authorId.slice(-6)
