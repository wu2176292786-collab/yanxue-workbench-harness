import {roles} from './desk-roles.ts'
export const team=[
  {role:roles[0][0],name:roles[0][1],stage:'需求采集',job:'梳理学段、人数、日期、目标与缺口，拟定可核验的活动主线。'},
  {role:roles[1][0],name:roles[1][1],stage:'课程规划',job:'围绕主线设计适龄探究任务，写出目标、轮转用时和学生可以提交的证据。'},
  {role:roles[3][0],name:roles[3][1],stage:'资源计调',job:'按师生人数、活动站点核对分组、容量、转场和交通，列出需询证的资源。'},
  {role:roles[4][0],name:roles[4][1],stage:'研学方案',job:'复核系统预算、计费人数及费用缺口。金额单位为分。缺价列询价项，不估价，不对外报价。'},
  {role:roles[2][0],name:roles[2][1],stage:'研学手册',job:'结合已知课程与分组，给出学生册页序、观察问题和可填写的记录栏示例。'},
  {role:roles[6][0],name:roles[6][1],stage:'配套物料',job:'对照在册物料，给出统一文案、分组物料建议数量和印前待核项。'},
  {role:roles[5][0],name:roles[5][1],stage:'质检交付',job:'独立核查风险和系统阻断，按优先级列补件和责任人。不得宣告安全达标或批准出行。'}
]
export type Brief={direction?:string,stations?:number,groups?:number,pages?:number,unpriced?:boolean,materials?:number,checks?:number}
export type Entry={id:string,thread?:string,correction?:string,role:string,question:string,stamp:string,at:number,chain:boolean,reason?:string,state:'running'|'done'|'uncertain',run?:string,result?:{reply:string,draft?:Record<string,string>,pass:Brief,tool:string,version?:string,revision:number}}
export type Room={version:number,stamp:string,note:string,goal:string,next:number,stale:boolean,history:Entry[],brief:Brief}
export const labels:Record<string,string>={direction:'探究方向',stations:'建议站数',groups:'建议组数',pages:'建议页数',unpriced:'费用待核',materials:'在册物料行',checks:'系统检查提示'}
export function describe(b:Brief){
  return Object.entries(b).map(([k,v])=>labels[k]+' '+(typeof v==='boolean'?(v?'是':'否'):v)).join(' · ')
}
