export const roles = [
  ['planning-designer','方案策划师','核对主题和活动文案，指出缺少的项目事实'],
  ['course-designer','课程研发师','将教学任务提炼为适龄的副标题或观察问题'],
  ['handbook-designer','手册设计师','检查学生册封面与活动主题的对应关系'],
  ['resource-coordinator','资源计调师','核对数量、分组与备用量，缺少人数时只列待确认项'],
  ['cost-estimator','成本报价师','只按已给数量和单价试算，不能自行编造价格或对外报价'],
  ['safety-reviewer','安全审查员','查找隐私、误导文案和印前核对项，不能替代审批'],
  ['material-designer','物料设计师','以专业平面设计师身份给出可执行的单层修改或无字插画建议'],
] as const
export const defaultModel='MiniMax-M3.1-Flash'
export const imageModel='gpt-image-2.6-flare'
export const changes=['title','subtitle','body','activity','date','color','size'] as const
export type Advice={edits?:Edit[];reply:string;change?:{field:typeof changes[number];value:string};role:string;model:string}

export const textKeys=['title','subtitle','body','activity','date'] as const
export type TextKey=typeof textKeys[number]
export type Edit={target:TextKey,property:'text'|'color'|'size'|'font'|'x'|'y'|'align',value:string}
export type Turn=Advice & {question:string;key:string;version:number;layer:string;at:number}
export type Journal={note:string;history:Turn[];pending?:{question:string;at:number;state:string}}
