export const roles:number[]
export const expertKeys:string[]
export function createFlight(portrait:(id:string,fallback:string)=>string):{
  destroy():void
  send(stage:number,info:{name?:string;rev?:number},change?:{from:number;to:number}):void
  preview(stage:number,info:{name?:string;rev?:number}):void
}
