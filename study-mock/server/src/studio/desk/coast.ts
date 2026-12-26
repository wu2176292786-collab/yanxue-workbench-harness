// 仅包含封闭的矢量图元。画布与导出的审稿样张使用同一图形树。
import type {Graphic} from './artwork.ts'
import type {Design} from './items.ts'
export type Coast=0|1|2
export const themes=[
 {name:'潮汐蓝',desc:'海岸灯塔与浪花',colors:['#063d5b','#087f86','#5fc3bc','#ff6935','#fff3d8'],sky:'#a5deda',deep:'#083e5a'},
 {name:'落日橘',desc:'海边日落与帆船',colors:['#692f2c','#c15837','#efaa66','#e94e26','#fff2ce'],sky:'#f4b68c',deep:'#233e57'},
 {name:'松林绿',desc:'林海山野与飞鸟',colors:['#174d3c','#28785c','#9abb74','#e88735','#faf2cf'],sky:'#d0e2bd',deep:'#113e3a'}
] as const
export function withCoast(design:Design,theme:Coast):Design {
  const {colors:[ink,accent,,,paper]}=themes[theme]
  const styles={...design.styles}
  for(const key of ['title','subtitle','body','date','activity'] as const) {
    const style=styles[key]
    if(style)styles[key]={...style,color:key==='activity'?accent:ink}
  }
  // 手动选配色主题就是明确要画面：撤掉动态方向稿的无插画标记。
  const {sceneless,illustration,...rest}=design
  return {...rest,coast:theme,template:'ridge',palette:[ink,accent,paper],styles}
}
function node(tag:string,attrs:Graphic['attrs']|null,...children:(Graphic|Graphic[]|false)[]):Graphic {
  return {tag,attrs:attrs??{},children:children.flat().filter(x=>x!==false)}
}
const seq = (n:number, fn:(i:number)=>Graphic) => Array.from({ length: n }, (_, i) => fn(i));
const r = (i:number) => {
  let k = Math.sin(i * 7.13 + 32) * 9413.53;
  return k - Math.floor(k);
};
const birds = "M0 0 Q12 -5 23 4 Q32 -9 52 -10 L40 -7 L25 10 L20 10 L15 5Z";
function Pine({ x,y,w,c }:{x:number;y:number;w:number;c:string}) {
  return node("path", { transform: "translate(" + x + " " + y + ") scale(" + w + ")", fill: c, d: "M0 0l-19 1 9-13-7 1 11-17-6 1 9-19-4 1 7-19 8 20-5-2 10 19-8-2 13 18-10-3 12 16z" });
}
function Light({color:a}:{color:string}) {
  return node("g", { transform: "translate(483 465) rotate(4)" },
    node("path", { fill: "#fff6db", d: "M-22 0L-12 -130H12L22 0Z" }),
    node("path", { fill: "#a4d3c5", d: "M3 -130L16 -128L23 0H7Z" }),
    node("path", { fill: a, d: "M-18 -38H19L16 -67H-16ZM-13 -100H14L12 -123H-12Z" }),
    node("path", { fill: "#102f47", d: "M-20 -120H20V-126H-20ZM-14 -127V-149L0 -162L14 -149V-127ZM-2 -155V-174L0 -175V-155ZM-8 -3V-23Q-4 -28 0 -23V-3ZM-6 -76V-86H-2V-76ZM-5 -105V-114H-1V-105Z" }),
    node("path", { fill: "#ffcf75", d: "M-11 -145h7v13h-7zm10 0h6v13h-6z" }),
    node("path", { fill: a, d: "M-19 -148L0 -165L19 -148Z" }),
    node("path", { stroke: "#143e4f", fill: "none", strokeWidth: "1.7", d: "M-19 -124v-12h38v12M-14 -124v-12M15 -124v-12" }),
    node("path", { d: "M-78 -6V-32H-28V-6Z", fill: "#fff1c8" }),
    node("path", { d: "M-83 -31l16-15h41l4 15z", fill: a }),
    node("path", { fill: "#105363", d: "M-69 -24h8v10h-8zm16 0h8v10h-8z" }));
}
function Star({x,y,s,angle,c}:{x:number;y:number;s:number;angle:number;c:string}) {
  return node("g", { transform: "translate(" + x + " " + y + ") rotate(" + angle + ") scale(" + s + ")", fill: c },
    node("path", { d: "M-5 -12Q0 -55 6 -12Q9 -8 15 -9Q63 -12 18 3Q10 7 15 15Q36 51 3 16Q0 12 -5 17Q-39 50 -16 13Q-10 5 -17 3Q-61 -15 -13 -9Q-6 -7 -5 -12Z" }), seq(5, (i) => node("g", { transform: "rotate(" + 72 * i + ")", fill: "#ffdf99" },
    node("circle", { r: "2.5", cy: "-9" }),
    node("circle", { cy: "-16", r: "1.6" }),
    node("circle", { cy: "-22", r: "1.1" }))));
}
function Kelp({x,y,s,c}:{x:number;y:number;s:number;c:string}) {
  return node("g", { transform: "translate(" + x + " " + y + ") scale(" + s + ")", fill: c },
    node("path", { d: "M0 1Q-23 -64 17 -127Q-16 -67 4 1Z" }), seq(6, (i) => node("g", { transform: "translate(" + (i < 4 ? -7 : 0) + " " + (-18 - i * 15) + ") scale(" + (1.1 - i * 0.105) + ")" },
    node("path", { d: "M0 0Q-7 -19 -35 -27Q-31 -9 0 0M0 -4Q11 -25 40 -26Q22 -5 0 -4" }))));
}
function Shell() {
  return node("g", { transform: "translate(317 844) rotate(23)", fill: "#ffda9f" },
    node("path", { d: "M-10 0 Q-52 -26 -32 -38Q-28 -48 -19 -44Q-13 -57 -4 -49Q5 -56 11 -48Q23 -54 27 -43Q44 -38 36 -23L7 0L8 6H-11Z" }), seq(8, (i) => node("path", { d: "M0 1 Q-4 -10 0 -44 L3 -44Z", fill: "#e99566", transform: "rotate(" + (-51 + i * 15) + ")" })));
}
export function coast(theme:Coast) {
  const { colors: [ink, m, t, sun, p] , deep } = themes[theme];
  const forest = theme === 2, evening = theme === 1;
  return node("g", null,
    node("rect", { width: "600", height: "900", fill: p }),
    node("circle", { cx: evening ? 404 : 468, cy: evening ? 388 : 365, r: evening ? 114 : 84, fill: sun }),
    node("path", { fill: "#fff9e6", d: "M-60 388Q6 370 38 382Q53 361 93 366Q112 327 145 336Q198 278 252 347Q297 331 319 364Q364 354 385 373L468 384L270 385L306 391L-90 403ZM604 237Q570 228 540 248Q497 231 481 261Q461 254 428 274L373 283L614 279ZM317 421Q339 413 393 418L416 423L284 426Z" }),
    node("path", { d: "M0 394L60 400L118 395L193 398L142 401L0 403ZM335 389L543 386L415 394ZM490 303L570 299L609 303Z", fill: p }),
    node("path", { fill: t, opacity: ".73", d: "M0 392L49 388L74 397L110 405L145 400L176 408L217 429L273 419L316 439L354 442L387 428L404 429L480 399L537 407L600 399V521H0Z" }),
    node("path", { fill: m, opacity: ".8", d: "M0 404Q128 406 195 450L252 456L287 478H0ZM319 475Q390 435 460 433L566 380L611 359V488Z" }),
    node("path", { fill: ink, d: "M0 398Q22 398 65 432L99 433L166 476H0Z" }), seq(3, (i) => node("path", { fill: ink, d: birds, transform: ["translate(300 306) rotate(8) scale(1.03)", "translate(355 333) scale(.64)", "translate(258 343) rotate(-13) scale(.48)"][i]! })),
    node("rect", { y: "476", width: "600", height: "430", fill: m }), seq(130, (i) => node("path", { transform: "translate(" + r(i) * 610 + " " + (477 + 191 * r(i + 124)) + ")", opacity: 0.18 + 0.55 * r(101 + i), fill: i % 4 === 0 ? deep : p, d: "M0 0l" + (6 + 75 * r(i + 623)) + " -1 -11 " + (1 + r(i) * 3) + "Z" })),
    node("path", { fill: deep, d: "M337 495L365 473L407 459L428 441L500 441L530 421L570 410L600 381V527L542 521L492 517L465 502Z" }),
    node("path", { fill: m, d: "M352 487L406 455L429 442H500L544 410L600 399V473L544 482L539 455L510 486L499 466L439 489L465 463L425 463L387 488Z" }),
    node("path", { fill: forest ? "#dcbe54" : "#a9b65d", d: "M383 462Q440 432 493 442Q532 433 554 405L622 379V416L525 451L459 449Z" }), !forest && !evening && Light( { color: sun }), seq(forest ? 23 : 9, (i) => Pine( { x: forest ? 370 + i * 11 : 518 + 11 * i, y: forest ? 467 - i * 3 : 439 - i * 4.7, w: (forest ? 0.6 : 0.35) + r(i + 7) * (forest ? 2 : 1.2), c: i % 3 ? deep : m })),
    node("g", { transform: evening ? "translate(266 564) scale(1.7)" : "translate(203 538) scale(.87)" },
    node("path", { d: "M-14 0L71 -2L60 9H-3Z", fill: deep }),
    node("path", { d: "M-3 -5L32 -73V-5Z", fill: "#fffbe7" }),
    node("path", { d: "M36 -54V-5H65Z", fill: sun }),
    node("path", { d: "M33 -75V0", stroke: deep, strokeWidth: "2" }),
    node("path", { d: "M-57 12L106 11L14 15Z", fill: p })),
    node("path", { fill: p, d: "M-5 555Q132 558 187 617Q263 678 394 626Q548 562 611 589V902H-5Z" }),
    node("path", { fill: t, d: "M-4 576Q101 568 187 628Q293 688 420 629Q502 584 623 600L612 902H0Z" }),
    node("path", { fill: m, d: "M-4 605Q124 641 225 697Q341 749 458 662Q511 615 604 637V906H-4Z" }),
    node("path", { fill: deep, d: "M0 497L67 538L75 556L113 562L159 629L224 656L267 705L152 729L35 713L0 691Z" }),
    node("path", { fill: m, d: "M0 497L67 538L75 556L113 562L159 629L100 593L41 600L19 569Z" }),
    node("path", { fill: "#91a84f", d: "M-17 516Q7 503 33 526Q68 512 81 558Q132 553 159 629L122 598L47 573Z" }), seq(12, (i) => Pine( { x: i * 10 - 9, y: 552 + i * 5, w: 2.2 - i * 0.13 + r(410 + i) * 0.7, c: i % 3 ? deep : m })),
    node("path", { fill: p, d: "M-12 704L100 721L184 717Q220 701 290 729T423 725Q481 707 491 687L534 675L509 691Q435 786 308 749L137 754Z" }),
    node("path", { fill: deep, d: "M-2 708L80 721L153 785L216 782L264 848L326 853L374 819L421 816L438 776L510 722L543 684L603 681V905H-2Z" }),
    node("path", { fill: ink, opacity: ".65", d: "M366 846L415 797L455 779L502 716L565 684L604 676V827L506 847Z" }),
    node("path", { fill: t, d: "M385 779L413 754L486 765L411 781L353 810L236 793L281 775Z" }), seq(67, (i) => node("circle", { cx: r(300 + i) * 600, cy: 590 + r(86 + i) * 300, r: 1.2 + 4 * r(i + 802), fill: i % 2 ? p : t, opacity: 0.26 + r(77 + i) * 0.7 })), Kelp( { x: 85, y: 890, s: 1.4, c: t }), Kelp( { x: 552, y: 859, s: 1.8, c: t }), Kelp( { x: 12, y: 859, s: 0.92, c: "#e5b13a" }), Kelp( { x: 396, y: 911, s: 0.94, c: "#9db758" }), !forest && node("g", null, Star( { x: 194, y: 815, angle: -20, s: 1.66, c: sun }), Star( { x: 482, y: 848, s: 0.85, angle: 19, c: "#faac44" }), Shell()), forest && seq(16, (i) => Pine( { x: i * 42, y: 910, w: 1 + r(i) * 2, c: i % 3 ? t : m })), seq(55, (i) => node("path", { d: "M" + r(i + 900) * 603 + " " + (r(i + 14) * 830 + 70) + "l" + r(i) * 7 + " 0", stroke: i % 2 ? p : deep, opacity: ".17", strokeWidth: r(i + 51) * 2.5 })));
}
